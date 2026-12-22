# ===== 쉬운 설명 =====
# 무엇: 판도라 채점 시험 도구. 페르소나온 상담 대화를 받아
#       ① 감정 분석(한국어 감정 모델, emotion/analyze.py 재사용) → ② 프롬프트 조립
#       [평가표(rubrics/<평가표>/평가표.md) + 짝 예시(같은 폴더 예시.md) + 고객사 예시(fewshot/clients/<고객사>.md)
#        + 시나리오 정답 정보 + 감정 분석 요약 + 대화]
#       → ③ OpenAI 한 번 호출 → ④ 평가 리포트(평가표 항목 점수 + 잘한 점·개선점 등 + 감정 그래프·감정 해설)를 만듭니다.
#       few-shot 효과를 보려고 '있음/없음' 두 가지로 채점해 나란히 비교할 수 있습니다.
# 언제: 판도라 평가 품질을 시험할 때, 그리고 연습 상담을 채점해 웹 리포트에 올릴 때 노트북에서 실행합니다.
#   사용법 (저장소 맨 위 폴더에서):
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --recent 3              # few-shot 있음/없음 비교
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --recent 3 --fewshot on # few-shot 있음만
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --recent 3 --client 안산도시공사  # 고객사 예시 + 그 고객사의 평가표
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --recent 3 --rubric 인허브         # 평가표 직접 지정
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --session <상담 id>    # 상담 하나 채점 → 웹 리포트(DB)에 저장
#     scripts/pandora/.venv/bin/python scripts/pandora/evaluate.py --watch               # 새로 끝난 연습 상담을 자동 채점 → DB 저장
# 리뷰 포인트:
#   - DB 에 쓰는 것은 --session / --watch 뿐이고, 개인 연습·관리자 미리보기 상담만 씁니다(실제 교육 차수는 건드리지 않음).
#     evaluations 표의 같은 자리(상담당 1개)에 저장하므로 웹 리포트 화면이 판도라 결과로 바뀝니다. prompt_version 이 'pandora-' 로 시작.
#   - 평가표·few-shot 파일은 pandora-local/ (노트북 전용, GitHub 에 안 올라감)에서 읽습니다.
#   - 점수는 평가표 단계(예: 5/3/1점) 중 하나만 허용합니다. AI가 다른 값을 주면 가까운 단계로 고치고 '고침' 표시를 남깁니다.
#   - (md 평가표) 음성 전용 3항목(20점)은 채점하지 않고, 글로 채점한 80점 만점을 100점으로 환산합니다.
#   - (엑셀 평가표, rubrics/<이름>/평가표.xlsx · xlsx_rubric.py) 시트 4개를 원문 그대로 AI에게 주고, 총점 = 기본 10항목 100점 + 가감점(0~100).
#     통화 만족도는 AI의 C1~C6 판정으로 프로그램이 판정절차대로 계산, 음성과 전달력은 7점 잠정, 불쾌 유발 언행(음성 확인)은 적용 안 함,
#     맞이인사 성명은 글에 이름이 있으면 잠정 인정 (사용자 결정 2026-12-22). 잠정·확인 필요는 리포트 '평가자 확인 필요'에 표시.
#   - 평가표는 고객사마다 고를 수 있습니다(관리 페이지에서 고객사에 평가표 연결 → settings.json 의 clientRubrics).
#     항목 이름·점수 단계는 평가표.md 맨 아래 '채점 항목 표'에서 읽으므로, 새 평가표를 추가해도 코드는 안 고칩니다.
#   - 감정 분석은 점수에 쓰지 않고, 리포트의 '감정 흐름 해설'(어떤 상담사 말에 감정이 바뀌었는지)에만 씁니다.
#   - 순서: DB 에서 대화 읽기 → 감정 분석(원문, 노트북 안) → 가명처리(pii/mask.py, 노트북 안) → OpenAI 채점.
#     OpenAI 로는 가명처리한 대화만 보냅니다(설정 pseudonymize 를 끄면 원문). DB 의 대화 원문은 바꾸지 않습니다.
#     가명처리는 아직 보완 전입니다(경계가 덜 가려지거나 '금식' 같은 말을 이름으로 착각할 수 있음).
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

