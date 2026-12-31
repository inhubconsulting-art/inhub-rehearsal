# ===== 쉬운 설명 =====
# 무엇: 판도라 채점 시험 도구. 페르소나온 상담 대화를 받아
#       ① 감정 분석(한국어 감정 모델, emotion/analyze.py 재사용) → ② 프롬프트 조립
#       [고객사 평가표 엑셀(Supabase 보관함, store.py)의 평가 기준 시트 + 판정 예시 시트(few-shot)
#        + 시나리오 정답 정보 + 감정 분석 요약 + 대화]
#       → ③ OpenAI 한 번 호출 → ④ 평가 리포트(평가표 항목 점수 + 잘한 점·개선점 등 + 감정 그래프·감정 해설)를 만듭니다.
#       few-shot(판정 예시 시트) 효과를 보려고 '있음/없음' 두 가지로 채점해 나란히 비교할 수 있습니다.
# 언제: 판도라 평가 품질을 시험할 때, 그리고 연습 상담을 채점해 웹 리포트에 올릴 때 노트북에서 실행합니다.
#   사용법 (저장소 맨 위 폴더에서):
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --recent 3              # few-shot 있음/없음 비교
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --recent 3 --fewshot on # few-shot 있음만
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --recent 3 --client 안산도시공사  # 그 고객사 엑셀로 채점
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --session <상담 id>    # 상담 하나 채점 → 웹 리포트(DB)에 저장
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --watch               # 새로 끝난 연습 상담을 자동 채점 → DB 저장
# 리뷰 포인트:
#   - DB 에 쓰는 것은 --session / --watch 뿐이고, 개인 연습·관리자 미리보기 상담만 씁니다(실제 교육 차수는 건드리지 않음).
#     evaluations 표의 같은 자리(상담당 1개)에 저장하므로 웹 리포트 화면이 판도라 결과로 바뀝니다. prompt_version 이 'pandora-' 로 시작.
#   - 평가표는 고객사마다 엑셀 1개입니다(2026-12-23 사용자 결정: md 평가표·공통 예시·고객사 예시를 겹쳐 넣던 방식은 삭제).
#     엑셀은 Supabase Storage pandora 버킷 + pandora_rubrics 표(store.py, 2026-12-30부터. 예전엔 노트북 pandora-local/clients). 읽는 규칙은 xlsx_rubric.py.
#     어느 고객사 엑셀로 채점할지는 관리 페이지 ① 설정의 '채점할 고객사'(정식 엑셀이 있는 고객사만 고를 수 있음)로 정합니다.
#     평가표_초안.xlsx(확인 전 초안)만 있는 고객사는 채점에 쓰지 않습니다(2026-12-23 사용자 결정: 대체 채점 없이 단순하게).
#   - 점수는 평가표 단계(예: 5/3/1점) 중 하나만 허용합니다. AI가 다른 값을 주면 가까운 단계로 고치고 '고침' 표시를 남깁니다.
#   - 총점 = 기본 항목 100점 + 가감점(0~100). 녹음이 없어 음성으로만 알 수 있는 것은 엑셀에 적힌 잠정 점수로 두고 '평가자 확인 필요'에 남깁니다.
#     PINO(인허브) 엑셀: 통화 만족도는 AI의 C1~C6 판정으로 프로그램이 판정절차대로 계산, 음성과 전달력은 7점 잠정,
#     불쾌 유발 언행(음성 확인)은 적용 안 함, 맞이인사 성명은 글에 이름이 있으면 잠정 인정 (사용자 결정 2026-12-22).
#   - 감정 분석은 점수에 쓰지 않고, 리포트의 '감정 흐름 해설'(어떤 상담사 말에 감정이 바뀌었는지)에만 씁니다.
#   - 순서: DB 에서 대화 읽기 → 감정 분석(원문, 노트북 안) → 가명처리(pii/mask.py, 노트북 안) → OpenAI 채점.
#     OpenAI 로는 가명처리한 대화만 보냅니다(설정 pseudonymize 를 끄면 원문). DB 의 대화 원문은 바꾸지 않습니다.
#     가명처리는 아직 보완 전입니다(경계가 덜 가려지거나 '금식' 같은 말을 이름으로 착각할 수 있음).
#   - (2026-12-30) 구글 클라우드 VM에서도 돌 수 있게: Supabase 주소·키·OpenAI 키를 .env 파일 말고 서버 환경변수로도 읽고
#     (emotion/analyze.py load_env), --watch 는 '최근 3일 안에 끝났는데 판도라 결과가 없는 상담'을 찾아 재시작 사이에 놓친 상담도 채점합니다.
#     서버에 설치할 패키지 목록은 requirements.txt.
#   - (2026-12-31) 통화 녹음 올리기: 관리 페이지에서 올린 녹음(pandora_uploads)도 --watch 가 채점합니다(score_upload).
#     순서: 녹음 받기 → 국내 전사 회사(stt.py, 설정 sttProvider)로 글+화자 → 처음 말한 사람 = 상담원
#     → 가명처리 → 녹음 원본 바로 삭제 → 감정 분석(가린 글) → 고른 고객사 평가표로 채점 → 리포트를 Supabase 에 저장.
#     DB·리포트에는 가명처리한 글만 남습니다. 시나리오가 없으므로 대화 내용만으로 채점하고, 음성과 전달력은 잠정 점수입니다.
#     혼자 시험: scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --upload <올린 녹음 번호>
# =====================
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "emotion"))
sys.path.insert(0, str(Path(__file__).resolve().parent / "pii"))
import analyze as emo  # noqa: E402  (감정 분석 도구를 그대로 다시 씀)
import mask as pii  # noqa: E402  (가명처리 시험 도구를 그대로 다시 씀)

sys.path.insert(0, str(Path(__file__).resolve().parent))
import xlsx_rubric as xr  # noqa: E402  (엑셀 평가표 읽기·통화 만족도 계산)

sys.path.insert(0, str(Path(__file__).resolve().parent / "voice"))
import analyze_voice as av  # noqa: E402  (녹음 피치 분석, 2026-12-28)

import store  # noqa: E402  (설정·평가표를 Supabase 에서 읽고 쓰는 한 곳, 2026-12-30)
import stt  # noqa: E402  (음성 → 글, 국내 전사 회사, 2026-12-31)

LOCAL = emo.ROOT / "pandora-local"
# 쉬운 설명 (2026-12-30): 고객사 평가표 엑셀(평가 기준 + 판정 예시가 한 파일)과 판도라 설정은 이제 Supabase 에 있습니다(store.py).
#   정식 평가표(final)만 채점에 쓰고, 초안(draft)은 확인 전이라 채점에 쓰지 않습니다.
#   예전 노트북 폴더(pandora-local/clients, settings.json)는 옮기기 전 백업으로만 남고 읽지 않습니다.
#   Supabase 에 연결이 안 되면 노트북 파일로 대신 채점하지 않고 멈춥니다(2026-12-30 사용자 결정).
# 쉬운 설명: 채점 모델 기본값. 판도라 관리 페이지(admin.py)의 설정 > .env 의 PANDORA_EVAL_MODEL > 이 값 순서로 정합니다.
DEFAULT_MODEL = "gpt-5.4-mini"
DEFAULT_SETTINGS = {
    "evalModel": "",  # 비어 있으면 .env 또는 DEFAULT_MODEL
    "emotionModels": ["m44", "m11"],  # emotion/analyze.py 의 MODELS key
    "defaultClient": "인허브",  # 채점할 고객사 (자동 채점·웹 리포트 저장·채점 시험). 이 고객사의 평가표 엑셀로 채점
    "pseudonymize": True,  # 채점 AI(OpenAI)로 보내기 전에 대화를 가명처리할지
    # 쉬운 설명: 채점 AI의 생각 깊이(reasoning effort). 비우면 모델 기본값. 높일수록 점수가 덜 흔들리지만 느리고 비쌈.
    #   쓸 수 있는 값: none / low / medium / high (.env 의 PANDORA_EVAL_REASONING 이 있으면 그 값이 먼저)
    "evalReasoning": "",
    # 쉬운 설명: 녹음 음성 분석 기준값 (2026-12-28). 관리자 테스트 녹음을 들어 보며 맞추는 중입니다.
    #   highSemitones: 평소보다 몇 반음 높으면 '한 톤 높음' / flatSemitones: 높낮이 변화 폭이 몇 반음 미만이면 '딱딱'
    #   fastCharsPerSec: 1초에 몇 글자 넘게 말하면 '빠름'
    "voice": dict(av.DEFAULT_VOICE_SETTINGS),
    # 쉬운 설명 (2026-12-31): 올린 통화 녹음을 글로 바꿀 회사. rtzr = 리턴제로, clova = 네이버 CLOVA Speech (stt.py)
    "sttProvider": stt.DEFAULT_PROVIDER,
}


def _sx(fn, *args, **kwargs):
    """store.py 호출. Supabase 문제면 이유를 알려 주고 멈춤(노트북 파일로 대신하지 않음)."""
    try:
        return fn(*args, **kwargs)
    except store.StoreError as e:
        raise SystemExit(f"판도라 설정·평가표를 Supabase 에서 다루지 못했습니다: {e}") from e


def load_settings() -> dict:
    """판도라 설정 읽기 (Supabase app_settings 의 'pandora' 줄. 아직 없으면 기본값)."""
    data = dict(DEFAULT_SETTINGS)
    saved = _sx(store.get_settings)
    if saved is None:
        print("※ Supabase 에 판도라 설정이 아직 없어 기본값을 씁니다(migrate_to_supabase.py 로 옮기거나 관리 페이지에서 저장).", file=sys.stderr)
    else:
        data.update({k: v for k, v in saved.items() if k in DEFAULT_SETTINGS})
    valid = {m["key"] for m in emo.MODELS}
    data["emotionModels"] = [k for k in data.get("emotionModels") or [] if k in valid] or list(DEFAULT_SETTINGS["emotionModels"])
    return data


def save_settings(data: dict, actor: str | None = None) -> dict:
    """설정 저장. 이 코드가 모르는 칸(다른 브랜치에서 추가한 칸 등)은 지우지 않고 그대로 둡니다.
    actor = 바꾼 사람(관리 페이지 로그인 계정 id). 노트북에서 저장하면 비어 있습니다."""
    merged = {**DEFAULT_SETTINGS, **{k: v for k, v in data.items() if k in DEFAULT_SETTINGS}}
    current = _sx(store.get_settings) or {}
    _sx(store.put_settings, {**current, **merged}, actor)
    return merged

# ---------- 고객사 평가표 (엑셀 1개, Supabase) ----------
def list_clients() -> list[str]:
    """평가표(정식 또는 초안)가 있는 고객사 이름 목록."""
    return _sx(store.list_clients)


