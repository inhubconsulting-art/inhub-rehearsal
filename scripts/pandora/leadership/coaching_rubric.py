# ===== 쉬운 설명 =====
# 무엇: 리더십(원온원 코칭) 평가표 엑셀을 읽고 검사합니다. CS 평가표 읽기(xlsx_rubric.py)와 따로 있는 리더십 전용 파일입니다.
#   ① '원온원 평가표' 시트에서 6개 영역과 배점(15·20·20·15·15·15)을 뽑고
#   ② '상세 루브릭' 시트에서 20개 항목과 항목마다 행동 A~D(이름·설명), 핵심 질문, 적용 범위와 예외를 뽑습니다.
#      '해당없음 가능'이 적힌 항목만 해당없음을 허용합니다(대표님 엑셀: 감정과 부담 인정 · 행동 피드백과 의도 확인 · 조언과 제안 방식).
#   ③ 채점 AI에게 보낼 글 = 상세 루브릭·점수 지표·신호어 사전·맥락 비교·운영 기준 시트 원문(요약·수정 없음),
#      채점 예시(few-shot) = 항목별 판정 예시 시트.
# 언제: 판도라가 리더십 상담을 채점할 때(evaluate_coaching.py), 관리 페이지에서 리더십 엑셀을 올리거나 검사할 때(admin.py).
# 리뷰 포인트:
#   - 엑셀 칸을 읽는 기본 함수(read_workbook·sheet_text)는 CS 쪽 xlsx_rubric.py 것을 고치지 않고 가져다 씁니다.
#   - 시트 이름은 띄어쓰기를 무시하고 찾습니다. 꼭 있어야 하는 시트 = 원온원 평가표, 상세 루브릭, 점수 지표.
#   - 검사: 영역 배점 합 100, 항목마다 행동 4개, 항목의 영역이 배점표에 있는지, 영역마다 항목이 1개 이상인지.
#   - 엑셀 파일 자체는 저장소에 올리지 않습니다(pandora-local/clients/<고객사>/평가표.xlsx, 노트북 전용).
# =====================
from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import xlsx_rubric as xr  # noqa: E402  (엑셀 칸 읽기 함수만 다시 씀, 수정 없음)

# 쉬운 설명: 쓰는 시트 (key = 프로그램 안 이름, 값 = 엑셀 시트 이름)
SHEETS = {
    "sheet": "원온원 평가표",
    "rubric": "상세 루브릭",
    "indicators": "점수 지표",
    "signals": "신호어 사전",
    "context": "맥락 비교",
    "ops": "운영 기준",
    "examples": "항목별 판정 예시",
}
REQUIRED = ("sheet", "rubric", "indicators")
# 채점 AI에게 원문 그대로 보낼 시트 순서 (예시 시트는 따로)
TEXT_SHEETS = ("rubric", "indicators", "signals", "context", "ops")
BEHAVIOR_CODES = ("A", "B", "C", "D")


def _key(name: str) -> str:
    return re.sub(r"\s+", "", name)


def is_coaching_workbook(path: Path) -> bool:
    """이 엑셀이 리더십(원온원 코칭) 평가표인지: '원온원 평가표' 시트가 있으면 리더십."""
    try:
        book = xr.read_workbook(path)
    except ValueError:
        return False
    return _key(SHEETS["sheet"]) in {_key(n) for n in book}


def _num(s: str) -> float | None:
    try:
        return float(str(s).strip())
    except ValueError:
        return None


def _areas(rows: list[list[str]]) -> list[dict]:
    """'원온원 평가표' 시트의 '영역별 결과' 표 → [{name, weight}]. '사람 검토' 줄 전까지."""
    out, on = [], False
    for r in rows:
        a = (r[0] if r else "").strip()
        if a == "영역별 결과":
            on = True
            continue
        if not on:
            continue
        if a.startswith("사람 검토") or a.startswith("최종 점수"):
            break
        w = _num(r[4]) if len(r) > 4 else None
        if a and w is not None:
            out.append({"name": a, "weight": w})
    return out


def _behavior(cell: str, code: str) -> dict:
    """'목적 설명\\n면담에서 …' → {code, name, desc}"""
    parts = [p.strip() for p in cell.replace("\r", "").split("\n", 1)]
    return {"code": code, "name": parts[0], "desc": parts[1] if len(parts) > 1 else ""}


