# ===== 쉬운 설명 =====
# 무엇: 판도라 음성 분석(2026-12-28). 녹음된 상담원 목소리를 숫자로 재서, 상담원 줄마다 [음성: …] 메모를 만듭니다.
#   1) 보관함(Supabase Storage 'recordings')에서 상담원 녹음 조각(10초씩)과 마이크 점검 3문장을 받아 이어 붙임
#   2) ffmpeg 로 16kHz 모노 wav 로 바꿈
#   3) parselmouth(Praat)로 목소리 높이(피치)를 잼. 마이크 점검 3문장의 가운데 높이 = '평소 높이(기준 0)'
#      (3문장이 없으면 이번 상담 전체의 가운데 높이로 대신함)
#   4) 상담원이 말한 구간을 찾아 대화의 상담원 줄과 시간 순서로 짝지음
#   5) 줄마다: 평소보다 몇 반음 높은지, 높낮이 변화 폭(반음), 1초에 몇 글자인지 → 메모
#        [음성: 한 톤 높음] 평소보다 highSemitones(기본 2) 반음 이상 높음
#        [음성: 딱딱]       높낮이 변화 폭이 flatSemitones(기본 2) 반음 미만
#        [음성: 평이]       위 둘 다 아님 (평소 높이 그대로)
#        [음성: 빠름]       1초에 fastCharsPerSec(기본 6) 글자 초과 (다른 메모와 함께 붙음)
# 언제: 판도라가 녹음이 있는 상담(record_audio)을 채점할 때 evaluate.py 가 부릅니다.
#   혼자 시험: scripts/pandora/.venv/bin/python scripts/pandora/voice/analyze_voice.py <상담 id>
# 리뷰 포인트:
#  - AI 모델이 아니라 계산 도구입니다. 같은 녹음이면 늘 같은 결과가 나옵니다.
#  - 반음으로 비교하므로 원래 목소리가 낮은 사람·높은 사람 모두 공평합니다.
#  - 짧은 말("네", "아")은 판단하기 어려워 메모를 붙이지 않습니다.
#  - 녹음 파일은 임시 폴더에서만 쓰고 분석이 끝나면 지웁니다.
#  - 기준값은 판도라 설정(settings.json 의 voice)에서 바꿀 수 있고, 관리자 테스트로 맞춰 가는 중입니다.
# =====================
from __future__ import annotations

import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

import numpy as np
import parselmouth

BUCKET = "recordings"
DEFAULT_VOICE_SETTINGS = {
    "highSemitones": 2.0,  # 평소보다 이만큼(반음) 이상 높으면 '한 톤 높음'
    "flatSemitones": 2.0,  # 높낮이 변화 폭(반음, 표준편차)이 이보다 작으면 '딱딱'
    "fastCharsPerSec": 6.0,  # 1초에 이보다 많은 글자를 말하면 '빠름'
}
# 이보다 짧게 말한 줄은 판단하지 않음
MIN_VOICED_SEC = 0.6
MIN_CHARS = 4
# 말 구간 나누기: 이보다 짧은 쉼은 같은 구간으로 이음 / 이보다 짧은 소리는 버림
MERGE_GAP_SEC = 0.6
MIN_SEGMENT_SEC = 0.25
# 녹음이 끝나고 마지막 조각이 올라올 때까지 기다리는 시간(상담 종료 후 초)
SETTLE_SEC = 20


# ---------- 보관함에서 받기 ----------
def _req(url: str, key: str, path: str, data: dict | None = None):
    req = urllib.request.Request(
        f"{url.rstrip('/')}{path}",
        data=json.dumps(data).encode("utf-8") if data is not None else None,
        method="POST" if data is not None else "GET",
        headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as res:
        return res.read()


def list_recording(url: str, key: str, session_id: str) -> list[str]:
    raw = _req(url, key, f"/storage/v1/object/list/{BUCKET}", {"prefix": session_id, "limit": 1000, "sortBy": {"column": "name", "order": "asc"}})
    names = [x["name"] for x in json.loads(raw.decode("utf-8"))]
    return sorted(n for n in names if re.match(r"^(learner|customer|baseline)-\d{4}\.\w+$", n))


def download(url: str, key: str, session_id: str, name: str) -> bytes:
    return _req(url, key, f"/storage/v1/object/{BUCKET}/{session_id}/{urllib.parse.quote(name)}")


def to_wav(src: Path, dst: Path) -> None:
    """ffmpeg 로 16kHz 모노 wav 로 바꿈 (이어 붙인 webm 조각도 읽음)."""
    if not shutil.which("ffmpeg"):
        raise RuntimeError("ffmpeg 가 없습니다. 노트북에서 brew install ffmpeg 를 실행해 주세요.")
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(src), "-ac", "1", "-ar", "16000", str(dst)],
        check=True,
    )