def client_xlsx(name: str) -> Path:
    """정식 평가표를 내려받아 둔 파일 경로 (없으면 멈춤 — has_excel 로 먼저 확인)."""
    path = _sx(store.rubric_file, name, "final")
    if path is None:
        raise SystemExit(f"'{name}' 의 정식 평가표 엑셀이 Supabase 에 없습니다.")
    return path


def has_excel(name: str | None) -> bool:
    return bool(name) and _sx(store.has_rubric, name, "final")


def load_excel(path: Path, name: str) -> dict:
    """엑셀 평가표 → 채점에 쓰는 모양. AI가 채점하는 항목(items)에서 통화 만족도(프로그램 계산)·잠정 점수 항목은 뺌."""
    x = xr.load_excel_rubric(path)
    if x["errors"]:
        raise SystemExit(f"'{name}' 평가표 엑셀에 문제가 있습니다:\n- " + "\n- ".join(x["errors"]))
    skip = set(x["provisional"]) | ({xr.SATISFACTION_ITEM} if x["satisfaction"] else set())
    return {
        "name": name,
        "format": "excel",
        "text": x["text"],
        "examples": x["examples"],
        "items": [(n, lv) for n, lv in x["allItems"] if n not in skip],
        "allItems": x["allItems"],
        "adjustments": x["adjustments"],
        "provisional": x["provisional"],
        "satisfaction": x["satisfaction"],
        "sheets": x["sheets"],
        "warnings": x["warnings"],
    }


def load_for_client(client_name: str | None, settings: dict) -> dict:
    """채점에 쓸 평가표 = 그 고객사 엑셀 (고객사를 안 주면 설정의 '채점할 고객사'). 엑셀이 없으면 멈춤."""
    name = client_name or settings.get("defaultClient") or DEFAULT_SETTINGS["defaultClient"]
    if not has_excel(name):
        ready = ", ".join(c for c in list_clients() if has_excel(c)) or "없음"
        raise SystemExit(f"'{name}' 의 정식 평가표 엑셀이 Supabase 에 없습니다 (엑셀이 있는 고객사: {ready})")
    return load_excel(client_xlsx(name), name)


def rubric_label(rubric: dict) -> str:
    """리포트에 보여 줄 평가표 이름 (= 고객사 이름)."""
    return rubric["name"]


def rubric_summary(rubric: dict) -> dict:
    """채점 결과에 함께 남기는 평가표 요약 (리포트 표·웹 결과에 씀). items 에 기본 항목 전체를 담음."""
    return {
        "name": rubric_label(rubric),
        "file": store.rubric_path(rubric["name"], "final"),  # Supabase pandora 버킷 안 경로
        "format": "excel",
        "items": rubric["allItems"],
        "adjustments": rubric["adjustments"],
        "provisional": rubric["provisional"],
        "satisfaction": rubric["satisfaction"],
    }


# ---------- 재료 읽기 ----------
def read_local(path: Path) -> str:
    if not path.exists():
        raise SystemExit(f"{path} 파일이 없습니다.")
    # 맨 위 <!-- 쉬운 설명 --> 주석은 AI에게 보내지 않음
    return re.sub(r"<!--.*?-->", "", path.read_text(encoding="utf-8"), flags=re.S).strip()


def load_scenario(conv: dict) -> dict | None:
    """대화의 시나리오 버전 내용을 앱 DB에서 읽기만 합니다 (정답 정보·필수 절차용)."""
    if not conv.get("scenario_id"):
        return None
    env = emo.load_env()
    rows = emo.supabase_get(
        env["NEXT_PUBLIC_SUPABASE_URL"],
        env["SUPABASE_SERVICE_ROLE_KEY"],
        f"scenario_versions?select=content&scenario_id=eq.{conv['scenario_id']}&version=eq.{conv['scenario_version']}",
    )
    return rows[0]["content"] if rows else None


def bullets(xs) -> str:
    xs = [x for x in (xs or []) if str(x).strip()]
    return "\n".join(f"- {x}" for x in xs) if xs else "- (없음)"


def scenario_block(sc: dict | None, end_reason: str | None) -> str:
    if not sc:
        return "# 시나리오 정보\n(시나리오 정보를 찾지 못했습니다. 대화 내용만으로 판단하세요.)"
    b, r = sc.get("briefing", {}), sc.get("rubric", {})
    steps = "\n".join(f"- {s['id']}: {s['label']}" for s in r.get("requiredSteps", [])) or "- (없음)"
    return f"""# 시나리오 정보 (채점 기준이 되는 정답)
상황: {sc.get('title', '')}
{b.get('summary', '')}
상담사의 응대 목표: {b.get('learnerGoal', '')}
상담사가 알고 있는 사실 (정답 기준, 업무 숙지도 판단에 씀):
{bullets(b.get('facts'))}
지켜야 할 정책:
{bullets(b.get('policies'))}
고객이 묻지 않아도 반드시 안내해야 할 내용 (missedInfo 판단 기준):
{bullets(r.get('mustInform'))}
연결·이관할 수 있는 곳: {', '.join(b.get('handoffTargets') or []) or '(지정 없음)'}
이관 기준: {r.get('handoffExpected') or '(지정 없음: 상담사가 답할 수 없는 전문 판단·권한 밖 요청이면 이관 필요)'}
고객의 숨은 동기 (상담사 비공개): {sc.get('persona', {}).get('hiddenMotive') or '(없음)'}
대화 종료 방식: {end_reason or '(알 수 없음)'}

# 시나리오 필수 절차 (checklist 에 모두 포함)
{steps}"""


# ---------- 가명처리 ----------
_pii_model = None


def pseudonymize(conv: dict, settings: dict) -> dict:
    """대화를 가명처리해 conv["sendLines"](OpenAI 로 보낼 대화)와 conv["pii"](무엇을 가렸는지)를 채움.
    감정 분석이 끝난 뒤에 부릅니다. 설정에서 끄면 원문을 그대로 보냅니다."""
    global _pii_model
    if not settings.get("pseudonymize", True):
        conv["sendLines"] = conv["lines"]
        conv["pii"] = {"on": False, "count": 0, "items": []}
        return conv
    if _pii_model is None:
        _pii_model = pii.PiiModel()
    rows = pii.mask_conversation(_pii_model, conv["lines"])
    conv["sendLines"] = [{**l, "content": r["masked"]} for l, r in zip(conv["lines"], rows)]
    items = [
        {"seq": r["seq"], "text": f["text"], "tag": f["tag"], "label": f["label"], "score": f["score"]}
        for r in rows
        for f in r["found"]
        if f.get("tag")
    ]
    conv["pii"] = {"on": True, "count": len(items), "items": items}
    return conv


def transcript_block(lines: list[dict], voice: dict | None = None) -> str:
    """대화 글. 녹음 분석이 있으면 상담사 줄 끝에 [음성: …] 메모를 붙임 (2026-12-28)."""
    who = {"learner": "상담사", "customer": "고객"}
    vl = (voice or {}).get("lines") or {}
    return "# 대화 (대괄호 숫자 = 발화 번호 seq)\n" + "\n".join(
        f"[{l['seq']}] {who.get(l['role'], l['role'])}: {l['content']}"
        + (av.voice_tag(vl.get(l["seq"])) if l["role"] == "learner" else "")
        for l in lines
    )


def rubric_with_voice(rubric: dict) -> dict:
    """녹음 분석이 있을 때: 잠정 점수 항목(음성으로만 판단하던 '음성과 전달력' 등)을 AI 채점 항목으로 되돌림."""
    if not rubric.get("provisional"):
        return rubric
    sat = {xr.SATISFACTION_ITEM} if rubric.get("satisfaction") else set()
    return {
        **rubric,
        "items": [(n, lv) for n, lv in rubric["allItems"] if n not in sat],
        "provisional": {},
        "voiceItems": list(rubric["provisional"]),
    }


def emotion_block(models: emo.Models, er: dict) -> str:
    """감정 분석 결과를 AI가 읽기 쉬운 글로 요약."""
    keys = emo.main_keys(models)
    by_key = {m["key"]: m for m in models.loaded}
    rows = []
    for t in er["turns"]:
        temp = sum(emo.temperature(t["whole"][k]) for k in keys) / len(keys)
        labels = " / ".join(
            f'{by_key[k]["short"]}: ' + ", ".join(f'{x["label"]} {x["p"]:.0%}' for x in t["whole"][k]["top"][:2]) for k in keys
        )
        rows.append(f"[{t['seq']}] 고객 감정 → {labels} · 감정 온도 {temp:+.2f}")
    tps = emo.turning_points(models, er["turns"])
    tp_rows = []
    for tp in tps:
        t = er["turns"][tp["index"]]
        prev = f"상담사 [{t['learner']['seq']}] 발화 뒤 " if t.get("learner") else ""
        tp_rows.append(f"- {prev}고객 [{t['seq']}] 감정이 {'나빠짐 ▲' if tp['delta'] > 0 else '누그러짐 ▼'} ({tp['delta']:+.2f})")
    return f"""# 고객 감정 분석 결과 (한국어 감정 분류 모델이 고객 발화마다 측정)
읽는 법: 감정 온도 = 불만·분노 정도 − 긍정·안심 정도 (+1 화남 ~ 0 평범 ~ −1 누그러짐).
주의: 이 모델은 감정의 '종류'는 잘 잡지만 '세기'는 잘 못 잽니다. 이미 화난 고객이 더 화난 경우는 온도가 더 오르지 않을 수 있습니다.
감정 분석은 점수에 쓰지 않습니다. 점수는 반드시 대화를 직접 읽고 평가표 기준으로 매기세요. 감정 분석은 emotionReview(감정 흐름 요약)와 turningPointReasons(감정이 바뀐 이유) 작성에만 씁니다.
{chr(10).join(rows)}
감정이 크게 바뀐 지점:
{chr(10).join(tp_rows) if tp_rows else '- (없음)'}"""


INSTRUCTIONS_HEAD = """당신은 경력 15년의 CS 교육 강사이자, 고객사 평가표로 상담을 채점하는 평가자입니다.
아래 평가표로 '상담사'의 응대를 채점하고 코칭 리포트를 씁니다. 목적은 코칭입니다. 구체적이고 따뜻하되 문제는 분명히 짚습니다.
"""

def _josa(word: str, with_final: str, without_final: str) -> str:
    """받침 있으면 with_final(은·과), 없으면 without_final(는·와)."""
    last = word.strip()[-1:] or " "
    if "가" <= last <= "힣":
        return with_final if (ord(last) - 0xAC00) % 28 else without_final
    return without_final


def _quote_list(names: list[str], topic: bool = True) -> str:
    """['A', 'B'] → "'A'와 'B'는" (topic=True 면 끝에 은/는)."""
    out = ""
    for i, n in enumerate(names):
        out += f"'{n}'"
        if i < len(names) - 1:
            out += _josa(n, "과", "와") + " "
    return out + (_josa(names[-1], "은", "는") if topic and names else "")


