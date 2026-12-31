# ===== 쉬운 설명 =====
# 무엇: 판도라의 '음성 → 글' 부품입니다(2026-12-31). 통화 녹음 파일을 국내 음성 전사 회사에 보내 글과 화자 번호를 받습니다.
#   - 리턴제로(rtzr)와 네이버 CLOVA Speech(clova) 두 곳을 지원하고, 어느 곳이든 결과를 '같은 모양'으로 돌려줍니다:
#       [{"speaker": "0", "text": "안녕하십니까…", "start": 0.0, "end": 3.2}, ...]   (start/end 는 초)
#     그래서 판도라는 어느 회사인지 몰라도 되고, 회사를 바꿀 때는 관리 페이지 설정과 키만 바꾸면 됩니다.
#   - compress(): 올린 녹음을 목소리만 남기고 작게 줄입니다(모노 16kHz mp3). 30분 통화가 약 7MB 가 되어
#     Supabase 파일 크기 한도(무료 50MB)에 들어가고, 전사 품질에는 거의 영향이 없습니다(12/31 시험).
# 언제: 관리 페이지(admin.py)가 녹음을 올릴 때 compress(), 판도라 채점(evaluate.py)이 녹음을 글로 바꿀 때 transcribe().
#   혼자 시험: scripts/pandora/.venv/bin/python scripts/pandora/stt.py <녹음 파일> [rtzr|clova]
# 리뷰 포인트:
#   - 키는 .env 또는 서버 환경변수: RTZR_CLIENT_ID, RTZR_CLIENT_SECRET / CLOVA_SPEECH_INVOKE_URL, CLOVA_SPEECH_SECRET
#   - 국내 회사만 씁니다(녹음 원본이 해외로 나가지 않게, 2026-12-31 결정). 두 곳 모두 화자 2명으로 나눠 달라고 요청합니다.
#   - 고객사 실제 녹음은 고객사 동의(교육·AI 분석 목적, 전사 업체 위탁)가 있을 때만 올립니다.
#   - 이 파일은 표준 라이브러리 + ffmpeg 만 씁니다(관리 페이지 서버에도 가볍게 올라가게).
# =====================
from __future__ import annotations

import json
import mimetypes
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "emotion"))
import analyze as emo  # noqa: E402  (load_env: .env + 서버 환경변수)

PROVIDERS = {"rtzr": "리턴제로", "clova": "CLOVA Speech"}
DEFAULT_PROVIDER = "rtzr"
RTZR_API = "https://openapi.vito.ai/v1"
RTZR_WAIT_SECONDS = 30 * 60  # 리턴제로 결과를 기다리는 최대 시간


class SttError(RuntimeError):
    """음성 → 글 변환 실패 (키 없음, 회사 서버 오류 등)."""


# ---------- 녹음 줄이기 ----------
def compress(src: Path, dst: Path) -> float:
    """녹음을 모노 16kHz mp3(32kbps)로 줄여 dst 에 저장하고 길이(초)를 돌려줍니다."""
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", str(dst)],
            check=True,
            capture_output=True,
            timeout=600,
        )
    except FileNotFoundError as e:
        raise SttError("ffmpeg 가 설치돼 있지 않아 녹음을 줄이지 못했어요.") from e
    except subprocess.CalledProcessError as e:
        raise SttError("녹음 파일을 읽지 못했어요(오디오 파일이 맞는지 확인해 주세요).") from e
    return duration(dst)


def duration(path: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
        capture_output=True,
        text=True,
        timeout=60,
    ).stdout.strip()
    try:
        return round(float(out), 1)
    except ValueError:
        return 0.0


# ---------- 공통 ----------
def _key(env: dict, name: str) -> str:
    v = env.get(name)
    if not v:
        raise SttError(f"{name} 가 없습니다(.env 또는 서버 환경변수에 넣어 주세요).")
    return v


def _multipart(fields: dict[str, str], file_field: str, file_path: Path) -> tuple[bytes, str]:
    """파일 1개 + 글자 칸들을 multipart/form-data 로 묶음."""
    boundary = "----pandora" + uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8"))
    ctype = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{file_field}"; filename="{file_path.name}"\r\n'
        f"Content-Type: {ctype}\r\n\r\n".encode("utf-8")
        + file_path.read_bytes()
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _call(url: str, data: bytes | None = None, headers: dict | None = None, method: str | None = None, timeout: int = 120) -> dict:
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method or ("POST" if data is not None else "GET"))
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        raise SttError(f"전사 서버 오류 {e.code}: {detail}") from e
    except urllib.error.URLError as e:
        raise SttError(f"전사 서버에 연결하지 못했어요: {e.reason}") from e