# ---------- 숫자 재기 ----------
def semitones(hz: np.ndarray | float, ref: float):
    return 12.0 * np.log2(np.asarray(hz) / ref)


def pitch_track(snd: parselmouth.Sound, floor: float, ceiling: float) -> tuple[np.ndarray, np.ndarray]:
    """(시각, Hz) — 목소리가 없는 순간(0)은 뺌."""
    p = snd.to_pitch_ac(time_step=0.01, pitch_floor=floor, pitch_ceiling=ceiling)
    f = p.selected_array["frequency"]
    t = p.xs()
    m = f > 0
    return t[m], f[m]


def pitch_range(sounds: list[parselmouth.Sound]) -> tuple[float, float]:
    """1차로 넓게(75~600Hz) 잰 뒤, 그 사람 분포로 범위를 다시 잡음 (남녀·개인 차이 대응, De Looze & Hirst 방식)."""
    allf = np.concatenate([pitch_track(s, 75, 600)[1] for s in sounds] or [np.array([])])
    if allf.size < 20:
        return 75.0, 600.0
    q15, q85 = np.percentile(allf, [15, 85])
    return max(60.0, 0.75 * q15), min(700.0, 1.5 * q85)


def speech_segments(snd: parselmouth.Sound) -> list[tuple[float, float]]:
    """상담원 채널에서 말한 구간 찾기: 소리 세기가 '조용할 때'보다 확실히 큰 곳."""
    it = snd.to_intensity(minimum_pitch=75, time_step=0.01)
    db = it.values[0]
    t = it.xs()
    if db.size == 0:
        return []
    quiet = np.percentile(db, 20)
    loud = np.percentile(db, 95)
    thr = max(quiet + 10.0, loud - 25.0)
    on = db > thr
    segs: list[list[float]] = []
    for ti, v in zip(t, on):
        if not v:
            continue
        if segs and ti - segs[-1][1] <= MERGE_GAP_SEC:
            segs[-1][1] = ti
        else:
            segs.append([ti, ti])
    return [(a, b + 0.01) for a, b in segs if b - a >= MIN_SEGMENT_SEC]


def _chars(text: str) -> int:
    """말한 글자 수 (공백·문장부호·가명처리 표시 [ ] 제외)."""
    text = re.sub(r"\[[^\]]*\]", "", text or "")
    return len(re.sub(r"[\s\.,!?~…·'\"“”‘’()\-]", "", text))


# ---------- 줄과 짝짓기 ----------
def _iso_ms(s: str) -> float:
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000


def assign_segments(segs: list[tuple[float, float]], msgs: list[dict]) -> dict[int, list[tuple[float, float]]]:
    """상담사 줄마다 '그 줄 바로 앞에 말한 소리'만 모음.
    msgs: 모든 줄(고객 포함)을 시간 순서로 [{seq, role, t}] (t = 녹음 시작 기준 초, 자막이 저장된 시각).
    자막은 말이 끝난 뒤 저장되므로, 상담사 줄 i 의 소리 = (바로 앞 줄이 저장된 시각 ~ i 가 저장된 시각 + 0.8초) 사이.
    고객이 짧게 "아…" 하고 끼어든 사이에도 상담사가 쉬지 않고 이어 말하면 소리 구간이 하나로 붙어 있어서, 줄 시각으로 잘라 나눔."""
    out: dict[int, list[tuple[float, float]]] = {}
    prev_t = -1e9
    prev_end = -1e9
    for m in msgs:
        if m["role"] == "learner":
            lo = max(prev_t, prev_end)
            hi = m["t"] + 0.8
            parts = [(max(a, lo), min(b, hi)) for a, b in segs if b > lo and a < hi]
            out[m["seq"]] = [(a, b) for a, b in parts if b - a >= 0.1]
            prev_end = hi
        prev_t = m["t"]
    return out