LOCAL = emo.ROOT / "pandora-local"
# 쉬운 설명: 평가표 폴더. rubrics/<평가표 이름>/평가표.md (+ 짝 예시 예시.md) 또는 평가표.xlsx (엑셀 평가표, 예시 시트 포함).
#   예: rubrics/안산도시공사/평가표.md, rubrics/PINO_전화친절도/평가표.xlsx. 둘 다 있으면 엑셀을 씁니다.
RUBRICS_DIR = LOCAL / "rubrics"
RUBRIC_FILE = "평가표.md"
RUBRIC_XLSX = "평가표.xlsx"
EXAMPLES_FILE = "예시.md"
# 쉬운 설명: 고객사별 채점 예시 폴더. --client 안산도시공사 → fewshot/clients/안산도시공사.md 를 공통 예시 뒤에 붙임
CLIENTS_DIR = LOCAL / "fewshot" / "clients"
# 쉬운 설명: 채점 모델 기본값. 판도라 관리 페이지(admin.py)의 설정 > .env 의 PANDORA_EVAL_MODEL > 이 값 순서로 정합니다.
DEFAULT_MODEL = "gpt-5.4-mini"
# 쉬운 설명: 판도라 설정 파일. 관리 페이지(scripts/pandora/admin.py)가 저장하고 채점 도구가 읽습니다.
#   나중에 웹 관리자(DB)로 옮길 때는 load_settings() 만 DB 에서 읽도록 바꾸면 됩니다. 칸 이름도 DB 표와 같게 씁니다.
SETTINGS_PATH = LOCAL / "settings.json"
DEFAULT_SETTINGS = {
    "evalModel": "",  # 비어 있으면 .env 또는 DEFAULT_MODEL
    "emotionModels": ["m44", "m11"],  # emotion/analyze.py 의 MODELS key
    "defaultClient": "",  # 비어 있으면 공통 예시만
    "defaultRubric": "안산도시공사",  # 고객사가 없거나 고객사에 평가표가 연결되지 않았을 때 쓰는 평가표
    "clientRubrics": {},  # 고객사 → 평가표 이름 (예: {"안산도시공사": "안산도시공사"})
    "pseudonymize": True,  # 채점 AI(OpenAI)로 보내기 전에 대화를 가명처리할지
    # 쉬운 설명: 채점 AI의 생각 깊이(reasoning effort). 비우면 모델 기본값. 높일수록 점수가 덜 흔들리지만 느리고 비쌈.
    #   쓸 수 있는 값: none / low / medium / high (.env 의 PANDORA_EVAL_REASONING 이 있으면 그 값이 먼저)
    "evalReasoning": "",
}


def load_settings() -> dict:
    """판도라 설정 읽기 (파일이 없거나 깨졌으면 기본값)."""
    data = dict(DEFAULT_SETTINGS)
    if SETTINGS_PATH.exists():
        try:
            saved = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            data.update({k: v for k, v in saved.items() if k in DEFAULT_SETTINGS})
        except (ValueError, OSError) as e:
            print(f"※ 설정 파일을 읽지 못해 기본값을 씁니다: {e}", file=sys.stderr)
    valid = {m["key"] for m in emo.MODELS}
    data["emotionModels"] = [k for k in data.get("emotionModels") or [] if k in valid] or list(DEFAULT_SETTINGS["emotionModels"])
    if not isinstance(data.get("clientRubrics"), dict):
        data["clientRubrics"] = {}
    return data


def save_settings(data: dict) -> dict:
    merged = {**DEFAULT_SETTINGS, **{k: v for k, v in data.items() if k in DEFAULT_SETTINGS}}
    SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS_PATH.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    return merged

# ---------- 평가표 ----------
# 쉬운 설명: 평가표.md 맨 아래 '채점 항목 표'(```채점항목 … ```)를 읽어 항목·점수 단계를 정합니다.
#   한 줄 = "글 또는 음성 | 항목 이름 | 점수 단계(큰 순서, / 구분) | 해당없음(선택)"
ITEMS_BLOCK_RE = re.compile(r"```채점항목[ \t]*\n(.*?)```", re.S)


def parse_items_block(text: str) -> tuple[dict, list[str], list[str]]:
    """평가표 글 → ({items, na, voice}, 막아야 할 문제 목록, 경고 목록)."""
    errors, warns = [], []
    m = ITEMS_BLOCK_RE.search(text)
    if not m:
        return {}, ["평가표 맨 아래에 ```채점항목 … ``` 표가 없습니다."], []
    items, na, voice, seen = [], [], [], set()
    for no, line in enumerate(m.group(1).splitlines(), 1):
        if not line.strip():
            continue
        cols = [c.strip() for c in line.split("|")]
        if len(cols) < 3 or cols[0] not in ("글", "음성"):
            errors.append(f"{no}번째 줄: '글 | 항목 이름 | 점수' 또는 '음성 | 항목 이름 | 점수' 모양이어야 합니다 → {line.strip()}")
            continue
        kind, name = cols[0], cols[1]
        if not name:
            errors.append(f"{no}번째 줄: 항목 이름이 비어 있습니다.")
            continue
        if name in seen:
            errors.append(f"'{name}' 항목이 두 번 나옵니다.")
            continue
        seen.add(name)
        try:
            levels = [int(x) for x in cols[2].split("/") if x.strip()]
        except ValueError:
            errors.append(f"'{name}': 점수는 숫자를 /로 나눠 적어야 합니다 (예: 10/7/4/1) → {cols[2]}")
            continue
        if not levels or any(v < 1 for v in levels) or levels != sorted(set(levels), reverse=True):
            errors.append(f"'{name}': 점수는 1 이상, 큰 점수부터 겹치지 않게 적어야 합니다 → {cols[2]}")
            continue
        extra = cols[3] if len(cols) > 3 else ""
        if extra and extra != "해당없음":
            errors.append(f"'{name}': 네 번째 칸에는 '해당없음'만 쓸 수 있습니다 → {extra}")
            continue
        if kind == "글":
            items.append((name, levels))
            if extra:
                na.append(name)
        else:
            voice.append((name, levels[0]))
    if not items and not errors:
        errors.append("'글' 항목이 하나도 없습니다.")
    total = sum(lv[0] for _, lv in items) + sum(mx for _, mx in voice)
    if not errors and total != 100:
        warns.append(f"만점 합계가 {total}점입니다(100점이 아님). 총점은 글 항목 기준으로 100점 환산되니 채점은 됩니다.")
    return {"items": items, "na": na, "voice": voice}, errors, warns


