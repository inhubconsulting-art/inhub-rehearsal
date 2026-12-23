# ===== 쉬운 설명 =====
# 무엇: 고객사 평가표 엑셀(.xlsx)을 읽는 도구. 고객사마다 'PINO 전화친절도' 형식의 엑셀 1개(평가 기준 + 판정 예시)를 올리면
#       ① 쓰는 시트를 표 모양 그대로 글로 바꾸고(채점 AI에게 원문 그대로 전달, '판정 예시' 시트는 채점 예시(few-shot)로)
#       ② 첫 시트(전화친절도_AI산출용)에서 항목 이름·배점·점수 단계·가점·감점·잠정 점수만 뽑아 점수 계산에 씁니다.
# 언제: 고객사 폴더(pandora-local/clients/<고객사>/평가표.xlsx)를 evaluate.py 가 채점할 때,
#       관리 페이지(admin.py)에서 엑셀을 올릴 때 검사에 씁니다.
# 리뷰 포인트:
#   - 엑셀 내용은 요약·수정하지 않습니다. 시트를 표 그대로 옮기기만 합니다(셀 안 줄바꿈은 ' / ' 로 표시).
#   - 시트(이름으로 찾음, 띄어쓰기 무시): 꼭 있어야 하는 것 = 전화친절도_AI산출용, 판정 예시.
#     있으면 함께 쓰는 것 = 신호어 사전, 정성적 만족도_판정절차. 나머지 시트는 안 씁니다.
#   - 항목 이름·개수·배점은 고객사마다 자유입니다. 검사는 '기본 항목 합계 100점', '판정 기준 각 줄 맨 앞 N점(큰 순서)'.
#   - 잠정 점수: 첫 시트 어디든 "<항목 이름>은 7점을 잠정"처럼 적혀 있으면, 녹음이 없는 지금은 그 점수로 두고 평가자 확인을 남깁니다.
#   - 통화 만족도(C1~C6 판정 → 프로그램 계산)는 '통화 만족도' 항목과 판정절차 시트가 있을 때만 씁니다(PINO 방식).
#     그 계산 규칙이 가리키는 다른 항목(아래 상수)이 엑셀에 없으면 그 규칙만 빼고 계산하고, 검사에서 알려 줍니다.
#   - 엑셀 도구(openpyxl)를 설치하지 않고 파이썬 기본 기능으로 읽습니다.
# =====================
from __future__ import annotations

import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