# ---------- 전체 ----------
def analyze_session(url: str, key: str, session_id: str, settings: dict | None = None, wait: bool = True) -> dict | None:
    """녹음이 있으면 분석 결과, 없으면 None.
    결과: {ok, reference, thresholds, lines: {seq: {...}}, summary, note}"""
    th = {**DEFAULT_VOICE_SETTINGS, **(settings or {})}
    rows = json.loads(
        _req(url, key, f"/rest/v1/sessions?select=record_audio,recording,ended_at&id=eq.{session_id}").decode("utf-8")
    )
    if not rows or not rows[0].get("record_audio"):
        return None
    sess = rows[0]
    rec = sess.get("recording") or {}
    # 쉬운 설명: 상담이 방금 끝났으면 마지막 녹음 조각이 올라올 때까지 잠깐 기다림
    if wait and sess.get("ended_at"):
        left = SETTLE_SEC - (time.time() - _iso_ms(sess["ended_at"]) / 1000)
        if 0 < left <= SETTLE_SEC:
            time.sleep(left)

    names = list_recording(url, key, session_id)
    learner = [n for n in names if n.startswith("learner-")]
    baseline = [n for n in names if n.startswith("baseline-")]
    if not learner:
        return None
    all_msgs = json.loads(
        _req(url, key, f"/rest/v1/messages?select=seq,role,content,created_at&session_id=eq.{session_id}&order=seq.asc").decode("utf-8")
    )
    msgs = [m for m in all_msgs if m["role"] == "learner"]

    tmp = Path(tempfile.mkdtemp(prefix="pandora-voice-"))
    try:
        ext = learner[0].rsplit(".", 1)[-1]
        joined = tmp / f"learner.{ext}"
        with joined.open("wb") as f:
            for n in learner:
                f.write(download(url, key, session_id, n))
        to_wav(joined, tmp / "learner.wav")
        call = parselmouth.Sound(str(tmp / "learner.wav"))

        base_sounds: list[parselmouth.Sound] = []
        for i, n in enumerate(baseline):
            b = tmp / f"b{i}.{n.rsplit('.', 1)[-1]}"
            b.write_bytes(download(url, key, session_id, n))
            try:
                to_wav(b, tmp / f"b{i}.wav")
                base_sounds.append(parselmouth.Sound(str(tmp / f"b{i}.wav")))
            except subprocess.CalledProcessError:
                pass

        floor, ceiling = pitch_range(base_sounds + [call])
        t_call, f_call = pitch_track(call, floor, ceiling)
        base_f = np.concatenate([pitch_track(s, floor, ceiling)[1] for s in base_sounds] or [np.array([])])
        if base_f.size >= 30:
            ref_hz, ref_src = float(np.median(base_f)), "baseline"
        elif f_call.size >= 30:
            ref_hz, ref_src = float(np.median(f_call)), "session"
        else:
            return {"ok": False, "note": "녹음에서 목소리를 충분히 찾지 못했어요.", "lines": {}}

        segs = speech_segments(call)
        started_ms = rec.get("startedAt")
        timed = [{"seq": m["seq"], "role": m["role"], "t": (_iso_ms(m["created_at"]) - started_ms) / 1000} for m in all_msgs] if started_ms else []
        l_times = [x["t"] for x in timed if x["role"] == "learner"]
        duration = call.get_total_duration()
        # 쉬운 설명: 시간이 크게 어긋나면(브라우저 시계 문제 등) 줄별로 짝짓지 않고 통화 전체만 봄
        aligned = bool(l_times) and l_times[-1] > 0 and l_times[0] < duration + 30 and l_times[-1] < duration + 120
        groups = assign_segments(segs, timed) if aligned else {}

        lines: dict[int, dict] = {}
        for m in msgs:
            g = groups.get(m["seq"], [])
            if not g:
                continue
            voiced_sec = sum(b - a for a, b in g)
            mask = np.zeros_like(t_call, dtype=bool)
            for a, b in g:
                mask |= (t_call >= a) & (t_call <= b)
            f = f_call[mask]
            chars = _chars(m["content"])
            entry = {
                "sec": round(voiced_sec, 2),
                "chars": chars,
                "cps": round(chars / voiced_sec, 1) if voiced_sec > 0 else None,
            }
            tags: list[str] = []
            if f.size >= 20 and voiced_sec >= MIN_VOICED_SEC and chars >= MIN_CHARS:
                st = semitones(f, ref_hz)
                entry["st"] = round(float(np.median(st)), 1)
                entry["range"] = round(float(np.std(st)), 1)
                if entry["st"] >= th["highSemitones"]:
                    tags.append("한 톤 높음")
                elif entry["range"] < th["flatSemitones"]:
                    tags.append("딱딱")
                else:
                    tags.append("평이")
                if entry["cps"] and entry["cps"] > th["fastCharsPerSec"]:
                    tags.append("빠름")
            entry["tags"] = tags
            lines[m["seq"]] = entry

        all_st = semitones(f_call, ref_hz)
        tag_count: dict[str, int] = {}
        for e in lines.values():
            for t in e["tags"]:
                tag_count[t] = tag_count.get(t, 0) + 1
        judged = [e for e in lines.values() if e["tags"]]
        rates = [e["cps"] for e in judged if e.get("cps")]
        summary = {
            "medianSemitones": round(float(np.median(all_st)), 1),
            "rangeSemitones": round(float(np.std(all_st)), 1),
            "charsPerSec": round(float(np.median(rates)), 1) if rates else None,
            "judgedLines": len(judged),
            "tagCount": tag_count,
            "callSeconds": round(duration, 1),
        }
        note = None
        if not aligned:
            note = "녹음 시간과 대화 줄을 맞추지 못해 통화 전체 숫자만 보냈어요."
        elif not judged:
            note = "판단할 만큼 길게 말한 상담사 줄이 없었어요."
        return {
            "ok": True,
            "reference": {"source": ref_src, "hz": round(ref_hz, 1)},
            "pitchRange": [round(floor), round(ceiling)],
            "thresholds": th,
            "lines": lines,
            "summary": summary,
            "note": note,
        }
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def voice_tag(entry: dict | None) -> str:
    """대화 줄 끝에 붙일 메모. 예) [음성: 한 톤 높음 · 빠름]"""
    if not entry or not entry.get("tags"):
        return ""
    return f" [음성: {' · '.join(entry['tags'])}]"