def list_rubrics() -> list[str]:
    if not RUBRICS_DIR.exists():
        return []
    return sorted(
        d.name for d in RUBRICS_DIR.iterdir() if d.is_dir() and ((d / RUBRIC_FILE).exists() or (d / RUBRIC_XLSX).exists())
    )


def rubric_format(name: str) -> str:
    """평가표 종류: 'excel'(평가표.xlsx) 또는 'md'(평가표.md)."""
    return "excel" if (RUBRICS_DIR / name / RUBRIC_XLSX).exists() else "md"


def load_excel(name: str) -> dict:
    """엑셀 평가표 → 채점에 쓰는 모양. AI가 채점하는 항목(items)에서 통화 만족도(프로그램 계산)·잠정 점수 항목은 뺌."""
    x = xr.load_excel_rubric(RUBRICS_DIR / name / RUBRIC_XLSX)
    if x["errors"]:
        raise SystemExit(f"엑셀 평가표 '{name}' 에 문제가 있습니다:\n- " + "\n- ".join(x["errors"]))
    skip = {xr.SATISFACTION_ITEM, *xr.PROVISIONAL_ITEMS}
    return {
        "name": name,
        "format": "excel",
        "text": x["text"],
        "examples": x["examples"],
        "items": [(n, lv) for n, lv in x["allItems"] if n not in skip],
        "allItems": x["allItems"],
        "adjustments": x["adjustments"],
        "na": [],
        "voice": [],
        "warnings": x["warnings"],
    }


def load_rubric(name: str) -> dict:
    """평가표 이름 → {name, format, text, examples, items, na, voice, warnings}. 문제가 있으면 멈춤."""
    if name and (RUBRICS_DIR / name / RUBRIC_XLSX).exists():
        return load_excel(name)
    path = RUBRICS_DIR / name / RUBRIC_FILE
    if not name or not path.exists():
        raise SystemExit(f"평가표 '{name}' 이(가) 없습니다. (찾은 평가표: {', '.join(list_rubrics()) or '없음'})")
    text = read_local(path)
    parsed, errors, warns = parse_items_block(text)
    if errors:
        raise SystemExit(f"평가표 '{name}' 의 채점 항목 표에 문제가 있습니다:\n- " + "\n- ".join(errors))
    ex = RUBRICS_DIR / name / EXAMPLES_FILE
    return {"name": name, "format": "md", "text": text, "examples": read_local(ex) if ex.exists() else None, **parsed, "warnings": warns}


def resolve_rubric_name(client_name: str | None, settings: dict, override: str | None = None) -> str:
    """쓸 평가표 고르기: 직접 지정(--rubric) > 고객사에 연결된 평가표 > 기본 평가표."""
    if override:
        return override
    if client_name and settings["clientRubrics"].get(client_name):
        return settings["clientRubrics"][client_name]
    return settings["defaultRubric"] or DEFAULT_SETTINGS["defaultRubric"]


def client_for_rubric(client_name: str | None, settings: dict, rubric: dict) -> str | None:
    """고객사 예시는 그 고객사에 연결된 평가표 항목에 맞춰 쓴 것이라, 다른 평가표로 채점할 때는 빼고 알림."""
    if client_name and resolve_rubric_name(client_name, settings) != rubric["name"]:
        print(f"※ 고객사 '{client_name}' 의 예시는 다른 평가표용이라 빼고, 평가표 '{rubric['name']}' 예시만으로 채점합니다.", file=sys.stderr)
        return None
    return client_name


def rubric_summary(rubric: dict) -> dict:
    """채점 결과에 함께 남기는 평가표 요약 (리포트 표·웹 결과에 씀). 엑셀 평가표는 items 에 기본 항목 전체를 담음."""
    if rubric.get("format") == "excel":
        return {"name": rubric["name"], "format": "excel", "items": rubric["allItems"], "na": [], "voice": [], "adjustments": rubric["adjustments"]}
    return {"name": rubric["name"], "format": "md", "items": rubric["items"], "na": rubric["na"], "voice": rubric["voice"]}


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


def transcript_block(lines: list[dict]) -> str:
    who = {"learner": "상담사", "customer": "고객"}
    return "# 대화 (대괄호 숫자 = 발화 번호 seq)\n" + "\n".join(
        f"[{l['seq']}] {who.get(l['role'], l['role'])}: {l['content']}" for l in lines
    )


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

SCORING_MD = """
# 채점 규칙
- itemScores: 평가표 맨 아래 '채점 항목 표'의 '글' 항목 «N»개를 모두, 표 순서대로 채점합니다. '음성' 항목은 채점하지 않습니다.
- 각 항목 score 는 채점 항목 표의 점수 단계 중 하나만 씁니다(예: «EX»). 단계 사이 점수는 쓰지 않습니다.
«NA»
- reason: 평가표의 어느 단계 기준에 해당하는지와 그 근거를 한두 문장으로 씁니다. 근거가 된 상담사 발화 번호를 evidenceSeqs 에 넣습니다.
- 채점 예시(few-shot)가 주어지면 그 예시의 점수 감각에 맞춰 채점합니다. 예시 문장과 똑같지 않아도 비슷한 수준이면 같은 단계를 줍니다.
"""