# 쉬운 설명: 엑셀 평가표용 채점 규칙. 평가 기준 자체는 엑셀 원문(아래 '[엑셀 시트]')을 따르고,
#   여기에는 '무엇을 어떤 칸에 쓰는지'와 '전사문만 있을 때의 처리'(사용자 결정 2026-12-22)만 적습니다.
#   PINO 전용 규칙(맞이인사 성명·통화 만족도·습관어)은 그 항목·시트가 엑셀에 있을 때만 들어갑니다.
def scoring_rules(rubric: dict) -> str:
    items, adj, prov, sat = rubric["items"], rubric["adjustments"], rubric["provisional"], rubric["satisfaction"]
    first, levels = items[0]
    text_sheets = [s for s in rubric["sheets"] if s != xr.SHEETS["examples"]]
    skip = ([xr.SATISFACTION_ITEM] if sat else []) + list(prov)
    item_names = [n for n, _ in rubric["allItems"]]
    L = [
        "",
        "# 채점 규칙 (엑셀 평가표)",
        f"- 평가 기준은 아래 '[엑셀 시트]' 원문({' · '.join(text_sheets)})과 '판정 예시' 시트입니다.",
        "  원문의 판정 기준·예외·경계 판단(두 단계가 겹치면 낮은 단계, 같은 원인은 한 번만 차감 등)을 그대로 따릅니다.",
        "  원문이 가리키는 다른 시트는 제공되지 않습니다.",
        f"- itemScores: 기본 항목 중 {', '.join(repr(n) for n, _ in items)} {len(items)}개를 모두, 표 순서대로 채점합니다.",
        f"  score 는 그 항목의 점수 단계 중 하나만 씁니다(예: '{first}' 항목은 {', '.join(map(str, levels))} 중 하나). applicable 은 항상 true.",
    ]
    if skip:
        L.append(f"  {_quote_list(skip)} itemScores 에 넣지 않습니다(프로그램이 처리합니다).")
    L += [
        "- reason: 원문 '점수별 판정 기준'의 어느 단계에 해당하는지(원문 표현을 살려)와 근거를 한두 문장으로. 근거 상담사 발화 번호를 evidenceSeqs 에.",
    ]
    vitems = rubric.get("voiceItems") or []
    if vitems:
        L += [
            "- 이 상담은 녹음이 있습니다. 상담사 발화 끝의 [음성: …] 메모와 '# 음성 분석' 요약은 녹음을 숫자로 잰 결과입니다",
            "  (상담사 본인의 평소 목소리 대비 높이·높낮이 변화·말 빠르기만 잼).",
            f"  · {_quote_list(vitems)} 이 메모와 엑셀 원문·신호어 사전으로 채점합니다. 메모 뜻:",
            "    [음성: 한 톤 높음] = 신호어 사전의 [한 톤 높음](밝은 음성), [음성: 평이] = 평소 높이 그대로(원문의 '사무적·평이한 톤'에 가까움),",
            "    [음성: 딱딱] = [딱딱], [음성: 빠름] = [빠름].",
            "  · 통화 전체 흐름으로 판단합니다(예: 처음만 한 톤 높고 뒤로 평이·딱딱이 이어지면 원문대로 낮은 단계). 고객 되묻기·번호 끊어 읽기처럼",
            "    글로 보이는 신호도 함께 봅니다. 메모가 없는 줄(짧은 말)은 판단 근거에서 뺍니다.",
            "  · 메모가 재지 않는 것(소리 크기 '작음', 발음 '또박또박', 불쾌한 어조·한숨)은 추정하지 않습니다. 필요하면 reviewNotes 에 적습니다.",
            "- 그 밖의 전사문 처리:",
        ]
    else:
        L.append("- 이 상담은 녹음 없이 글로 받아쓴 전사문만 있습니다. 전사문 처리:")
    auto_notes = [f"'{n}' 잠정 점수" for n in prov]
    if xr.GREETING_ITEM in item_names:
        top = dict(rubric["allItems"])[xr.GREETING_ITEM][0]
        L += [
            f"  · {xr.GREETING_ITEM}: 첫 상담사 발화에 이름이 글로 있으면 성명을 잠정 인정합니다(발음은 확인할 수 없음). reason 끝에 \"(성명 잠정 인정 · 발음 확인 필요)\".",
            "    개인정보 보호로 [이름1]·[성명]처럼 가려진 이름도 이름을 말한 것으로 봅니다(신호어 사전: '실명 또는 [성명]').",
            f"    잠정 인정한 성명은 요소 1개로 셉니다. 인사말·소속·성명이 첫 발화에 모두 있으면 {top}점입니다(발음 불안정은 음성 확인 때 평가자가 반영).",
        ]
        auto_notes.append("'성명 발음' 확인 필요")
    if auto_notes:
        # 쉬운 설명: 모든 메모가 '점수'·'필요'처럼 받침 없이 끝나서 '와'·'는'을 씀
        joined = (", ".join(auto_notes[:-1]) + "와 " if len(auto_notes) > 1 else "") + auto_notes[-1]
        L.append(f"  · {joined}는 프로그램이 자동으로 남기므로 reviewNotes 에 따로 쓰지 않습니다.")
    L += [
        "- 마무리(종료) 인사: 고객이 먼저 끊어 상담사가 마무리할 기회가 없었더라도 원문 기준 그대로 채점합니다(인사 없이 끝났으면 그 항목의 가장 낮은 단계). '해당 없음'이나 잠정 점수로 두지 않습니다. (사용자 결정 2026-12-22)",
        "  · 어조·발음·한숨처럼 음성으로만 알 수 있는 것은 추정하지 않습니다. 원문이 '음성 근거가 없으면 보류'라고 한 경우는",
        "    글로 확인되는 내용만으로 가능한 높은 단계를 잠정 적용하고, reviewNotes 에 평가자가 확인할 내용을 적습니다.",
    ]
    if adj:
        L += [
            f"- adjustments: 가점·감점 {', '.join(repr(a['name']) + '(' + format(a['value'], '+d') + ')' for a in adj)} 각각 applied(이 통화에 해당하는지), reason, evidenceSeqs 를 씁니다. 해당 없으면 applied=false, reason 은 짧게.",
            "  각 사유는 한 통화에 한 번만. 같은 행동은 가장 직접적인 항목에서만 반영합니다.",
        ]
        voice = [a["name"] for a in adj if a["voiceOnly"]]
        if voice:
            L.append(f"  {_quote_list(voice)} 원문대로 음성으로 확인해야 하므로 applied=false 로 두고, 의심되는 발화가 있으면 reason 과 reviewNotes 에 적습니다.")
    if sat:
        L += [
            f"- satisfaction: '{xr.SHEETS['satisfaction']}' 시트대로 C1~C6 를 하나씩 judgment(O·△·X), reason(세부 기준 C1-1 등과 근거), evidenceSeqs 로 판정합니다.",
            "  C2 는 O 또는 X 만 씁니다. 적용할 상황 자체가 없는 세부 기준은 판정에서 빼고, 그 요소 전체에 해당 상황이 없으면 O 입니다.",
            "- expectations: 기대 이상 요소 E1~E5 중 이 통화에 있는 것만 code, reason, evidenceSeqs 로. 없으면 빈 배열.",
            f"- {xr.SATISFACTION_ITEM} 점수(10/7/4/1)는 직접 매기지 않습니다. 프로그램이 판정절차의 '점수 계산'(미충족 개수·1점 우선·상한)대로 계산합니다.",
        ]
    if "습관어" in rubric["text"]:
        L.append("- habitFeedback: 원문 '습관어 피드백 (무감점)'. 단순 습관어(어, 뭐냐면, 그니깐 등)가 있으면 원문 '작성 예시'처럼 한두 문장, 없으면 빈 문자열.")
    else:
        L.append("- habitFeedback: 빈 문자열로 둡니다.")
    L += [
        "- reviewNotes: 평가자가 원음이나 음성으로 확인해야 할 부분 [{item, note}]. 없으면 빈 배열.",
        "- 판정 예시 시트의 '권장 표현'과 '개선 원안'의 말투를 improvements.betterExample 에 참고합니다.",
        "",
    ]
    return "\n".join(L)


REPORT_RULES = """- goodPoints 2~3개, improvements 2~3개: 반드시 '상담사' 발화의 seq 와 그 발화 원문 일부(quote)를 인용합니다. 고객 발화는 인용하지 않습니다.
- improvements.betterExample: 매뉴얼 화법(청유형·긍정화법·쿠션화법)으로 그 상황에서 그대로 따라 말할 수 있는 문장.
- checklist: 시나리오 필수 절차마다 수행 여부와 근거 발화 seq (없으면 null). 필수 절차가 없으면 빈 배열.
- missedInfo: '반드시 안내해야 할 내용'과 '상담사가 알고 있는 사실·정책'에 비춰 빠뜨렸거나(missing) 틀리게(wrong) 안내한 내용.
  고객이 되묻지 않았다고 누락이 면제되지 않습니다(고객은 정답을 모름). 각 항목에 고객에게 생길 문제(impact)와 그대로 말할 안내 문장(howToSay). 없으면 빈 배열.
- handoffReview: 연결·이관(또는 회신 약속)이 필요했는지(needed), 실제로 했는지(done), comment 에 한두 문장(필요 없었고 안 했으면 빈 문자열).
- emotionReview: '감정 흐름 요약'. 고객 감정이 처음·중간·끝에 어떻게 변했는지 두세 문장으로 이야기하듯 씁니다.
  (예: "처음엔 불만이 컸으나, 중반에 공감 표현 후 누그러졌고 마지막엔 안심한 상태로 끝났습니다.")
  감정 분석이 놓친 장면(이미 화난 고객이 더 화난 경우 등)이 대화에 보이면 그것도 짚습니다.
- turningPointReasons: 감정 분석의 '감정이 크게 바뀐 지점'마다 하나씩, 고객 발화 번호(customerSeq)와 이유(reason).
  reason 은 직전 상담사 말의 어떤 점(표현·태도·내용) 때문에 고객 감정이 나빠지거나 누그러졌는지 한두 문장.
  (예: "대안 없이 '규정상 안 된다'고 거절해, 고객이 무시당했다고 느껴 불만이 커졌습니다.")
  감정이 바뀐 지점이 없으면 빈 배열.
- recommendation: 가장 보완이 필요한 평가표 항목 하나와 이유.
- oneLineSummary: 한 문장 총평.
- 모든 서술은 한국어로 씁니다. 대화가 짧아도 있는 발화 안에서 평가합니다."""


def instructions_for(rubric: dict) -> str:
    """채점 규칙 글 (고른 고객사 엑셀의 항목·가감점·잠정 점수·통화 만족도 여부를 채워 넣음)."""
    return INSTRUCTIONS_HEAD + scoring_rules(rubric) + "\n# 리포트 규칙\n" + REPORT_RULES