def _items(rows: list[list[str]]) -> list[dict]:
    """'상세 루브릭' 시트 → 항목 목록. 머리 줄('영역 | 평가항목 | …') 다음부터."""
    out, on = [], False
    for r in rows:
        r = r + [""] * (8 - len(r))
        if r[0] == "영역" and r[1] == "평가항목":
            on = True
            continue
        if not on or not r[0] or not r[1]:
            continue
        out.append(
            {
                "area": r[0],
                "name": r[1],
                "question": r[2],
                "behaviors": [_behavior(r[3 + i], c) for i, c in enumerate(BEHAVIOR_CODES) if r[3 + i]],
                "exception": r[7],
                "naAllowed": "해당없음가능" in r[7].replace(" ", ""),
            }
        )
    return out


def load_coaching_rubric(path: Path) -> dict:
    """리더십 엑셀 → {format, areas, items, allItems, text, examples, sheets, errors, warnings, adjustments}."""
    errors: list[str] = []
    warnings: list[str] = []
    try:
        book = xr.read_workbook(path)
    except ValueError as e:
        return {"format": "coaching", "errors": [str(e)], "warnings": [], "areas": [], "items": [], "allItems": [], "adjustments": [], "sheets": []}
    by_key = {_key(n): (n, rows) for n, rows in book.items()}
    found: dict[str, tuple[str, list[list[str]]]] = {}
    for role, name in SHEETS.items():
        if _key(name) in by_key:
            found[role] = by_key[_key(name)]
        elif role in REQUIRED:
            errors.append(f"'{name}' 시트가 없습니다(꼭 있어야 하는 시트).")
        else:
            warnings.append(f"'{name}' 시트가 없어 빼고 채점합니다.")
    if errors:
        return {"format": "coaching", "errors": errors, "warnings": warnings, "areas": [], "items": [], "allItems": [], "adjustments": [], "sheets": []}

    areas = _areas(found["sheet"][1])
    items = _items(found["rubric"][1])
    if not areas:
        errors.append("'원온원 평가표' 시트에서 '영역별 결과'(영역·배점) 표를 찾지 못했습니다.")
    total = sum(a["weight"] for a in areas)
    if areas and abs(total - 100) > 0.01:
        errors.append(f"영역 배점 합이 100이 아닙니다({total:g}).")
    if not items:
        errors.append("'상세 루브릭' 시트에서 평가항목을 찾지 못했습니다.")
    names = [it["name"] for it in items]
    for n in {n for n in names if names.count(n) > 1}:
        errors.append(f"평가항목 이름이 겹칩니다: {n}")
    area_names = {a["name"] for a in areas}
    for it in items:
        if len(it["behaviors"]) != 4:
            errors.append(f"'{it['name']}' 항목의 행동이 4개(A~D)가 아닙니다({len(it['behaviors'])}개).")
        if it["area"] not in area_names:
            errors.append(f"'{it['name']}' 항목의 영역 '{it['area']}' 이(가) 배점표에 없습니다.")
    for a in areas:
        a["items"] = [it["name"] for it in items if it["area"] == a["name"]]
        if not a["items"]:
            errors.append(f"'{a['name']}' 영역에 평가항목이 없습니다.")

    text = "\n\n".join(xr.sheet_text(found[k][0], found[k][1]) for k in TEXT_SHEETS if k in found)
    examples = xr.sheet_text(found["examples"][0], found["examples"][1]) if "examples" in found else ""
    return {
        "format": "coaching",
        "areas": areas,
        "items": items,
        # 관리 페이지 표시용 (CS 와 같은 모양: 항목 이름 + 점수 단계)
        "allItems": [(it["name"], [4, 3, 2, 1, 0]) for it in items],
        "adjustments": [],
        "text": text,
        "examples": examples,
        "sheets": [found[k][0] for k in SHEETS if k in found],
        "errors": errors,
        "warnings": warnings,
    }


if __name__ == "__main__":
    # 혼자 시험: scripts/pandora/.venv/bin/python scripts/pandora/leadership/coaching_rubric.py <엑셀 경로>
    r = load_coaching_rubric(Path(sys.argv[1]))
    print("문제:", r["errors"] or "없음")
    print("주의:", r["warnings"] or "없음")
    for a in r["areas"]:
        print(f"- {a['name']} ({a['weight']:g}점): {', '.join(a['items'])}")
    print("해당없음 허용:", [it["name"] for it in r["items"] if it["naAllowed"]])
    print(f"AI에게 보내는 글 {len(r.get('text', ''))}자 · 예시 {len(r.get('examples', ''))}자")