# 쉬운 설명: 엑셀 평가표용 채점 규칙. 평가 기준 자체는 엑셀 원문(아래 '[엑셀 시트]')을 따르고,
#   여기에는 '무엇을 어떤 칸에 쓰는지'와 '전사문만 있을 때의 처리'(사용자 결정 2026-12-22)만 적습니다.
SCORING_EXCEL = """
# 채점 규칙 (엑셀 평가표)
- 평가 기준은 아래 '[엑셀 시트]' 원문(전화친절도_AI산출용 · 신호어 사전 · 정성적 만족도_판정절차)과 '판정 예시' 시트입니다.
  원문의 판정 기준·예외·경계 판단(두 단계가 겹치면 낮은 단계, 같은 원인은 한 번만 차감 등)을 그대로 따릅니다.
  원문이 가리키는 다른 시트(겹치는신호_정리, 만족도_판정예시 등)는 제공되지 않습니다.
- itemScores: 기본 항목 중 «ITEMS» «N»개를 모두, 표 순서대로 채점합니다.
  score 는 그 항목의 점수 단계 중 하나만 씁니다(예: «EX»). applicable 은 항상 true.
  '통화 만족도'와 '음성과 전달력'은 itemScores 에 넣지 않습니다(프로그램이 처리합니다).
- reason: 원문 '점수별 판정 기준'의 어느 단계에 해당하는지(원문 표현을 살려)와 근거를 한두 문장으로. 근거 상담사 발화 번호를 evidenceSeqs 에.
- 이 상담은 녹음 없이 글로 받아쓴 전사문만 있습니다. 전사문 처리:
  · 맞이인사: 첫 상담사 발화에 이름이 글로 있으면 성명을 잠정 인정합니다(발음은 확인할 수 없음). reason 끝에 "(성명 잠정 인정 · 발음 확인 필요)".
    개인정보 보호로 [이름1]·[성명]처럼 가려진 이름도 이름을 말한 것으로 봅니다(신호어 사전: '실명 또는 [성명]').
    잠정 인정한 성명은 요소 1개로 셉니다. 인사말·소속·성명이 첫 발화에 모두 있으면 5점입니다(발음 불안정은 음성 확인 때 평가자가 반영).
  · '음성과 전달력' 잠정 점수와 '성명 발음' 확인 필요는 프로그램이 자동으로 남기므로 reviewNotes 에 따로 쓰지 않습니다.
- 마무리 인사: 고객이 먼저 끊어 상담사가 마무리할 기회가 없었더라도 원문 기준 그대로 채점합니다(인사 없이 끝났으면 1점). '해당 없음'이나 잠정 점수로 두지 않습니다. (사용자 결정 2026-12-22)
  · 어조·발음·한숨처럼 음성으로만 알 수 있는 것은 추정하지 않습니다. 원문이 '음성 근거가 없으면 보류'라고 한 경우는
    글로 확인되는 내용만으로 가능한 높은 단계를 잠정 적용하고, reviewNotes 에 평가자가 확인할 내용을 적습니다.
- adjustments: 가점·감점 «ADJ» 각각 applied(이 통화에 해당하는지), reason, evidenceSeqs 를 씁니다. 해당 없으면 applied=false, reason 은 짧게.
  각 사유는 한 통화에 한 번만. 같은 행동은 가장 직접적인 항목에서만 반영합니다.
  '불쾌 유발 언행'은 원문대로 음성으로 확인해야 하므로 applied=false 로 두고, 의심되는 발화가 있으면 reason 과 reviewNotes 에 적습니다.
- satisfaction: '정성적 만족도_판정절차' 시트대로 C1~C6 를 하나씩 judgment(O·△·X), reason(세부 기준 C1-1 등과 근거), evidenceSeqs 로 판정합니다.
  C2 는 O 또는 X 만 씁니다. 적용할 상황 자체가 없는 세부 기준은 판정에서 빼고, 그 요소 전체에 해당 상황이 없으면 O 입니다.
- expectations: 기대 이상 요소 E1~E5 중 이 통화에 있는 것만 code, reason, evidenceSeqs 로. 없으면 빈 배열.
- 통화 만족도 점수(10/7/4/1)는 직접 매기지 않습니다. 프로그램이 판정절차의 '점수 계산'(미충족 개수·1점 우선·상한)대로 계산합니다.
- habitFeedback: 원문 '습관어 피드백 (무감점)'. 단순 습관어(어, 뭐냐면, 그니깐 등)가 있으면 원문 '작성 예시'처럼 한두 문장, 없으면 빈 문자열.
- reviewNotes: 평가자가 원음이나 음성으로 확인해야 할 부분 [{item, note}]. 없으면 빈 배열.
- 판정 예시 시트의 '권장 표현'과 '개선 원안'의 말투를 improvements.betterExample 에 참고합니다.
"""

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
    """채점 규칙 글에 고른 평가표의 항목 수·예시·해당 없음 규칙을 채워 넣음."""
    first, levels = rubric["items"][0]
    if rubric.get("format") == "excel":
        return INSTRUCTIONS_HEAD + (
            SCORING_EXCEL.replace("«ITEMS»", ", ".join(f"'{n}'" for n, _ in rubric["items"]))
            .replace("«N»", str(len(rubric["items"])))
            .replace("«EX»", f"'{first}' 항목은 {', '.join(map(str, levels))} 중 하나")
            .replace("«ADJ»", ", ".join(f"'{a['name']}'({a['value']:+d})" for a in rubric["adjustments"]))
        ) + "\n# 리포트 규칙\n" + REPORT_RULES
    na = (
        "- applicable: 보통 true 입니다. 채점 항목 표에서 '해당없음'이 붙은 항목("
        + ", ".join(f"'{n}'" for n in rubric["na"])
        + ")만, 평가표에 적힌 '해당 없음' 상황이면 false 로 두고 score 는 0 으로 씁니다."
        if rubric["na"]
        else "- applicable: 항상 true 로 둡니다."
    )
    return INSTRUCTIONS_HEAD + (
        SCORING_MD.replace("«N»", str(len(rubric["items"])))
        .replace("«EX»", f"'{first}' 항목은 {', '.join(map(str, levels))} 중 하나")
        .replace("«NA»", na)
    ) + REPORT_RULES