def output_schema(rubric: dict) -> dict:
    def obj(props: dict) -> dict:
        return {"type": "object", "additionalProperties": False, "required": list(props), "properties": props}

    s, i, b = {"type": "string"}, {"type": "integer"}, {"type": "boolean"}
    seqs = {"type": "array", "items": i}
    item_names = [n for n, _ in rubric["items"]]
    rec_names = [n for n, _ in rubric["allItems"]]
    # 쉬운 설명: 엑셀에 있는 것만 칸을 만듦 (가감점 · 통화 만족도 C1~C6 판정 · 기대 이상 요소) + 습관어 · 평가자 확인 필요
    extra: dict = {}
    if rubric["adjustments"]:
        extra["adjustments"] = {
            "type": "array",
            "items": obj({"name": {"type": "string", "enum": [a["name"] for a in rubric["adjustments"]]}, "applied": b, "reason": s, "evidenceSeqs": seqs}),
        }
    if rubric["satisfaction"]:
        extra["satisfaction"] = {
            "type": "array",
            "items": obj({"code": {"type": "string", "enum": xr.C_CODES}, "judgment": {"type": "string", "enum": ["O", "△", "X"]}, "reason": s, "evidenceSeqs": seqs}),
        }
        extra["expectations"] = {"type": "array", "items": obj({"code": {"type": "string", "enum": xr.E_CODES}, "reason": s, "evidenceSeqs": seqs})}
    extra["habitFeedback"] = s
    extra["reviewNotes"] = {"type": "array", "items": obj({"item": s, "note": s})}
    return obj(
        {
            **extra,
            "itemScores": {
                "type": "array",
                "items": obj(
                    {"item": {"type": "string", "enum": item_names}, "applicable": b, "score": i, "reason": s, "evidenceSeqs": {"type": "array", "items": i}}
                ),
            },
            "oneLineSummary": s,
            "goodPoints": {"type": "array", "items": obj({"messageSeq": i, "quote": s, "reason": s})},
            "improvements": {"type": "array", "items": obj({"messageSeq": i, "quote": s, "problem": s, "betterExample": s})},
            "checklist": {"type": "array", "items": obj({"stepId": s, "label": s, "done": b, "evidenceSeq": {"type": ["integer", "null"]}})},
            "missedInfo": {
                "type": "array",
                "items": obj({"item": s, "kind": {"type": "string", "enum": ["missing", "wrong"]}, "impact": s, "howToSay": s}),
            },
            "handoffReview": obj({"needed": b, "done": b, "comment": s}),
            "emotionReview": s,
            "turningPointReasons": {"type": "array", "items": obj({"customerSeq": i, "reason": s})},
            "recommendation": obj({"item": {"type": "string", "enum": rec_names}, "reason": s}),
        }
    )


# ---------- 채점 ----------
def grade_from_score(score: int) -> str:
    # 기존 앱과 같은 등급 기준 (packages/shared/src/evaluation.ts gradeFromScore)
    return "S" if score >= 90 else "A" if score >= 80 else "B" if score >= 70 else "C" if score >= 60 else "D"


def _fit_level(name: str, value, levels: list[int], warnings: list[str]) -> tuple[int, bool]:
    """점수를 평가표 단계로 맞춤 (단계에 없으면 가까운 단계, 같으면 낮은 쪽)."""
    if value in levels:
        return value, False
    fixed = min(levels, key=lambda v: (abs(v - (value or 0)), v))
    warnings.append(f"{name}: {value}점 → 평가표 단계 {fixed}점으로 고침")
    return fixed, True


def postprocess_excel(raw: dict, learner_seqs: set[int], rubric: dict) -> dict:
    """엑셀 평가표: 항목 점수 검사 → 잠정 점수 → 가감점 → 통화 만족도 계산(판정절차) → 총점(기본 100점 + 가감점, 0~100)."""
    warnings: list[str] = []
    review = [dict(n) for n in raw.get("reviewNotes", [])]
    by_item = {x["item"]: x for x in raw.get("itemScores", [])}
    levels_of = dict(rubric["allItems"])
    got: dict[str, dict] = {}
    for name, levels in rubric["items"]:
        x = by_item.get(name)
        if not x:
            warnings.append(f"{name}: 채점 누락")
            got[name] = {"item": name, "score": None, "max": levels[0], "reason": "(채점 누락)", "evidenceSeqs": [], "fixed": False}
            continue
        score, fixed = _fit_level(name, x["score"], levels, warnings)
        got[name] = {"item": name, "score": score, "max": levels[0], "reason": x["reason"], "evidenceSeqs": x["evidenceSeqs"], "fixed": fixed}
    if xr.GREETING_ITEM in got:
        got[xr.GREETING_ITEM]["provisional"] = True
        review.insert(0, {"item": xr.GREETING_ITEM, "note": "성명 발음은 전사문으로 확인할 수 없어요. 원음으로 확인해 주세요."})
    # 쉬운 설명: 엑셀에 "<항목>은 N점을 잠정"이라고 적힌 항목 (녹음이 없어 음성으로 판단할 수 없음)
    for name, value in rubric["provisional"].items():
        got[name] = {
            "item": name,
            "score": value,
            "max": levels_of[name][0],
            "reason": f"전사문만 있어 평가표 채점 원칙(음성 판단)대로 {value}점을 잠정 적용했어요. 음성 확인 후 평가자가 확정합니다.",
            "evidenceSeqs": [],
            "fixed": False,
            "provisional": True,
        }
        review.insert(0, {"item": name, "note": f"음성 확인 전 잠정 {value}점이에요. 녹음으로 확인해 확정해 주세요."})

    # 쉬운 설명: 가감점. 음성으로만 확인하는 사유(불쾌 유발 언행)는 전사문으로 적용하지 않음
    by_adj = {a["name"]: a for a in raw.get("adjustments", [])}
    adjustments = []
    for a in rubric["adjustments"]:
        x = by_adj.get(a["name"]) or {"applied": False, "reason": "(판정 누락)", "evidenceSeqs": []}
        if a["name"] not in by_adj:
            warnings.append(f"{a['name']}: 가감점 판정 누락 → 적용 안 함")
        applied = bool(x["applied"])
        if a["voiceOnly"]:
            if applied:
                warnings.append(f"{a['name']}: 음성 확인이 필요한 감점이라 적용하지 않고 확인 필요로 남김")
            review.append({"item": a["name"], "note": "음성으로 확인해야 하는 감점이라 전사문으로는 적용하지 않았어요." + (f" 의심 발화: {x['reason']}" if applied else "")})
            applied = False
        adjustments.append({"name": a["name"], "value": a["value"], "applied": applied, "voiceOnly": a["voiceOnly"], "reason": x["reason"], "evidenceSeqs": x["evidenceSeqs"]})
    applied_names = {a["name"] for a in adjustments if a["applied"]}

    # 쉬운 설명: 통화 만족도 — 엑셀에 '통화 만족도' 항목이 있을 때만. AI의 C1~C6 판정 + 기대 이상 요소로 판정절차 계산
    satisfaction = None
    if rubric["satisfaction"]:
        by_c = {c["code"]: c for c in raw.get("satisfaction", [])}
        for code in xr.C_CODES:
            if code not in by_c:
                warnings.append(f"통화 만족도 {code}: 판정 누락 → O 로 봄")
                by_c[code] = {"code": code, "judgment": "O", "reason": "(판정 누락)", "evidenceSeqs": []}
        scores = {n: x["score"] for n, x in got.items()}
        e_list = {e["code"]: e for e in raw.get("expectations", [])}
        e_notes = []
        # 쉬운 설명: E3·E4 규칙은 가리키는 항목·가점이 엑셀에 있을 때만
        if xr.EMPATHY_ITEM in levels_of and "E3" in e_list and scores.get(xr.EMPATHY_ITEM) != 10:
            e_notes.append(f"E3 제외 ({xr.EMPATHY_ITEM} {scores.get(xr.EMPATHY_ITEM)}점, 10점일 때만 인정)")
            e_list.pop("E3")
        if any(a["name"] == xr.NEEDS_BONUS for a in adjustments):
            needs = xr.NEEDS_BONUS in applied_names
            if needs and "E4" not in e_list:
                e_list["E4"] = {"code": "E4", "reason": f"{xr.NEEDS_BONUS} 가점 적용", "evidenceSeqs": next(a["evidenceSeqs"] for a in adjustments if a["name"] == xr.NEEDS_BONUS)}
            elif not needs and "E4" in e_list:
                e_notes.append(f"E4 제외 ({xr.NEEDS_BONUS} 가점이 적용되지 않음)")
                e_list.pop("E4")
        sat = xr.satisfaction_score({c: by_c[c]["judgment"] for c in xr.C_CODES}, set(e_list), scores, applied_names)
        warnings += [f"통화 만족도: {f}" for f in sat["forced"] + e_notes]
        sat_name = xr.SATISFACTION_ITEM
        got[sat_name] = {
            "item": sat_name,
            "score": sat["score"],
            "max": levels_of[sat_name][0],
            "reason": sat["explain"],
            "evidenceSeqs": sorted({s for c in by_c.values() for s in c["evidenceSeqs"]}),
            "fixed": False,
            "computed": True,
        }
        satisfaction = {
            "judgments": [{**by_c[c], "judgment": sat["judgments"][c], "aiJudgment": by_c[c]["judgment"]} for c in xr.C_CODES],
            "expectations": list(e_list.values()),
            "unmet": sat["unmet"],
            "base": sat["base"],
            "caps": sat["caps"],
            "score": sat["score"],
            "explain": sat["explain"],
            "notes": sat["forced"] + e_notes,
        }

    # 쉬운 설명: '평가자 확인 필요'는 항목당 한 줄로 합침 (프로그램 메모 + AI가 덧붙인 구체적인 내용)
    merged: dict[str, str] = {}
    for n in review:
        merged[n["item"]] = f'{merged[n["item"]]} · {n["note"]}' if n["item"] in merged and n["note"] not in merged[n["item"]] else merged.get(n["item"], n["note"])
    review = [{"item": k, "note": v} for k, v in merged.items()]

    items = [{**got[n], "na": False} for n, _ in rubric["allItems"]]
    base = sum(x["score"] or 0 for x in items)
    adj_total = sum(a["value"] for a in adjustments if a["applied"])
    total = max(0, min(100, base + adj_total))
    for kind in ("goodPoints", "improvements"):
        for p in raw.get(kind, []):
            if p["messageSeq"] not in learner_seqs:
                warnings.append(f"{kind} 인용 오류: #{p['messageSeq']}는 상담사 발화가 아님")
    return {
        **raw,
        "format": "excel",
        "items": items,
        "adjustments": adjustments,
        "satisfaction": satisfaction,
        "reviewNotes": review,
        "baseScore": base,
        "adjustTotal": adj_total,
        "textScore": base,
        "textMax": 100,
        "totalScore": total,
        "grade": grade_from_score(total),
        "warnings": warnings,
    }