def summary_text(v: dict) -> str:
    """AI 채점에 함께 보내는 통화 전체 요약 한 단락."""
    s = v["summary"]
    ref = "마이크 점검 3문장(평소 목소리)" if v["reference"]["source"] == "baseline" else "이번 통화 전체의 가운데 높이(마이크 점검 녹음이 없어 대신함)"
    tc = ", ".join(f"{k} {n}줄" for k, n in s["tagCount"].items()) or "없음"
    rate = f"{s['charsPerSec']}글자/초" if s.get("charsPerSec") else "알 수 없음"
    lines = [
        "# 음성 분석 (녹음을 숫자로 잰 결과 · 판도라)",
        f"- 기준(0): {ref}",
        f"- 통화 전체: 평소보다 {s['medianSemitones']:+}반음, 높낮이 변화 폭 {s['rangeSemitones']}반음, 말 빠르기 가운데 {rate}",
        f"- 줄별 메모 집계(판단한 {s['judgedLines']}줄): {tc}",
    ]
    if v.get("note"):
        lines.append(f"- 참고: {v['note']}")
    return "\n".join(lines)


if __name__ == "__main__":
    # 혼자 시험: 상담 id 하나의 음성 분석 결과를 화면에 보여 줌 (DB에 저장하지 않음)
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "emotion"))
    import analyze as emo  # noqa: E402

    if len(sys.argv) < 2:
        raise SystemExit("사용법: analyze_voice.py <상담 id>")
    env = emo.load_env()
    res = analyze_session(env["NEXT_PUBLIC_SUPABASE_URL"], env["SUPABASE_SERVICE_ROLE_KEY"], sys.argv[1].strip(), wait=False)
    if res is None:
        raise SystemExit("녹음이 없는 상담이에요.")
    print(json.dumps(res, ensure_ascii=False, indent=1))
    if res.get("ok"):
        print("\n" + summary_text(res))