def output_schema(rubric: dict) -> dict:
    def obj(props: dict) -> dict:
        return {"type": "object", "additionalProperties": False, "required": list(props), "properties": props}

    s, i, b = {"type": "string"}, {"type": "integer"}, {"type": "boolean"}
    seqs = {"type": "array", "items": i}
    item_names = [n for n, _ in rubric["items"]]
    rec_names = [n for n, _ in rubric.get("allItems", rubric["items"])]
    extra = {}
    if rubric.get("format") == "excel":
        # 쉬운 설명: 엑셀 평가표만 쓰는 칸 (가감점 · 통화 만족도 C1~C6 판정 · 기대 이상 요소 · 습관어 · 평가자 확인 필요)
        extra = {
            "adjustments": {
                "type": "array",
                "items": obj({"name": {"type": "string", "enum": [a["name"] for a in rubric["adjustments"]]}, "applied": b, "reason": s, "evidenceSeqs": seqs}),
            },
            "satisfaction": {
                "type": "array",
                "items": obj({"code": {"type": "string", "enum": xr.C_CODES}, "judgment": {"type": "string", "enum": ["O", "△", "X"]}, "reason": s, "evidenceSeqs": seqs}),
            },
            "expectations": {"type": "array", "items": obj({"code": {"type": "string", "enum": xr.E_CODES}, "reason": s, "evidenceSeqs": seqs})},
            "habitFeedback": s,
            "reviewNotes": {"type": "array", "items": obj({"item": s, "note": s})},
        }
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


def postprocess(raw: dict, learner_seqs: set[int], rubric: dict) -> dict:
    """점수 단계 검사·환산, 인용 발화 검사."""
    warnings = []
    by_item = {x["item"]: x for x in raw.get("itemScores", [])}
    items = []
    na_allowed = set(rubric["na"])
    for name, levels in rubric["items"]:
        x = by_item.get(name)
        if not x:
            warnings.append(f"{name}: 채점 누락")
            items.append({"item": name, "score": None, "max": levels[0], "reason": "(채점 누락)", "evidenceSeqs": [], "fixed": False})
            continue
        # 쉬운 설명: AI가 '해당 없음'을 applicable 대신 0점으로만 표시하는 경우가 있어, 해당 없음이 가능한 항목의 0점은 해당 없음으로 봄
        if not x.get("applicable", True) or (name in na_allowed and x.get("score") == 0):
            if name in na_allowed:
                items.append({**x, "score": None, "max": levels[0], "fixed": False, "na": True})
                continue
            warnings.append(f"{name}: '해당 없음'이 붙지 않은 항목이라 채점한 점수를 그대로 씀")
        score, fixed = x["score"], False
        if score not in levels:
            # 가까운 단계로 고침 (같으면 낮은 쪽)
            score = min(levels, key=lambda v: (abs(v - x["score"]), v))
            fixed = True
            warnings.append(f"{name}: {x['score']}점 → 평가표 단계 {score}점으로 고침")
        items.append({**x, "score": score, "max": levels[0], "fixed": fixed, "na": False})
    scored = [x for x in items if not x["na"] and x["score"] is not None]
    got = sum(x["score"] for x in scored)
    text_max = sum(x["max"] for x in scored)  # 보통 80, '해당 없음' 항목이 있으면 그만큼 뺌
    total = round(got / text_max * 100) if text_max else 0
    for kind in ("goodPoints", "improvements"):
        for p in raw.get(kind, []):
            if p["messageSeq"] not in learner_seqs:
                warnings.append(f"{kind} 인용 오류: #{p['messageSeq']}는 상담사 발화가 아님")
    return {**raw, "items": items, "textScore": got, "textMax": text_max, "totalScore": total, "grade": grade_from_score(total), "warnings": warnings}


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
    for name, value in xr.PROVISIONAL_ITEMS.items():
        got[name] = {
            "item": name,
            "score": value,
            "max": levels_of[name][0],
            "reason": f"전사문만 있어 평가표 채점 원칙(음성 판단)대로 {value}점을 잠정 적용했어요. 음성 확인 후 평가자가 확정합니다.",
            "evidenceSeqs": [],
            "fixed": False,
            "provisional": True,
        }
        review.insert(0, {"item": name, "note": f"음성 확인 전 잠정 {value}점이에요. 녹음으로 밝은 톤·속도·발음을 확인해 확정해 주세요."})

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

    # 쉬운 설명: 통화 만족도 — AI의 C1~C6 판정 + 기대 이상 요소로 판정절차 계산
    by_c = {c["code"]: c for c in raw.get("satisfaction", [])}
    for code in xr.C_CODES:
        if code not in by_c:
            warnings.append(f"통화 만족도 {code}: 판정 누락 → O 로 봄")
            by_c[code] = {"code": code, "judgment": "O", "reason": "(판정 누락)", "evidenceSeqs": []}
    scores = {n: x["score"] for n, x in got.items()}
    e_list = {e["code"]: e for e in raw.get("expectations", [])}
    e_notes = []
    if "E3" in e_list and scores.get(xr.EMPATHY_ITEM) != 10:
        e_notes.append(f"E3 제외 ({xr.EMPATHY_ITEM} {scores.get(xr.EMPATHY_ITEM)}점, 10점일 때만 인정)")
        e_list.pop("E3")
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