def build_instructions(use_fewshot: bool, rubric: dict) -> str:
    """AI에게 주는 고정 부분: 채점 규칙 + 평가 기준 시트 + (판정 예시 시트). 매번 같아서 캐싱 할인을 받기 쉬움."""
    text = instructions_for(rubric) + "\n\n" + rubric["text"]
    if use_fewshot and rubric["examples"]:
        text += "\n\n# 채점 예시 (few-shot) · 판정 예시 시트\n" + rubric["examples"]
    return text


def evaluate(
    client, model: str, conv: dict, sc_text: str, emo_text: str, use_fewshot: bool, rubric: dict, voice: dict | None = None
) -> dict:
    # 쉬운 설명: 녹음 분석(줄별 메모)이 있으면 '음성과 전달력'을 잠정 점수 대신 AI가 채점 (2026-12-28)
    has_voice = bool(voice and voice.get("ok") and voice.get("summary", {}).get("judgedLines"))
    if has_voice:
        rubric = rubric_with_voice(rubric)
    instructions = build_instructions(use_fewshot, rubric)
    # 쉬운 설명: 가명처리한 대화(sendLines)가 있으면 그걸 보냄 (원문은 노트북에만)
    voice_text = f"\n\n{av.summary_text(voice)}" if has_voice else ""
    user_input = f"{sc_text}\n\n{emo_text}{voice_text}\n\n{transcript_block(conv.get('sendLines') or conv['lines'], voice if has_voice else None)}"
    started = time.time()
    effort = os.environ.get("PANDORA_EVAL_REASONING") or load_settings().get("evalReasoning") or ""
    res = client.responses.create(
        model=model,
        instructions=instructions,
        input=user_input,
        text={"format": {"type": "json_schema", "name": "pandora_evaluation", "schema": output_schema(rubric), "strict": True}},
        **({"reasoning": {"effort": effort}} if effort else {}),
    )
    raw = json.loads(res.output_text)
    learner_seqs = {l["seq"] for l in conv["lines"] if l["role"] == "learner"}
    out = postprocess_excel(raw, learner_seqs, rubric)
    if has_voice:
        for x in out["items"]:
            if x["item"] in rubric.get("voiceItems", []):
                x["voice"] = True  # 웹 리포트에 '녹음으로 채점' 표시
        for name in rubric.get("voiceItems", []):
            out["reviewNotes"].insert(0, {
                "item": name,
                "note": "녹음을 숫자로 잰 결과(높이·높낮이·빠르기)로 채점했어요. 기준값을 맞추는 중이라 녹음을 들어 확인해 주세요. 소리 크기·발음·불쾌한 어조는 재지 않아요.",
            })
    if voice and voice.get("ok"):
        out["voice"] = voice
    out["rubric"] = rubric_summary(rubric)
    u = res.usage
    out["meta"] = {
        "model": model,
        "rubric": rubric_label(rubric),
        "fewshot": use_fewshot,
        "reasoning": effort or None,
        "client": rubric["name"],
        "seconds": round(time.time() - started, 1),
        "pseudonymized": bool(conv.get("pii", {}).get("on")),
        "voice": has_voice,
        "piiCount": conv.get("pii", {}).get("count", 0),
        "input_tokens": getattr(u, "input_tokens", None),
        "cached_tokens": getattr(getattr(u, "input_tokens_details", None), "cached_tokens", None),
        "output_tokens": getattr(u, "output_tokens", None),
    }
    return out


# ---------- 리포트 화면 ----------
esc = emo.esc


def score_cell(x: dict | None, other: dict | None) -> str:
    if x is None:
        return '<td class="muted">-</td>'
    if x.get("na"):
        return f'<td><div class="sc muted">해당 없음</div><div class="why">{esc(x["reason"])}</div></td>'
    diff = other is not None and (other.get("score"), other.get("na")) != (x.get("score"), x.get("na"))
    fixed = ' <span class="flag" title="AI가 평가표 단계에 없는 점수를 줘서 고침">고침</span>' if x.get("fixed") else ""
    if x.get("provisional"):
        fixed += ' <span class="flag" title="음성 확인 전 잠정 점수">잠정</span>'
    if x.get("computed"):
        fixed += ' <span class="flag" title="C1~C6 판정으로 프로그램이 계산">계산</span>'
    return (
        f'<td><div class="sc{" diff" if diff else ""}">{x["score"] if x["score"] is not None else "-"}'
        f'<span class="max"> / {x["max"]}</span>{fixed}</div>'
        f'<div class="why">{esc(x["reason"])}'
        + (f' <span class="muted">(근거 #{", #".join(map(str, x["evidenceSeqs"]))})</span>' if x.get("evidenceSeqs") else "")
        + "</div></td>"
    )


def items_table(variants: list[tuple[str, dict]]) -> str:
    head = "".join(f"<th>{esc(label)}</th>" for label, _ in variants)
    rubric = variants[0][1]["rubric"]
    rows = []
    for name, levels in rubric["items"]:
        cells = []
        for k, (_, ev) in enumerate(variants):
            x = next(i for i in ev["items"] if i["item"] == name)
            other = None
            if len(variants) > 1:
                other = next(i for i in variants[1 - k][1]["items"] if i["item"] == name)
            cells.append(score_cell(x, other))
        rows.append(f'<tr><th class="iname">{esc(name)}<div class="muted">{levels[0]}점 · 단계 {"/".join(map(str, levels))}</div></th>{"".join(cells)}</tr>')
    # 쉬운 설명: 가점·감점 줄과 '기본 + 가감점' 총점
    for a in rubric["adjustments"]:
        cells = []
        for _, ev in variants:
            x = next(y for y in ev["adjustments"] if y["name"] == a["name"])
            mark = f'{x["value"]:+d}' if x["applied"] else ("음성 확인 필요" if x["voiceOnly"] else "해당 없음")
            ev_s = f' <span class="muted">(근거 #{", #".join(map(str, x["evidenceSeqs"]))})</span>' if x["applied"] and x["evidenceSeqs"] else ""
            cells.append(f'<td><div class="sc{"" if x["applied"] else " muted"}">{mark}</div><div class="why">{esc(x["reason"])}{ev_s}</div></td>')
        rows.append(f'<tr><th class="iname">{"가점" if a["value"] > 0 else "감점"} · {esc(a["name"])}<div class="muted">{a["value"]:+d}점</div></th>{"".join(cells)}</tr>')
    total = "".join(
        f'<td><div class="sc">{ev["totalScore"]}점<span class="max"> · {ev["grade"]}등급</span></div>'
        f'<div class="why">기본 {ev["baseScore"]} / 100 + 가감점 {ev["adjustTotal"]:+d} (0~100점){" · 잠정 점수 포함" if rubric["provisional"] else ""}</div></td>'
        for _, ev in variants
    )
    rows.append(f'<tr class="sum"><th class="iname">총점</th>{total}</tr>')
    return f'<table class="items"><thead><tr><th>평가항목</th>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table>'


def full_report(ev: dict) -> str:
    gp = "".join(f'<li><b>#{p["messageSeq"]}</b> "{esc(p["quote"])}"<br><span class="muted">→ {esc(p["reason"])}</span></li>' for p in ev["goodPoints"])
    im = "".join(
        f'<li><b>#{p["messageSeq"]}</b> "{esc(p["quote"])}"<br>문제: {esc(p["problem"])}<br><span class="better">이렇게: "{esc(p["betterExample"])}"</span></li>'
        for p in ev["improvements"]
    )
    ck = "".join(
        f'<li>{"✅" if c["done"] else "❌"} {esc(c["label"])}'
        + (f' <span class="muted">(#{c["evidenceSeq"]})</span>' if c.get("evidenceSeq") is not None else "")
        + "</li>"
        for c in ev["checklist"]
    ) or '<li class="muted">(시나리오 필수 절차 없음)</li>'
    mi = "".join(
        f'<li><b>{"빠뜨림" if m["kind"] == "missing" else "틀림"}</b> {esc(m["item"])}<br><span class="muted">고객 피해: {esc(m["impact"])}</span><br><span class="better">이렇게: "{esc(m["howToSay"])}"</span></li>'
        for m in ev["missedInfo"]
    ) or '<li class="muted">(없음)</li>'
    h = ev["handoffReview"]
    warn = "".join(f"<li>{esc(w)}</li>" for w in ev["warnings"])
    st = ev.get("satisfaction")
    sat_html = ""
    if st:
        # 쉬운 설명: 통화 만족도는 엑셀에 그 항목이 있을 때만 (PINO 방식)
        jr = "".join(
            f'<li><b>{c["code"]} {esc(c["judgment"])}</b>'
            + (f' <span class="muted">(AI {esc(c["aiJudgment"])} → 규칙으로 고침)</span>' if c["aiJudgment"] != c["judgment"] else "")
            + f' {esc(c["reason"])}'
            + (f' <span class="muted">(#{", #".join(map(str, c["evidenceSeqs"]))})</span>' if c["evidenceSeqs"] else "")
            + "</li>"
            for c in st["judgments"]
        )
        er = "".join(f'<li><b>{esc(e["code"])}</b> {esc(e["reason"])}</li>' for e in st["expectations"]) or '<li class="muted">(없음)</li>'
        sat_html = f"""<div><h4>📞 통화 만족도 판정 근거 (C1~C6)</h4><p><b>{st["score"]}점</b> — {esc(st["explain"])}</p><ul>{jr}</ul>
<h4>✨ 기대 이상 요소</h4><ul>{er}</ul></div>"""
    rv = "".join(f'<li><b>{esc(n["item"])}</b> {esc(n["note"])}</li>' for n in ev["reviewNotes"]) or '<li class="muted">(없음)</li>'
    excel = f"""<div class="cols">
{sat_html}
<div><h4>🎧 평가자 확인 필요</h4><ul>{rv}</ul>
<h4>🗣 습관어 피드백 (무감점)</h4><p>{esc(ev.get("habitFeedback") or "(없음)")}</p></div>
</div>"""
    return f"""<div class="report">
<p class="summary">💬 {esc(ev["oneLineSummary"])}</p>
{excel}
<div class="cols">
<div><h4>👍 잘한 점</h4><ul>{gp}</ul></div>
<div><h4>🛠 개선할 점</h4><ul>{im}</ul></div>
</div>
<div class="cols">
<div><h4>📋 필수 절차</h4><ul>{ck}</ul></div>
<div><h4>⚠️ 빠뜨린·틀린 안내</h4><ul>{mi}</ul></div>
</div>
<div class="cols">
<div><h4>🙂 감정 흐름 요약</h4><p>{esc(ev["emotionReview"])}</p>
<ul>{"".join(f'<li><b>고객 #{t["customerSeq"]}</b> {esc(t["reason"])}</li>' for t in ev.get("turningPointReasons", []))}</ul></div>
<div><h4>🔁 연결·이관</h4><p>필요 {"있음" if h["needed"] else "없음"} · 진행 {"함" if h["done"] else "안 함"}{" · " + esc(h["comment"]) if h["comment"] else ""}</p>
<h4>🎯 가장 보완할 항목</h4><p><b>{esc(ev["recommendation"]["item"])}</b> — {esc(ev["recommendation"]["reason"])}</p></div>
</div>
{f'<details><summary>검사 메모 ({len(ev["warnings"])})</summary><ul class="muted">{warn}</ul></details>' if warn else ""}
</div>"""