_NS = {
    "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}

# 쉬운 설명: 쓰는 시트와 그 역할. key 는 프로그램 안에서 부르는 이름, 값은 엑셀 시트 이름(띄어쓰기는 무시하고 찾음)
SHEETS = {
    "score": "전화친절도_AI산출용",  # 항목·배점·점수별 판정 기준·가감점·채점 원칙
    "signals": "신호어 사전",  # 항목별 신호어·판정 조건·예외
    "satisfaction": "정성적 만족도_판정절차",  # 통화 만족도(C1~C6) 판정 절차
    "examples": "판정 예시",  # 표현별·상황별 판정 예시 (few-shot 역할)
}
REQUIRED_SHEETS = ("score", "examples")

# ---------- 통화 만족도 계산 규칙 (PINO 판정절차 시트의 규칙이 가리키는 항목) ----------
# 쉬운 설명: 아래 이름들은 '통화 만족도' 항목이 있는 엑셀에서만 씁니다. 없는 항목을 가리키는 규칙은 건너뜁니다.
SATISFACTION_ITEM = "통화 만족도"  # AI는 C1~C6만 판정하고, 점수는 프로그램이 판정절차대로 계산
SATISFACTION_LEVELS = [10, 7, 4, 1]
GREETING_ITEM = "맞이인사"  # 성명 발음은 전사문으로 확인 불가 → 글에 이름이 있으면 잠정 인정
POLITENESS_ITEM = "언어 표현 정중성"  # 1점이면 C3 X
ACCURACY_ITEM = "업무 숙지와 정확성"  # 5점 이하면 통화 만족도 최대 4점, C5 X
SOLVING_ITEM = "설명력과 문제해결 적극성"  # 5점 이하면 통화 만족도 최대 7점
EMPATHY_ITEM = "공감과 쿠션 표현"  # 10점일 때만 E3 인정
RUSHED_END = "서둘러 종료"  # 적용되면 C3 X
OFFENSIVE = "불쾌 유발 언행"  # 적용되면 통화 만족도 최대 1점
NEEDS_BONUS = "니즈 파악"  # 이 가점이 적용되면 E4
C_CODES = ["C1", "C2", "C3", "C4", "C5", "C6"]
E_CODES = ["E1", "E2", "E3", "E4", "E5"]


# ---------- 엑셀 읽기 ----------
def _col_idx(ref: str) -> int:
    n = 0
    for ch in re.match(r"[A-Z]+", ref).group(0):
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def read_workbook(path: Path) -> dict[str, list[list[str]]]:
    """엑셀 → {시트 이름: [행[칸 글]]}. 셀 안 줄바꿈은 그대로 둡니다."""
    try:
        z = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as e:
        raise ValueError(f"엑셀 파일을 열 수 없습니다(.xlsx 인지 확인): {e}") from e
    shared: list[str] = []
    if "xl/sharedStrings.xml" in z.namelist():
        for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", _NS):
            shared.append("".join(t.text or "" for t in si.iter(f"{{{_NS['m']}}}t")))
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    rels = {r.get("Id"): r.get("Target") for r in ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    out: dict[str, list[list[str]]] = {}
    for sh in wb.find("m:sheets", _NS):
        target = rels[sh.get(f"{{{_NS['r']}}}id")].lstrip("/")
        if not target.startswith("xl/"):
            target = "xl/" + target
        rows = []
        for row in ET.fromstring(z.read(target)).iter(f"{{{_NS['m']}}}row"):
            cells: dict[int, str] = {}
            for c in row.findall("m:c", _NS):
                t, v = c.get("t"), c.find("m:v", _NS)
                if t == "s" and v is not None:
                    val = shared[int(v.text)]
                elif t == "inlineStr":
                    val = "".join(x.text or "" for x in c.iter(f"{{{_NS['m']}}}t"))
                else:
                    val = v.text if v is not None else ""
                cells[_col_idx(c.get("r"))] = (val or "").strip()
            if any(cells.values()):
                rows.append([cells.get(k, "") for k in range(max(cells) + 1)])
        out[sh.get("name")] = rows
    return out


def _key(name: str) -> str:
    return re.sub(r"\s+", "", name)


def pick_sheets(book: dict[str, list[list[str]]]) -> tuple[dict[str, list[list[str]]], list[str]]:
    """쓰는 시트 4개를 이름(띄어쓰기 무시)으로 찾음 → ({역할: 행}, 없는 시트 목록)."""
    by_key = {_key(n): rows for n, rows in book.items()}
    found, missing = {}, []
    for role, name in SHEETS.items():
        if _key(name) in by_key:
            found[role] = by_key[_key(name)]
        else:
            missing.append(name)
    return found, missing


# ---------- 시트 → 글 (원문 그대로) ----------
def _cell(s: str) -> str:
    return s.replace("|", "/").replace("\r", "").replace("\n", " / ")


def sheet_text(title: str, rows: list[list[str]]) -> str:
    """시트를 표 모양 글로. 칸이 하나뿐인 줄(제목·구역 안내)은 그냥 글로, 나머지는 | 로 나눈 표 줄로."""
    lines = [f"## [엑셀 시트] {title}"]
    for r in rows:
        vals = [_cell(c) for c in r]
        while vals and not vals[-1]:
            vals.pop()
        filled = [v for v in vals if v]
        if len(filled) == 1:
            lines.append(f"\n{filled[0]}")
        else:
            lines.append("| " + " | ".join(vals) + " |")
    return "\n".join(lines)


# ---------- 첫 시트에서 항목·배점·점수 단계·가감점 뽑기 ----------
_LEVEL_RE = re.compile(r"^\s*(\d+)\s*점\s")


def parse_score_sheet(rows: list[list[str]]) -> tuple[list[dict], list[dict], list[str]]:
    """전화친절도_AI산출용 시트 → (항목 [{name, max, levels, criteria}], 가감점 [{name, value, criteria, voiceOnly}], 문제 목록).
    '구분' 칸이 기본/가점/감점인 줄만 읽습니다."""
    items, adjusts, errors = [], [], []
    for r in rows:
        r = r + [""] * (4 - len(r))
        kind, name, pts, crit = r[0].strip(), r[1].strip(), r[2].strip(), r[3]
        if kind not in ("기본", "가점", "감점"):
            continue
        try:
            value = int(pts)
        except ValueError:
            errors.append(f"'{name}': 배점 칸이 숫자가 아닙니다 → {pts!r}")
            continue
        if kind == "기본":
            levels = []
            for line in crit.splitlines():
                m = _LEVEL_RE.match(line)
                if m and int(m.group(1)) not in levels:
                    levels.append(int(m.group(1)))
            if not levels or levels[0] != value or levels != sorted(levels, reverse=True):
                errors.append(f"'{name}': 점수별 판정 기준에서 점수 단계를 읽지 못했습니다(배점 {value}점부터 큰 순서로 'N점'이 줄 맨 앞에 있어야 함) → 읽은 값 {levels}")
                continue
            items.append({"name": name, "max": value, "levels": levels, "criteria": crit})
        else:
            if (kind == "가점") != (value > 0):
                errors.append(f"'{name}': {kind}인데 배점이 {value}점입니다.")
                continue
            # 쉬운 설명: 기준에 '음성으로 확인'이 있으면 전사문만으로는 적용하지 않음 (예: 불쾌 유발 언행)
            adjusts.append({"name": name, "value": value, "criteria": crit, "voiceOnly": "음성으로 확인" in crit})
    return items, adjusts, errors


def find_provisional(rows: list[list[str]], names: list[str]) -> dict[str, int]:
    """첫 시트 어디든 "<항목 이름>은 N점을 잠정 …" 문장이 있으면 {항목: N}.
    예) PINO '음성 판단' 줄: "음성과 전달력은 7점을 잠정 적용한 뒤 평가자가 확정합니다." → {"음성과 전달력": 7}"""
    text = "\n".join(" ".join(r) for r in rows)
    out: dict[str, int] = {}
    for n in names:
        m = re.search(re.escape(n) + r"\s*(?:은\(는\)|은|는)?\s*(\d+)\s*점(?:을|를)?\s*잠정", text)
        if m:
            out[n] = int(m.group(1))
    return out


def load_excel_rubric(path: Path) -> dict:
    """엑셀 평가표 → {text, examples, allItems, adjustments, provisional, satisfaction, sheets, errors, warnings}.
    문제가 있으면 errors 에 담음(멈추지 않음). warnings 는 채점은 되지만 알아 둘 내용."""
    try:
        book = read_workbook(path)
    except (ValueError, KeyError, ET.ParseError) as e:
        return {"errors": [str(e)], "warnings": []}
    sheets, missing = pick_sheets(book)
    errors = [f"'{SHEETS[k]}' 시트가 없습니다(꼭 있어야 하는 시트)." for k in REQUIRED_SHEETS if k not in sheets]
    warnings: list[str] = []
    if "score" not in sheets:
        return {"errors": errors, "warnings": warnings}
    items, adjusts, errs = parse_score_sheet(sheets["score"])
    errors += errs
    names = [x["name"] for x in items]
    if not items and not errs:
        errors.append("'구분' 칸이 '기본'인 평가 항목이 하나도 없습니다.")
    if len(set(names)) != len(names):
        errors.append("같은 이름의 항목이 두 번 나옵니다.")
    total = sum(x["max"] for x in items)
    if items and total != 100:
        errors.append(f"기본 항목 배점 합계가 {total}점입니다(100점이어야 함).")
    adj_names = [a["name"] for a in adjusts]
    if len(set(adj_names)) != len(adj_names):
        errors.append("같은 이름의 가점·감점이 두 번 나옵니다.")

    # 쉬운 설명: 잠정 점수 ("<항목>은 N점을 잠정") — 그 항목의 점수 단계에 있어야 함
    provisional = find_provisional(sheets["score"], names)
    for n, v in provisional.items():
        it = next(x for x in items if x["name"] == n)
        if v not in it["levels"]:
            errors.append(f"'{n}' 잠정 점수 {v}점이 점수 단계 {it['levels']}에 없습니다.")

    # 쉬운 설명: 통화 만족도 계산 — '통화 만족도' 항목이 있을 때만. 판정절차 시트·점수 단계·C1~C6 가 맞아야 함
    satisfaction = SATISFACTION_ITEM in names
    if satisfaction:
        sat = next(x for x in items if x["name"] == SATISFACTION_ITEM)
        if sat["levels"] != SATISFACTION_LEVELS:
            errors.append(f"'{SATISFACTION_ITEM}' 점수 단계가 10/7/4/1 이 아닙니다(판정절차 계산과 맞지 않음) → {sat['levels']}")
        if "satisfaction" not in sheets:
            errors.append(f"'{SATISFACTION_ITEM}' 항목은 '{SHEETS['satisfaction']}' 시트가 있어야 계산할 수 있습니다.")
        else:
            sat_text = "\n".join(" ".join(r) for r in sheets["satisfaction"])
            for code in C_CODES:
                if not re.search(rf"\b{code}\b", sat_text):
                    errors.append(f"{SHEETS['satisfaction']} 시트에 {code} 가 없습니다.")
        if SATISFACTION_ITEM in provisional:
            errors.append(f"'{SATISFACTION_ITEM}'은 프로그램이 계산하는 항목이라 잠정 점수를 둘 수 없습니다.")
        # 쉬운 설명: 계산 규칙이 가리키는 항목이 없으면 그 규칙만 빼고 계산 (막지는 않음)
        rules = {
            POLITENESS_ITEM: "1점이면 C3 X", ACCURACY_ITEM: "5점 이하면 C5 X·최대 4점", SOLVING_ITEM: "5점 이하면 최대 7점",
            EMPATHY_ITEM: "10점일 때만 E3",
        }
        for n, rule in rules.items():
            if n not in names:
                warnings.append(f"통화 만족도 규칙 '{n} {rule}'은(는) 엑셀에 '{n}' 항목이 없어 적용하지 않아요.")
        adj_rules = {RUSHED_END: "적용되면 C3 X", OFFENSIVE: "적용되면 최대 1점", NEEDS_BONUS: "적용되면 E4"}
        for n, rule in adj_rules.items():
            if n not in adj_names:
                warnings.append(f"통화 만족도 규칙 '{n} {rule}'은(는) 엑셀에 '{n}' 가점·감점이 없어 적용하지 않아요.")
    elif "satisfaction" in sheets:
        warnings.append(f"'{SHEETS['satisfaction']}' 시트가 있지만 '{SATISFACTION_ITEM}' 항목이 없어 계산 없이 글로만 AI에게 보내요.")

    text = "\n\n".join(sheet_text(SHEETS[k], sheets[k]) for k in ("score", "signals", "satisfaction") if k in sheets)
    examples = sheet_text(SHEETS["examples"], sheets["examples"]) if "examples" in sheets else None
    return {
        "text": text,
        "examples": examples,
        "allItems": [(x["name"], x["levels"]) for x in items],
        "adjustments": [{k: a[k] for k in ("name", "value", "voiceOnly")} for a in adjusts],
        "provisional": provisional,
        "satisfaction": satisfaction,
        "sheets": [SHEETS[k] for k in SHEETS if k in sheets],
        "errors": errors,
        "warnings": warnings,
    }


# ---------- 통화 만족도 계산 (정성적 만족도_판정절차 · 점수 계산) ----------
def satisfaction_score(judg: dict[str, str], e_codes: set[str], scores: dict[str, int | None], applied: set[str]) -> dict:
    """C1~C6 판정(O/△/X)·기대 이상 요소·다른 항목 점수·적용된 가감점 → {score, base, unmet, caps, forced, explain}.
    판정절차 시트 순서: 미충족 개수 → 1점 우선 → 10/7/4점 → 최종 상한(가장 낮은 값)."""
    j = dict(judg)
    forced = []
    # 쉬운 설명: 'C3 X(언어 표현 정중성이 1점 또는 서둘러 종료 포함)' · 'C5 X: 업무 숙지와 정확성이 5점 이하'
    if (scores.get(POLITENESS_ITEM) == 1 or RUSHED_END in applied) and j.get("C3") != "X":
        why = f"{POLITENESS_ITEM} 1점" if scores.get(POLITENESS_ITEM) == 1 else RUSHED_END
        forced.append(f"C3 {j.get('C3', '?')}→X ({why})")
        j["C3"] = "X"
    acc = scores.get(ACCURACY_ITEM)
    if acc is not None and acc <= 5 and j.get("C5") != "X":
        forced.append(f"C5 {j.get('C5', '?')}→X ({ACCURACY_ITEM} {acc}점)")
        j["C5"] = "X"
    # 쉬운 설명: C2 는 △ 를 쓰지 않음(시트: '사용하지 않음') → △ 로 오면 X 로 봄
    if j.get("C2") == "△":
        forced.append("C2 △→X (C2 는 부분 충족을 쓰지 않음)")
        j["C2"] = "X"
    unmet = [c for c in C_CODES if (c in ("C1", "C3") and j.get(c) == "△") or (c not in ("C1", "C3") and j.get(c) in ("△", "X"))]
    if j.get("C1") == "X" or j.get("C3") == "X":
        base, rule = 1, "1점 우선 적용 (" + " · ".join(f"{c} X" for c in ("C1", "C3") if j.get(c) == "X") + ")"
    elif not unmet and e_codes:
        base, rule = 10, f"미충족 0개 + 기대 이상 요소 {len(e_codes)}개"
    elif not unmet or len(unmet) == 1:
        base, rule = 7, "미충족 0개, 기대 이상 요소 없음" if not unmet else "미충족 1개"
    else:
        base, rule = 4, f"미충족 {len(unmet)}개"
    caps = []
    if OFFENSIVE in applied:
        caps.append((1, OFFENSIVE))
    if j.get("C6") == "X":
        caps.append((4, "C6 X"))
    if acc is not None and acc <= 5:
        caps.append((4, f"{ACCURACY_ITEM} {acc}점"))
    sol = scores.get(SOLVING_ITEM)
    if sol is not None and sol <= 5:
        caps.append((7, f"{SOLVING_ITEM} {sol}점"))
    score = min([base] + [c for c, _ in caps])
    explain = (
        f"{rule} → {base}점"
        + (f" · 미충족 {', '.join(f'{c} {j[c]}' for c in unmet)}" if unmet else "")
        + (f" · 기대 이상 {', '.join(sorted(e_codes))}" if e_codes else " · 기대 이상 요소 없음")
        + (f" · 상한 {', '.join(f'{r} → 최대 {c}점' for c, r in caps)}" if caps else " · 상한 없음")
        + f" → 최종 {score}점"
    )
    return {"score": score, "base": base, "judgments": j, "unmet": unmet, "caps": [{"max": c, "reason": r} for c, r in caps], "forced": forced, "explain": explain}