def client_fewshot_path(client_name: str | None) -> Path | None:
    """고객사 이름 → 고객사별 예시 파일 (없으면 None)."""
    if not client_name:
        return None
    path = CLIENTS_DIR / f"{client_name}.md"
    return path if path.exists() else None


def build_instructions(use_fewshot: bool, client_name: str | None, rubric: dict) -> str:
    """AI에게 주는 고정 부분: 채점 규칙 + 평가표 + (평가표 짝 예시 + 고객사별 예시). 매번 같아서 캐싱 할인을 받기 쉬움."""
    text = instructions_for(rubric) + "\n\n" + rubric["text"]
    if use_fewshot:
        if rubric["examples"]:
            text += "\n\n# 채점 예시 (few-shot) · 평가표 공통\n" + rubric["examples"]
        path = client_fewshot_path(client_name)
        if path:
            text += (
                f"\n\n# 채점 예시 (few-shot) · 고객사별: {client_name}\n"
                "아래는 이 고객사에만 적용되는 기준입니다. 공통 예시와 다르면 고객사 기준을 따릅니다.\n" + read_local(path)
            )
    return text


def evaluate(client, model: str, conv: dict, sc_text: str, emo_text: str, use_fewshot: bool, client_name: str | None, rubric: dict) -> dict:
    instructions = build_instructions(use_fewshot, client_name, rubric)
    # 쉬운 설명: 가명처리한 대화(sendLines)가 있으면 그걸 보냄 (원문은 노트북에만)
    user_input = f"{sc_text}\n\n{emo_text}\n\n{transcript_block(conv.get('sendLines') or conv['lines'])}"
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
    out = postprocess_excel(raw, learner_seqs, rubric) if rubric.get("format") == "excel" else postprocess(raw, learner_seqs, rubric)
    out["rubric"] = rubric_summary(rubric)
    u = res.usage
    out["meta"] = {
        "model": model,
        "rubric": rubric["name"],
        "fewshot": use_fewshot,
        "reasoning": effort or None,
        "client": client_name if (use_fewshot and client_fewshot_path(client_name)) else None,
        "seconds": round(time.time() - started, 1),
        "pseudonymized": bool(conv.get("pii", {}).get("on")),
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
    voice_total = sum(mx for _, mx in rubric["voice"])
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
    for name, mx in rubric["voice"]:
        rows.append(
            f'<tr class="voice"><th class="iname">{esc(name)}<div class="muted">{mx}점</div></th>'
            + "".join('<td class="muted">음성 분석 필요 (다음 단계)</td>' for _ in variants)
            + "</tr>"
        )
    if rubric.get("format") == "excel":
        # 쉬운 설명: 엑셀 평가표 — 가점·감점 줄과 '기본 + 가감점' 총점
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
            f'<div class="why">기본 {ev["baseScore"]} / 100 + 가감점 {ev["adjustTotal"]:+d} (0~100점) · 잠정 점수 포함</div></td>'
            for _, ev in variants
        )
        rows.append(f'<tr class="sum"><th class="iname">총점</th>{total}</tr>')
        return f'<table class="items"><thead><tr><th>평가항목</th>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table>'
    total = "".join(
        f'<td><div class="sc">{ev["totalScore"]}점<span class="max"> · {ev["grade"]}등급 (100점 환산)</span></div>'
        f'<div class="why">원점수 {ev["textScore"]} / {ev["textMax"]} · 음성 전용 항목 {voice_total}점{na_note(ev)} 제외</div></td>'
        for _, ev in variants
    )
    rows.append(f'<tr class="sum"><th class="iname">총점</th>{total}</tr>')
    return f'<table class="items"><thead><tr><th>평가항목</th>{head}</tr></thead><tbody>{"".join(rows)}</tbody></table>'