def pii_box(p: dict | None) -> str:
    """노트북 리포트에만: 채점 AI로 보내기 전에 무엇을 가렸는지."""
    if not p:
        return ""
    if not p["on"]:
        return '<p class="muted">가명처리 꺼짐 — 채점 AI에 원문을 보냈어요.</p>'
    li = "".join(f'<li>#{x["seq"]} "{esc(x["text"])}" → {esc(x["tag"])} <span class="muted">({x["score"]:.0%})</span></li>' for x in p["items"])
    return f'<details class="more"><summary>가명처리 내역 ({p["count"]}곳 가리고 채점 AI에 보냄)</summary><ul>{li or "<li class=muted>가린 것 없음</li>"}</ul></details>'


def render(models: emo.Models, results: list[dict], created: datetime, model: str) -> str:
    sections = []
    for r in results:
        variants = r["variants"]
        badges = "".join(
            f'<div class="badge-box"><div class="muted">{esc(label)}</div><div class="big">{ev["totalScore"]}<span>점</span> <b>{ev["grade"]}</b></div>'
            f'<div class="muted small">{ev["meta"]["seconds"]}초 · 입력 {ev["meta"]["input_tokens"]} / 출력 {ev["meta"]["output_tokens"]} 토큰</div></div>'
            for label, ev in variants
        )
        er = r["emotion"]
        tps = emo.turning_points(models, er["turns"])
        main_label, main_ev = variants[0]
        others = "".join(
            f"<details class=\"more\"><summary>{esc(label)} 리포트 전체 보기</summary>{full_report(ev)}</details>" for label, ev in variants[1:]
        )
        tr = "".join(
            f'<div class="say"><span class="who">{"상담사" if l["role"] == "learner" else "고객"} #{l["seq"]}</span>{esc(l["content"])}</div>'
            for l in r["lines"]
        )
        sections.append(
            f"""<section><h2>{esc(r["title"])}</h2>
<div class="badges">{badges}</div>
<h3>평가표 점수{" (few-shot 있음 / 없음 비교 · 점수가 다른 칸은 강조)" if len(variants) > 1 else ""}</h3>{items_table(variants)}
<h3>감정 온도 (위 = 화남, 아래 = 누그러짐)</h3>{emo.temp_chart(models, er["turns"], tps)}
<h3>감정이 크게 바뀐 지점</h3>{emo.tp_cards(models, er["turns"], tps)}
<h3>평가 리포트 ({esc(main_label)})</h3>{full_report(main_ev)}
{others}
{pii_box(r.get("pii"))}
<details class="more"><summary>대화 전문 보기 (원문)</summary>{tr}</details>
</section>"""
        )
    rb = results[0]["variants"][0][1]["rubric"]
    score_line = f"기본 {len(rb['items'])}항목(100점) + 가점·감점 {len(rb['adjustments'])}개, 0~100점."
    if rb["satisfaction"]:
        score_line += " 통화 만족도는 C1~C6 판정으로 프로그램이 계산해요."
    if rb["provisional"]:
        score_line += " " + ", ".join(f"{n} {v}점" for n, v in rb["provisional"].items()) + "은 잠정 점수예요(음성 확인 후 확정)."
    extra_css = """
.badges { display:flex; gap:12px; flex-wrap:wrap; margin:8px 0; }
.badge-box { border:1px solid var(--line); border-radius:10px; padding:10px 16px; min-width:180px; }
.badge-box .big { font-size:28px; font-weight:700; } .badge-box .big span { font-size:14px; font-weight:400; margin-left:2px; }
.badge-box .big b { font-size:18px; margin-left:8px; padding:2px 8px; border-radius:6px; background:var(--line); }
.small { font-size:11px; }
table.items { width:100%; max-width:1200px; }
table.items th.iname { width:150px; color:var(--fg); font-size:13px; }
table.items td { width:auto; }
.sc { font-size:18px; font-weight:700; } .sc .max { font-size:12px; font-weight:400; color:var(--muted); }
.sc.diff { color:var(--c1); }
.why { font-size:12.5px; margin-top:2px; }
tr.voice th, tr.voice td { opacity:.55; }
tr.sum th, tr.sum td { border-top:2px solid var(--line); }
.flag { font-size:11px; font-weight:600; color:var(--up); border:1px solid var(--up); border-radius:4px; padding:0 4px; margin-left:4px; }
.report { max-width:1200px; }
.report .summary { font-size:15px; font-weight:600; }
.report .cols { display:grid; grid-template-columns:repeat(auto-fit, minmax(380px, 1fr)); gap:8px 24px; }
.report h4 { font-size:14px; margin:12px 0 4px; }
.report ul { padding-left:18px; margin:0; font-size:13px; } .report li { margin-bottom:8px; }
.report p { font-size:13px; margin:0 0 6px; }
.better { color:var(--down); }
"""
    return f"""<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>판도라 평가 리포트 시험</title>
<style>{emo.report_css()}{extra_css}</style></head><body>
<h1>판도라 평가 리포트 시험</h1>
<p class="note">{created:%Y-%m-%d %H:%M} (한국 시간) · 채점 모델 {esc(model)} · 평가표 <b>{esc(rb["name"])}</b> (Supabase pandora/{esc(rb["file"])})<br>
{score_line}<br>
감정 그래프: 44감정·11감정 모델 평균, 회색 점선은 페르소나온 실습 중 감정(참고).</p>
{"".join(sections)}
</body></html>"""


# ---------- 웹 리포트 연결 (DB 저장) ----------
# 쉬운 설명: 웹 리포트 화면이 판도라 결과인지 알아보는 표시. 결과 모양을 바꾸면 숫자를 올립니다.
PROMPT_VERSION = "pandora-5"  # 2: 감정이 바뀐 이유(turningPoints[].reason) · 3: 고객사별 평가표(meta.rubric) · 4: 엑셀 평가표(가감점·통화 만족도) · 5: 고객사 엑셀 1개(md 평가표 삭제)
# 쉬운 설명: 판도라가 DB 에 저장해도 되는 차수 (개인 연습·관리자 미리보기). 실제 교육 차수는 기존 채점 그대로.
PRACTICE_CLIENTS = ("__practice__", "__preview__")


def _db() -> tuple[str, str]:
    env = emo.load_env()
    url, key = env.get("NEXT_PUBLIC_SUPABASE_URL"), env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise SystemExit(".env 에 NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 가 필요합니다.")
    return url, key


def db_get(path: str):
    url, key = _db()
    return emo.supabase_get(url, key, path)


def db_write(method: str, path: str, body: dict, prefer: str = "return=minimal") -> None:
    url, key = _db()
    req = urllib.request.Request(
        f"{url.rstrip('/')}/rest/v1/{path}",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        method=method,
        headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json", "Prefer": prefer},
    )
    with urllib.request.urlopen(req, timeout=30):
        pass


def practice_cohort_ids() -> list[str]:
    rows = db_get(f"cohorts?select=id&client_name=in.({','.join(PRACTICE_CLIENTS)})")
    return [r["id"] for r in rows]


def _one(x):
    """DB 가 한 개짜리 연결을 목록 또는 값으로 줄 때 하나로 맞춤."""
    return (x[0] if x else None) if isinstance(x, list) else x


def list_sessions(limit: int = 15, since: str | None = None) -> list[dict]:
    """개인 연습·미리보기의 끝난 상담 목록 (최근 순). 판도라 채점 여부 포함."""
    ids = practice_cohort_ids()
    if not ids:
        return []
    q = (
        "sessions?select=id,status,mode,turn_count,started_at,ended_at,scenarios(title),evaluations(prompt_version,total_score,grade)"
        f"&cohort_id=in.({','.join(ids)})&status=neq.active&order=ended_at.desc.nullslast&limit={limit}"
    )
    if since:
        q += f"&ended_at=gte.{urllib.parse.quote(since)}"
    out = []
    for s in db_get(q):
        e = _one(s.get("evaluations"))
        started = datetime.fromisoformat(s["started_at"].replace("Z", "+00:00")).astimezone(emo.KST)
        out.append(
            {
                "id": s["id"],
                "status": s["status"],
                "mode": s["mode"],
                "turns": s.get("turn_count"),
                "title": (s.get("scenarios") or {}).get("title", "시나리오"),
                "started": f"{started:%m/%d %H:%M}",
                "ended_at": s.get("ended_at"),
                "pandora": bool(e and str(e.get("prompt_version", "")).startswith("pandora")),
                "score": e.get("total_score") if e else None,
                "grade": e.get("grade") if e else None,
            }
        )
    return out


def load_session(session_id: str) -> dict:
    """상담 하나를 읽음. 개인 연습·미리보기 상담이 아니면 멈춤."""
    if not re.match(r"^[0-9a-fA-F\-]{36}$", session_id):
        raise SystemExit("상담 id 형식이 올바르지 않습니다.")
    rows = db_get(
        "sessions?select=id,status,cohort_id,started_at,mode,end_reason,scenario_id,scenario_version,scenarios(title)"
        f"&id=eq.{session_id}"
    )
    if not rows:
        raise SystemExit("상담을 찾지 못했습니다.")
    s = rows[0]
    if s["cohort_id"] not in practice_cohort_ids():
        raise SystemExit("판도라는 개인 연습·관리자 미리보기 상담만 웹 리포트에 저장합니다.")
    if s["status"] == "active":
        raise SystemExit("아직 진행 중인 상담입니다.")
    msgs = db_get(f"messages?select=seq,role,content,emotion&session_id=eq.{session_id}&order=seq.asc")
    started = datetime.fromisoformat(s["started_at"].replace("Z", "+00:00")).astimezone(emo.KST)
    return {
        "id": s["id"],
        "status": s["status"],
        "title": f"{(s.get('scenarios') or {}).get('title', '시나리오')} · {started:%Y-%m-%d %H:%M}",
        "lines": msgs,
        "scenario_id": s.get("scenario_id"),
        "scenario_version": s.get("scenario_version"),
        "end_reason": s.get("end_reason"),
    }