# ---------- 리턴제로 ----------
def _rtzr(path: Path, env: dict) -> list[dict]:
    body = urllib.parse.urlencode({"client_id": _key(env, "RTZR_CLIENT_ID"), "client_secret": _key(env, "RTZR_CLIENT_SECRET")}).encode()
    token = _call(f"{RTZR_API}/authenticate", body, {"Content-Type": "application/x-www-form-urlencoded"})["access_token"]
    auth = {"Authorization": f"Bearer {token}"}
    # 쉬운 설명: 화자 2명으로 나누기, 숫자·전화번호를 읽기 좋게(010-1234-5678), 말버릇("어", "음")은 지우지 않음(상담 평가에 필요)
    config = {"use_diarization": True, "diarization": {"spk_count": 2}, "use_itn": True, "use_disfluency_filter": False}
    data, ctype = _multipart({"config": json.dumps(config)}, "file", path)
    job = _call(f"{RTZR_API}/transcribe", data, {**auth, "Content-Type": ctype}, timeout=600)["id"]
    waited = 0
    while waited < RTZR_WAIT_SECONDS:
        time.sleep(3)
        waited += 3
        r = _call(f"{RTZR_API}/transcribe/{job}", headers=auth)
        if r.get("status") == "completed":
            return [
                {
                    "speaker": str(u.get("spk", "")),
                    "text": u.get("msg", "").strip(),
                    "start": round(u.get("start_at", 0) / 1000, 2),
                    "end": round((u.get("start_at", 0) + u.get("duration", 0)) / 1000, 2),
                }
                for u in r["results"]["utterances"]
            ]
        if r.get("status") == "failed":
            raise SttError(f"리턴제로가 글로 바꾸지 못했어요: {r.get('error') or r}")
    raise SttError("리턴제로 결과를 30분 넘게 기다렸지만 오지 않았어요.")


# ---------- CLOVA Speech ----------
def _clova(path: Path, env: dict) -> list[dict]:
    invoke = _key(env, "CLOVA_SPEECH_INVOKE_URL").rstrip("/")
    params = {
        "language": "ko-KR",
        "completion": "sync",
        "wordAlignment": False,
        "fullText": True,
        "diarization": {"enable": True, "speakerCountMin": 2, "speakerCountMax": 2},
    }
    data, ctype = _multipart({"params": json.dumps(params)}, "media", path)
    r = _call(
        f"{invoke}/recognizer/upload",
        data,
        {"X-CLOVASpeech-API-Key": _key(env, "CLOVA_SPEECH_SECRET"), "Content-Type": ctype},
        timeout=1800,
    )
    if r.get("result") != "COMPLETED":
        raise SttError(f"CLOVA 가 글로 바꾸지 못했어요: {r.get('message') or r.get('result')}")
    return [
        {
            "speaker": str((s.get("speaker") or {}).get("label", "")),
            "text": s.get("text", "").strip(),
            "start": round(s.get("start", 0) / 1000, 2),
            "end": round(s.get("end", 0) / 1000, 2),
        }
        for s in r.get("segments", [])
    ]


def transcribe(path: Path, provider: str = DEFAULT_PROVIDER) -> list[dict]:
    """녹음 → [{speaker, text, start, end}] (빈 글은 뺌). provider: rtzr / clova"""
    if provider not in PROVIDERS:
        raise SttError(f"모르는 전사 회사예요: {provider}")
    env = emo.load_env()
    out = (_rtzr if provider == "rtzr" else _clova)(path, env)
    return [u for u in out if u["text"]]


# ---------- 화자 → 상담원/고객 ----------
def to_lines(utterances: list[dict], swap: bool = False) -> list[dict]:
    """화자 번호를 상담원/고객으로 바꾸고, 같은 사람이 이어서 한 말은 한 줄로 합칩니다.
    규칙(2026-12-31 사용자 결정): 처음 말한 사람 = 상담원, 나머지 = 고객. swap=True 면 반대로(관리 페이지 '상담원/고객 바꾸기')."""
    if not utterances:
        return []
    first = utterances[0]["speaker"]
    lines: list[dict] = []
    for u in utterances:
        role = "learner" if (u["speaker"] == first) != swap else "customer"
        if lines and lines[-1]["role"] == role:
            lines[-1]["content"] += " " + u["text"]
            lines[-1]["end"] = u["end"]
        else:
            lines.append({"seq": len(lines) + 1, "role": role, "content": u["text"], "start": u["start"], "end": u["end"]})
    return lines


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit("사용법: stt.py <녹음 파일> [rtzr|clova]")
    utt = transcribe(Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else DEFAULT_PROVIDER)
    for line in to_lines(utt):
        print(f"[{line['seq']}] {'상담원' if line['role'] == 'learner' else '고객'} ({line['start']:.0f}초): {line['content']}")