def na_note(ev: dict) -> str:
    """'해당 없음' 항목 이름 (예: "과 연결 응대(해당 없음)")."""
    na = [x["item"] for x in ev["items"] if x.get("na")]
    return f"과 {'·'.join(na)}(해당 없음)" if na else ""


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
    excel = ""
    if ev.get("format") == "excel":
        st = ev["satisfaction"]
        jr = "".join(
            f'<li><b>{c["code"]} {esc(c["judgment"])}</b>'
            + (f' <span class="muted">(AI {esc(c["aiJudgment"])} → 규칙으로 고침)</span>' if c["aiJudgment"] != c["judgment"] else "")
            + f' {esc(c["reason"])}'
            + (f' <span class="muted">(#{", #".join(map(str, c["evidenceSeqs"]))})</span>' if c["evidenceSeqs"] else "")
            + "</li>"
            for c in st["judgments"]
        )
        er = "".join(f'<li><b>{esc(e["code"])}</b> {esc(e["reason"])}</li>' for e in st["expectations"]) or '<li class="muted">(없음)</li>'
        rv = "".join(f'<li><b>{esc(n["item"])}</b> {esc(n["note"])}</li>' for n in ev["reviewNotes"]) or '<li class="muted">(없음)</li>'
        excel = f"""<div class="cols">
<div><h4>📞 통화 만족도 판정 근거 (C1~C6)</h4><p><b>{st["score"]}점</b> — {esc(st["explain"])}</p><ul>{jr}</ul>
<h4>✨ 기대 이상 요소</h4><ul>{er}</ul></div>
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


def render(models: emo.Models, results: list[dict], created: datetime, model: str, client_name: str | None = None) -> str:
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
    text_max = sum(lv[0] for _, lv in rb["items"])
    na_line = f" {'·'.join(rb['na'])}이(가) '해당 없음'이면 그 배점을 빼고 환산합니다." if rb["na"] else ""
    if rb.get("format") == "excel":
        score_line = (
            f"엑셀 평가표: 기본 {len(rb['items'])}항목(100점) + 가점·감점 {len(rb['adjustments'])}개, 0~100점. "
            "통화 만족도는 C1~C6 판정으로 프로그램이 계산하고, 음성과 전달력은 7점 잠정이에요(음성 확인 후 확정)."
        )
    else:
        score_line = (
            f"평가표 {len(rb['items']) + len(rb['voice'])}항목 중 글로 채점하는 {len(rb['items'])}항목({text_max}점)을 채점해 100점으로 환산합니다. "
            f"음성 전용 {len(rb['voice'])}항목은 '음성 분석 필요'로 둡니다.{na_line}"
        )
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
<p class="note">{created:%Y-%m-%d %H:%M} (한국 시간) · 채점 모델 {esc(model)} · 평가표 <b>{esc(rb["name"])}</b> (pandora-local/rubrics/{esc(rb["name"])}/) · 고객사 예시 {f"fewshot/clients/{esc(client_name)}.md" if client_name else "없음"}<br>
{score_line}<br>
감정 그래프: 44감정·11감정 모델 평균, 회색 점선은 페르소나온 실습 중 감정(참고).</p>
{"".join(sections)}
</body></html>"""


# ---------- 웹 리포트 연결 (DB 저장) ----------
# 쉬운 설명: 웹 리포트 화면이 판도라 결과인지 알아보는 표시. 결과 모양을 바꾸면 숫자를 올립니다.
PROMPT_VERSION = "pandora-4"  # 2: 감정이 바뀐 이유(turningPoints[].reason) · 3: 고객사별 평가표(meta.rubric) · 4: 엑셀 평가표(가감점·통화 만족도)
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
            "version": 2 if ev.get("format") == "excel" else 1,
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
                    "reason": x.get("reason", ""),
                    "evidenceSeqs": x.get("evidenceSeqs", []),
                }
                for x in ev["items"]
            ],
            "voiceItems": [{"item": n, "max": m} for n, m in ev["rubric"]["voice"]],
            "textScore": ev["textScore"],
            "textMax": ev["textMax"],
            "emotionReview": ev["emotionReview"],
            "emotion": emotion,
            "meta": ev["meta"],
            "warnings": ev["warnings"],
            **(excel_web_fields(ev) if ev.get("format") == "excel" else {}),
        },
    }