def emotion_for_web(models: emo.Models, er: dict) -> dict:
    """웹 리포트 화면용 감정 분석 요약: 고객 발화별 감정 온도·대표 감정, 전환점."""
    keys = emo.main_keys(models)
    by_key = {m["key"]: m for m in models.loaded}
    turns = []
    for t in er["turns"]:
        temp = sum(emo.temperature(t["whole"][k]) for k in keys) / len(keys)
        avg = {g: sum(t["whole"][k]["scores"][g] for k in keys) / len(keys) for g in emo.GROUPS}
        group = max(avg, key=avg.get)
        turns.append(
            {
                "seq": t["seq"],
                "learnerSeq": t["learner"]["seq"] if t.get("learner") else None,
                "temp": round(temp, 3),
                "group": group,
                "groupLabel": f"{emo.GROUPS[group][0]} {emo.GROUPS[group][1]}",
                "labels": [
                    {"model": by_key[k]["short"], "label": x["label"], "p": x["p"]} for k in keys for x in t["whole"][k]["top"][:2]
                ],
            }
        )
    tps = []
    for tp in emo.turning_points(models, er["turns"]):
        t = er["turns"][tp["index"]]
        tps.append(
            {
                "seq": t["seq"],
                "delta": tp["delta"],
                "learnerSeq": t["learner"]["seq"] if t.get("learner") else None,
                "learnerText": t["learner"]["content"] if t.get("learner") else None,
                "customerText": t["customer"],
            }
        )
    return {"models": [by_key[k]["short"] for k in keys], "threshold": emo.TURN_THRESHOLD, "turns": turns, "turningPoints": tps}


def web_result(ev: dict, emotion: dict, learner_seqs: set[int]) -> dict:
    """판도라 채점 결과 → 웹 evaluations.result 모양.
    기존 화면(기록·강사 분석)이 깨지지 않게 기존 칸도 채우고, 판도라만의 내용은 'pandora' 칸에 넣습니다."""
    # 쉬운 설명: AI가 쓴 '감정이 바뀐 이유'를 감정 전환점 카드에 붙임 (고객 발화 번호로 짝지음)
    why = {t["customerSeq"]: t["reason"] for t in ev.get("turningPointReasons", [])}
    tps = [{**t, "reason": why.get(t["seq"], "")} for t in emotion["turningPoints"]]
    emotion = {**emotion, "turningPoints": tps}
    return {
        "oneLineSummary": ev["oneLineSummary"],
        "grade": ev["grade"],
        "totalScore": ev["totalScore"],
        "competencyScores": [],  # 기존 역량 6개 점수는 판도라에 없음 (평가표 항목 점수는 pandora.items)
        "goodPoints": [p for p in ev["goodPoints"] if p["messageSeq"] in learner_seqs],
        "improvements": [p for p in ev["improvements"] if p["messageSeq"] in learner_seqs],
        "checklist": ev["checklist"],
        "emotionTurningPoints": [
            {"messageSeq": t["seq"], "direction": "up" if t["delta"] > 0 else "down", "note": t["reason"] or f"감정 온도 {t['delta']:+.2f}"} for t in tps
        ],
        "missedInfo": ev["missedInfo"],
        "handoffReview": ev["handoffReview"],
        "recommendation": {"item": ev["recommendation"]["item"], "reason": ev["recommendation"]["reason"]},
        "pandora": {
            "version": 2,
            "items": [
                {
                    "item": x["item"],
                    "max": x["max"],
                    "levels": dict(ev["rubric"]["items"])[x["item"]],
                    "score": x.get("score"),
                    "na": bool(x.get("na")),
                    "fixed": bool(x.get("fixed")),
                    "provisional": bool(x.get("provisional")),
                    "computed": bool(x.get("computed")),
                    "voice": bool(x.get("voice")),
                    "reason": x.get("reason", ""),
                    "evidenceSeqs": x.get("evidenceSeqs", []),
                }
                for x in ev["items"]
            ],
            "voiceItems": [],  # 예전 md 평가표의 음성 전용 항목 칸 (지금은 잠정 점수로 items 에 들어감)
            # 쉬운 설명: 녹음 음성 분석 결과 (2026-12-28, 관리자 리포트 표·기준값 맞추기용). 녹음이 없으면 없음
            **({"voice": ev["voice"]} if ev.get("voice") else {}),
            "textScore": ev["textScore"],
            "textMax": ev["textMax"],
            "emotionReview": ev["emotionReview"],
            "emotion": emotion,
            "meta": ev["meta"],
            "warnings": ev["warnings"],
            **excel_web_fields(ev),
        },
    }


def excel_web_fields(ev: dict) -> dict:
    """엑셀 평가표 결과만 가진 칸 (웹 리포트의 가감점 · 통화 만족도 판정 근거 · 평가자 확인 필요 · 습관어 피드백)."""
    st = ev.get("satisfaction")
    out = {
        "format": "excel",
        "baseScore": ev["baseScore"],
        "adjustTotal": ev["adjustTotal"],
        "adjustments": ev["adjustments"],
        "reviewNotes": ev["reviewNotes"],
        "habitFeedback": ev.get("habitFeedback", ""),
    }
    if st:  # 통화 만족도가 있는 엑셀(PINO 방식)만
        out["satisfaction"] = {
            "score": st["score"],
            "explain": st["explain"],
            "judgments": [{k: c[k] for k in ("code", "judgment", "aiJudgment", "reason", "evidenceSeqs")} for c in st["judgments"]],
            "expectations": [{k: e[k] for k in ("code", "reason", "evidenceSeqs")} for e in st["expectations"]],
            "caps": st["caps"],
        }
    return out


def save_to_db(session_id: str, result: dict, model: str) -> None:
    """evaluations 표의 그 상담 자리에 저장(있으면 덮어씀) → 상담 상태를 '평가 완료'로."""
    db_write(
        "POST",
        "evaluations?on_conflict=session_id",
        {
            "session_id": session_id,
            "grade": result["grade"],
            "total_score": result["totalScore"],
            "result": result,
            "model": model,
            "prompt_version": PROMPT_VERSION,
        },
        prefer="resolution=merge-duplicates,return=minimal",
    )
    db_write("PATCH", f"sessions?id=eq.{session_id}&status=neq.active", {"status": "evaluated"})


def resolve_model(arg_model: str | None, settings: dict) -> str:
    env = emo.load_env()
    return arg_model or settings["evalModel"] or os.environ.get("PANDORA_EVAL_MODEL") or env.get("PANDORA_EVAL_MODEL") or DEFAULT_MODEL


def openai_client():
    from openai import OpenAI

    key = os.environ.get("OPENAI_API_KEY") or emo.load_env().get("OPENAI_API_KEY")
    if not key:
        raise SystemExit(".env 에 OPENAI_API_KEY 가 필요합니다.")
    return OpenAI(api_key=key)


def score_session(
    models: emo.Models, client, session_id: str, arg_model: str | None = None, save: bool = True, arg_client: str | None = None
) -> dict | None:
    """상담 하나: 감정 분석 → 채점(판정 예시 포함, 설정의 채점할 고객사 엑셀) → DB 저장 → 노트북에도 리포트 파일."""
    settings = load_settings()
    model = resolve_model(arg_model, settings)
    rubric = load_for_client(arg_client or settings["defaultClient"] or None, settings)
    conv = load_session(session_id)
    learner_seqs = {l["seq"] for l in conv["lines"] if l["role"] == "learner"}
    if not learner_seqs:
        # 기존 채점과 같은 규칙: 상담사가 한마디도 안 했으면 평가하지 않음
        print(f"상담사 발화가 없어 평가하지 않음: {conv['title']}", file=sys.stderr)
        if save:
            db_write("PATCH", f"sessions?id=eq.{session_id}&status=in.(ended,evaluating)", {"status": "failed"})
        return None
    print(f"감정 분석: {conv['title']}", file=sys.stderr)
    er = emo.analyze_conversation(models, conv)
    pseudonymize(conv, settings)  # 감정 분석(원문) 다음, OpenAI 로 보내기 전
    # 쉬운 설명: 녹음이 있는 상담(관리자 테스트 등)이면 음성 분석 (2026-12-28). 실패해도 채점은 지금처럼 계속(음성 7점 잠정)
    voice = None
    try:
        url, key = _db()
        voice = av.analyze_session(url, key, session_id, settings.get("voice"))
        if voice:
            print(f"  음성 분석: {av.summary_text(voice).splitlines()[2] if voice.get('ok') else voice.get('note')}", file=sys.stderr)
    except Exception as e:  # noqa: BLE001
        print(f"  ※ 음성 분석 실패 (음성은 잠정 점수로 채점): {e}", file=sys.stderr)
    ev = evaluate(client, model, conv, scenario_block(load_scenario(conv), conv.get("end_reason")), emotion_block(models, er), True, rubric, voice)
    result = web_result(ev, emotion_for_web(models, er), learner_seqs)
    if save:
        save_to_db(session_id, result, model)
    created = datetime.now(emo.KST)
    out = LOCAL / "reports" / created.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    payload = {"created": created.isoformat(), "model": model, "conversations": [{"id": conv["id"], "title": conv["title"], "pii": conv["pii"], "evaluations": {"few-shot 있음": ev}}]}
    (out / "result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    row = {"id": conv["id"], "title": conv["title"], "lines": conv["lines"], "pii": conv["pii"], "emotion": er, "variants": [("few-shot 있음", ev)]}
    (out / "report.html").write_text(render(models, [row], created, model), encoding="utf-8")
    print(
        f"  - {conv['title']}: {ev['totalScore']}점 {ev['grade']} · 평가표 {rubric_label(rubric)} ({ev['meta']['seconds']}초)"
        + (" → 웹 리포트에 저장" if save else " (저장 안 함)"),
        file=sys.stderr,
    )
    print(f"완료: {out / 'report.html'}", flush=True)
    return result


# ---------- 올린 통화 녹음 채점 (2026-12-31) ----------
UPLOAD_SCENARIO = "# 시나리오 정보\n(실제 통화 녹음이라 시나리오 정보가 없습니다. 대화 내용만으로 판단하세요.)"
UPLOAD_MAX_TRIES = 2


def _transcribe_upload(row: dict, settings: dict) -> list[dict]:
    """녹음 → 글(가명처리) → DB 저장 → 녹음 원본 삭제. 가명처리한 대화 줄을 돌려줍니다."""
    import tempfile

    provider = settings.get("sttProvider") or stt.DEFAULT_PROVIDER
    store.update_upload(row["id"], status="transcribing", stt_provider=provider, error=None)
    with tempfile.TemporaryDirectory(prefix="pandora-upload-") as tmp:
        audio = Path(tmp) / "audio.mp3"
        audio.write_bytes(store.upload_audio(row["audio_path"]))
        print(f"  음성 → 글 ({stt.PROVIDERS.get(provider, provider)})…", file=sys.stderr)
        lines = stt.to_lines(stt.transcribe(audio, provider))
    if not lines:
        raise SystemExit("녹음에서 말소리를 찾지 못했어요.")
    conv = {"lines": lines}
    pseudonymize(conv, settings)  # 원문 글은 이 함수 안에서만 쓰고 저장하지 않음
    masked = [{**l, "content": m["content"]} for l, m in zip(lines, conv["sendLines"])]
    store.update_upload(row["id"], transcript=masked, audio_path=None)
    store.delete_objects([row["audio_path"]])  # 쉬운 설명: 글로 바꿨으니 녹음 원본은 바로 지움 (2026-12-31 결정)
    print(f"  글로 바꿈: {len(masked)}줄 · 가명처리 {conv['pii']['count']}곳 · 녹음 원본 삭제", file=sys.stderr)
    return masked


def score_upload(models: emo.Models, client, row: dict) -> dict | None:
    """올린 녹음 하나: (글이 없으면) 전사·가명처리 → 감정 분석 → 고른 고객사 평가표로 채점 → 결과·리포트 저장."""
    settings = load_settings()
    model = resolve_model(None, settings)
    tries = (row.get("tries") or 0) + 1
    store.update_upload(row["id"], tries=tries, rescore=False, error=None)
    try:
        full = store.get_upload(row["id"], with_transcript=True) or row
        lines = full.get("transcript") or _transcribe_upload(full, settings)
        rubric = load_for_client(full["client_name"], settings)
        store.update_upload(row["id"], status="scoring")
        # 쉬운 설명: 이미 가명처리한 글이라 다시 가리지 않고 그대로 채점 AI에 보냄. 리포트에도 가린 글만 나옴
        conv = {"id": row["id"], "title": full["title"], "lines": lines, "sendLines": lines}
        learner_seqs = {l["seq"] for l in lines if l["role"] == "learner"}
        if not learner_seqs or len(learner_seqs) == len(lines):
            raise SystemExit("상담원과 고객이 나뉘지 않았어요(한 사람 목소리만 있음). 녹음을 확인해 주세요.")
        print(f"감정 분석: {full['title']}", file=sys.stderr)
        er = emo.analyze_conversation(models, conv)
        ev = evaluate(client, model, conv, UPLOAD_SCENARIO, emotion_block(models, er), True, rubric, None)
        result = web_result(ev, emotion_for_web(models, er), learner_seqs)
        created = datetime.now(emo.KST)
        pii_note = {"on": bool(settings.get("pseudonymize", True)), "count": 0, "items": []}
        html_text = render(models, [{"id": row["id"], "title": full["title"], "lines": lines, "pii": pii_note, "emotion": er, "variants": [("few-shot 있음", ev)]}], created, model)
        report_path = store.save_upload_report(row["id"], html_text)
        store.update_upload(
            row["id"], status="done", result=result, total_score=result["totalScore"], grade=result["grade"], report_path=report_path, error=None
        )
        print(f"  - {full['title']}: {ev['totalScore']}점 {ev['grade']} · 평가표 {rubric_label(rubric)} ({ev['meta']['seconds']}초)", file=sys.stderr)
        return result
    except (Exception, SystemExit) as e:
        last = tries >= UPLOAD_MAX_TRIES
        fresh = store.get_upload(row["id"]) or {}
        fields = {"status": "failed" if last else "queued", "error": str(e)[:500]}
        if last and fresh.get("audio_path"):
            # 쉬운 설명: 끝내 실패하면 녹음 원본을 남기지 않음 (다시 하려면 다시 올림)
            store.delete_objects([fresh["audio_path"]])
            fields["audio_path"] = None
        store.update_upload(row["id"], **fields)
        raise


def watch_lookback_days() -> float:
    """쉬운 설명: 자동 채점이 거슬러 올라가 확인하는 기간(일). 서버 환경변수 PANDORA_WATCH_LOOKBACK_DAYS 로 바꿀 수 있고, 기본 3일."""
    raw = os.environ.get("PANDORA_WATCH_LOOKBACK_DAYS") or emo.load_env().get("PANDORA_WATCH_LOOKBACK_DAYS") or "3"
    try:
        return max(0.01, float(raw))
    except ValueError:
        return 3.0


def watch(interval: int = 10) -> None:
    """새로 끝난 연습·미리보기 상담을 찾아 자동으로 채점·저장.

    쉬운 설명 (2026-12-30): 예전에는 '켠 시점 15분 전' 이후에 끝난 상담만 봐서, 꺼져 있던 동안 끝난 상담을 놓쳤습니다.
    이제는 매번 '최근 N일(기본 3일) 안에 끝났는데 판도라 결과가 아직 없는 상담'을 찾습니다.
    그래서 서버(VM)가 재시작되거나 노트북을 잠깐 꺼도 그 사이 상담까지 채점합니다. N일보다 오래된 상담은 관리 페이지에서 직접 채점합니다.
    """
    settings = load_settings()
    models = emo.Models(settings["emotionModels"])
    client = openai_client()
    days = watch_lookback_days()
    tries: dict[str, int] = {}
    print(
        f"자동 채점 시작: {interval}초마다 최근 {days:g}일 안에 끝났는데 판도라 채점이 안 된 연습 상담을 확인해요. "
        "(감정 모델을 바꾸면 자동 채점을 껐다 켜 주세요)",
        file=sys.stderr,
    )
    while True:
        try:
            since = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
            todo = [
                s for s in list_sessions(limit=100, since=since)
                if not s["pandora"]
                and (s["status"] in ("ended", "evaluating", "evaluated") or (s["status"] == "failed" and (s["turns"] or 0) > 0))
                and tries.get(s["id"], 0) < 2
            ]
            for s in reversed(todo):  # 먼저 끝난 상담부터
                tries[s["id"]] = tries.get(s["id"], 0) + 1
                print(f"[{datetime.now(emo.KST):%H:%M:%S}] 새 상담 발견: {s['title']} ({s['started']})", file=sys.stderr)
                try:
                    score_session(models, client, s["id"])
                except (Exception, SystemExit) as e:  # 한 상담이 실패해도 감시는 계속
                    print(f"  ※ 채점 실패 ({tries[s['id']]}/2회): {e}", file=sys.stderr)
        except Exception as e:
            print(f"※ 상담 목록을 읽지 못함 (잠시 뒤 다시 시도): {e}", file=sys.stderr)
        # 쉬운 설명 (2026-12-31): 관리 페이지에서 올린 통화 녹음도 채점
        try:
            for row in store.uploads_todo(UPLOAD_MAX_TRIES):
                print(f"[{datetime.now(emo.KST):%H:%M:%S}] 올린 녹음 발견: {row['title']}", file=sys.stderr)
                try:
                    score_upload(models, client, row)
                except (Exception, SystemExit) as e:  # 하나가 실패해도 감시는 계속
                    print(f"  ※ 녹음 채점 실패: {e}", file=sys.stderr)
        except Exception as e:
            print(f"※ 올린 녹음 목록을 읽지 못함 (잠시 뒤 다시 시도): {e}", file=sys.stderr)
        time.sleep(interval)


def main() -> None:
    ap = argparse.ArgumentParser(description="판도라 채점 시험 도구")
    ap.add_argument("--recent", type=int, help="DB의 최근 텍스트 연습 대화 N개")
    ap.add_argument("--file", help="대화 JSON 파일: [{seq, role, content}] 또는 {title, lines}")
    ap.add_argument("--fewshot", choices=["both", "on", "off"], default="both", help="few-shot 예시: 있음/없음 비교(both), 있음만(on), 없음만(off)")
    ap.add_argument("--client", help="고객사 이름 (Supabase 에 올린 그 고객사 정식 평가표로 채점). 없으면 설정의 '채점할 고객사'")
    ap.add_argument("--model", help="채점 모델 (없으면 설정 → .env → 기본값)")
    ap.add_argument("--session", help="상담 id 하나를 채점해 웹 리포트(DB)에 저장 (개인 연습·미리보기만, --client 없으면 설정의 채점할 고객사)")
    ap.add_argument("--no-save", action="store_true", help="--session 과 함께: DB 에 저장하지 않고 노트북 리포트만")
    ap.add_argument("--watch", action="store_true", help="새로 끝난 연습 상담·올린 녹음을 자동으로 채점해 DB 에 저장 (Ctrl+C 로 멈춤)")
    ap.add_argument("--upload", help="관리 페이지에서 올린 통화 녹음 하나를 채점 (번호)")
    args = ap.parse_args()
    settings = load_settings()
    if args.watch:
        return watch()
    if args.upload:
        row = store.get_upload(args.upload.strip())
        if not row:
            raise SystemExit("올린 녹음을 찾지 못했습니다.")
        score_upload(emo.Models(settings["emotionModels"]), openai_client(), row)
        return
    if args.session:
        score_session(emo.Models(settings["emotionModels"]), openai_client(), args.session.strip(), args.model, save=not args.no_save, arg_client=args.client)
        return
    if args.client is None:
        args.client = settings["defaultClient"] or None
    if not (args.recent or args.file):
        ap.print_help()
        return

    model = resolve_model(args.model, settings)
    rubric = load_for_client(args.client, settings)
    for w in rubric["warnings"]:
        print(f"※ 평가표 {rubric['name']}: {w}", file=sys.stderr)
    client = openai_client()

    convs = emo.load_file(args.file) if args.file else emo.load_recent(args.recent)
    if not convs:
        raise SystemExit("채점할 대화가 없습니다.")
    variants = {"both": [True, False], "on": [True], "off": [False]}[args.fewshot]

    models = emo.Models(settings["emotionModels"])
    jobs, results = [], []
    for c in convs:
        print(f"감정 분석: {c['title']}", file=sys.stderr)
        er = emo.analyze_conversation(models, c)
        pseudonymize(c, settings)  # 감정 분석(원문) 다음, OpenAI 로 보내기 전
        sc_text = scenario_block(load_scenario(c), c.get("end_reason"))
        emo_text = emotion_block(models, er)
        results.append({"id": c.get("id"), "title": c["title"], "lines": c["lines"], "pii": c["pii"], "emotion": er, "variants": []})
        for fs in variants:
            jobs.append((len(results) - 1, fs, c, sc_text, emo_text))

    print(f"채점 중… ({len(jobs)}건, 모델 {model}, 평가표 {rubric_label(rubric)})", file=sys.stderr)
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [(i, fs, pool.submit(evaluate, client, model, c, s, e, fs, rubric)) for i, fs, c, s, e in jobs]
        for i, fs, f in futures:
            ev = f.result()
            label = "few-shot 있음" if fs else "few-shot 없음"
            results[i]["variants"].append((label, ev))
            print(f"  - {results[i]['title']} · {label}: {ev['totalScore']}점 {ev['grade']} ({ev['meta']['seconds']}초)", file=sys.stderr)

    created = datetime.now(emo.KST)
    out = LOCAL / "reports" / created.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "created": created.isoformat(),
        "model": model,
        "conversations": [
            {"id": r["id"], "title": r["title"], "pii": r["pii"], "evaluations": {label: ev for label, ev in r["variants"]}} for r in results
        ],
    }
    (out / "result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (out / "report.html").write_text(render(models, results, created, model), encoding="utf-8")
    print(f"\n완료: {out / 'report.html'}")


if __name__ == "__main__":
    main()