def excel_web_fields(ev: dict) -> dict:
    """엑셀 평가표 결과만 가진 칸 (웹 리포트의 가감점 · 통화 만족도 판정 근거 · 평가자 확인 필요 · 습관어 피드백)."""
    st = ev["satisfaction"]
    return {
        "format": "excel",
        "baseScore": ev["baseScore"],
        "adjustTotal": ev["adjustTotal"],
        "adjustments": ev["adjustments"],
        "satisfaction": {
            "score": st["score"],
            "explain": st["explain"],
            "judgments": [{k: c[k] for k in ("code", "judgment", "aiJudgment", "reason", "evidenceSeqs")} for c in st["judgments"]],
            "expectations": [{k: e[k] for k in ("code", "reason", "evidenceSeqs")} for e in st["expectations"]],
            "caps": st["caps"],
        },
        "reviewNotes": ev["reviewNotes"],
        "habitFeedback": ev.get("habitFeedback", ""),
    }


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
    models: emo.Models, client, session_id: str, arg_model: str | None = None, save: bool = True, arg_rubric: str | None = None
) -> dict | None:
    """상담 하나: 감정 분석 → 채점(few-shot 있음, 설정의 기본 고객사와 그 평가표) → DB 저장 → 노트북에도 리포트 파일."""
    settings = load_settings()
    model = resolve_model(arg_model, settings)
    client_name = settings["defaultClient"] or None
    rubric = load_rubric(resolve_rubric_name(client_name, settings, arg_rubric))
    client_name = client_for_rubric(client_name, settings, rubric)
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
    ev = evaluate(client, model, conv, scenario_block(load_scenario(conv), conv.get("end_reason")), emotion_block(models, er), True, client_name, rubric)
    result = web_result(ev, emotion_for_web(models, er), learner_seqs)
    if save:
        save_to_db(session_id, result, model)
    created = datetime.now(emo.KST)
    out = LOCAL / "reports" / created.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    payload = {"created": created.isoformat(), "model": model, "conversations": [{"id": conv["id"], "title": conv["title"], "pii": conv["pii"], "evaluations": {"few-shot 있음": ev}}]}
    (out / "result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    row = {"id": conv["id"], "title": conv["title"], "lines": conv["lines"], "pii": conv["pii"], "emotion": er, "variants": [("few-shot 있음", ev)]}
    (out / "report.html").write_text(render(models, [row], created, model, client_name if client_fewshot_path(client_name) else None), encoding="utf-8")
    print(
        f"  - {conv['title']}: {ev['totalScore']}점 {ev['grade']} · 평가표 {rubric['name']} ({ev['meta']['seconds']}초)"
        + (" → 웹 리포트에 저장" if save else " (저장 안 함)"),
        file=sys.stderr,
    )
    print(f"완료: {out / 'report.html'}", flush=True)
    return result


def watch(interval: int = 10) -> None:
    """새로 끝난 연습·미리보기 상담을 찾아 자동으로 채점·저장. 시작 15분 전 이후에 끝난 상담만 봅니다."""
    settings = load_settings()
    models = emo.Models(settings["emotionModels"])
    client = openai_client()
    since = (datetime.now(timezone.utc) - timedelta(minutes=15)).isoformat()
    tries: dict[str, int] = {}
    print(f"자동 채점 시작: {interval}초마다 새로 끝난 연습 상담을 확인해요. (감정 모델을 바꾸면 자동 채점을 껐다 켜 주세요)", file=sys.stderr)
    while True:
        try:
            todo = [
                s for s in list_sessions(limit=20, since=since)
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
        time.sleep(interval)


def main() -> None:
    ap = argparse.ArgumentParser(description="판도라 채점 시험 도구")
    ap.add_argument("--recent", type=int, help="DB의 최근 텍스트 연습 대화 N개")
    ap.add_argument("--file", help="대화 JSON 파일: [{seq, role, content}] 또는 {title, lines}")
    ap.add_argument("--fewshot", choices=["both", "on", "off"], default="both", help="few-shot 예시: 있음/없음 비교(both), 있음만(on), 없음만(off)")
    ap.add_argument("--client", help="고객사 이름 (fewshot/clients/<이름>.md 를 평가표 예시와 함께 넣고, 고객사에 연결된 평가표를 씀). 없으면 설정의 기본 고객사")
    ap.add_argument("--model", help="채점 모델 (없으면 설정 → .env → 기본값)")
    ap.add_argument("--rubric", help="평가표 이름 (rubrics/<이름>/평가표.md). 없으면 고객사에 연결된 평가표 → 기본 평가표")
    ap.add_argument("--session", help="상담 id 하나를 채점해 웹 리포트(DB)에 저장 (개인 연습·미리보기만, 설정의 기본 고객사 사용)")
    ap.add_argument("--no-save", action="store_true", help="--session 과 함께: DB 에 저장하지 않고 노트북 리포트만")
    ap.add_argument("--watch", action="store_true", help="새로 끝난 연습 상담을 자동으로 채점해 DB 에 저장 (Ctrl+C 로 멈춤)")
    args = ap.parse_args()
    settings = load_settings()
    if args.watch:
        return watch()
    if args.session:
        score_session(emo.Models(settings["emotionModels"]), openai_client(), args.session.strip(), args.model, save=not args.no_save, arg_rubric=args.rubric)
        return
    if args.client is None:
        args.client = settings["defaultClient"] or None
    if not (args.recent or args.file):
        ap.print_help()
        return

    model = resolve_model(args.model, settings)
    rubric = load_rubric(resolve_rubric_name(args.client, settings, args.rubric))
    args.client = client_for_rubric(args.client, settings, rubric)
    for w in rubric["warnings"]:
        print(f"※ 평가표 {rubric['name']}: {w}", file=sys.stderr)
    client = openai_client()

    convs = emo.load_file(args.file) if args.file else emo.load_recent(args.recent)
    if not convs:
        raise SystemExit("채점할 대화가 없습니다.")
    variants = {"both": [True, False], "on": [True], "off": [False]}[args.fewshot]
    if args.client and not client_fewshot_path(args.client):
        print(f"※ {CLIENTS_DIR / (args.client + '.md')} 파일이 없어 평가표 예시만으로 채점합니다.", file=sys.stderr)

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

    print(f"채점 중… ({len(jobs)}건, 모델 {model}, 평가표 {rubric['name']})", file=sys.stderr)
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [(i, fs, pool.submit(evaluate, client, model, c, s, e, fs, args.client, rubric)) for i, fs, c, s, e in jobs]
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
    (out / "report.html").write_text(render(models, results, created, model, args.client if client_fewshot_path(args.client) else None), encoding="utf-8")
    print(f"\n완료: {out / 'report.html'}")


if __name__ == "__main__":
    main()
