# ===== 쉬운 설명 =====
# 무엇: 판도라 리더십(원온원 코칭) 채점. CS 채점(evaluate.py)과 따로 있는 리더십 전용 파일입니다.
#   ① 리더십 평가표 엑셀(coaching_rubric.py)을 읽고 ② 대화를 채점 AI에게 한 번 보내
#   20개 항목마다 '평가 / 해당없음 / 보류'와 행동 A~D 충족(1)·미충족(0), 근거 발화 번호를 받습니다.
#   ③ 점수는 프로그램이 엑셀 운영 기준 공식대로 계산합니다:
#      영역 점수 = 영역 원점수 합 ÷ (평가 완료 항목 수 × 4) × 영역 배점, 총점 = 6개 영역 합(100점), 등급은 CS와 같은 기준(S~D).
#   ④ 웹 리포트(DB evaluations)에 저장하고 노트북에도 report.html 을 남깁니다.
# 언제: 판도라가 리더십 시나리오 상담을 채점할 때. evaluate.py 의 score_session 이 시나리오 분야(domain)가 leadership 이면
#   이쪽으로 넘겨줍니다(자동 채점·관리 페이지 [다시 채점] 모두). 혼자 시험:
#     scripts/pandora/.venv/bin/python scripts/pandora/leadership/evaluate_coaching.py --session <상담 id> [--no-save]
# 리뷰 포인트:
#   - 리더십 평가표 고객사는 관리 페이지 ① 설정의 '리더십 채점 고객사'(settings.json 의 leadershipClient)로 정합니다.
#   - '해당없음'은 엑셀에 '해당없음 가능'이 적힌 항목(3개)만 받습니다. 다른 항목에 해당없음이 오면 '평가'로 바꾸고 기록을 남깁니다.
#   - '보류'(녹음·화자 정보 부족 등으로 판단 불가) 항목은 분모에서 빼고 '평가자 확인 필요'에 남깁니다.
#   - 보복 암시·인격 비난 등 '사람 검토'가 필요하면 점수는 그대로 두고 '평가자 확인 필요' 맨 위에 표시합니다(엑셀 운영 기준).
#   - 감정 분석(화난 고객용 모델)은 쓰지 않습니다. 가명처리·DB 읽기/저장은 evaluate.py 함수를 고치지 않고 가져다 씁니다.
#   - 끼어들기는 전사문만으로 단정하지 않습니다(엑셀 운영 기준: 녹음·화자 기록 없으면 추정 금지 → 보류 가능).
# =====================
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
import coaching_rubric as cr  # noqa: E402
import evaluate as ev  # noqa: E402  (DB·가명처리·설정·등급 함수만 다시 씀, 수정 없음)

STATUSES = ("평가", "해당없음", "보류")


# ---------- 평가표 ----------
def load_leadership_rubric(settings: dict, arg_client: str | None = None) -> dict:
    """리더십 채점 고객사의 엑셀 → 채점에 쓰는 모양. 없거나 문제가 있으면 멈춤."""
    name = arg_client or settings.get("leadershipClient") or ""
    if not ev.has_excel(name):
        raise SystemExit(
            "리더십 채점에 쓸 평가표가 없습니다. 판도라 관리 페이지에서 리더십 평가표 엑셀을 올리고 "
            "① 설정의 '리더십 채점 고객사'를 골라 주세요."
        )
    r = cr.load_coaching_rubric(ev.client_xlsx(name))
    if r["errors"]:
        raise SystemExit(f"'{name}' 리더십 평가표 엑셀에 문제가 있습니다:\n- " + "\n- ".join(r["errors"]))
    return {**r, "name": name}


# ---------- 채점 AI에게 보내는 글 ----------
INSTRUCTIONS_HEAD = """당신은 리더십 코칭 교육 전문가이자, 아래 원온원 코칭 평가표로 '리더'의 면담을 채점하는 평가자입니다.
대화는 리더(수강생)와 구성원(AI가 연기한 팀원)의 원온원 코칭 면담 연습입니다. 평가 대상은 리더의 발화와 행동뿐입니다.
목적은 코칭입니다. 구체적이고 따뜻하되 빠진 행동은 분명히 짚습니다.

# 채점 규칙 (엑셀 '운영 기준' 시트를 따릅니다)
- 평가항목 20개 모두를 itemScores 에 하나씩 넣습니다(빠뜨리지 않음).
- 항목마다 status 를 고릅니다.
  · "평가": 관찰 기회가 있었던 항목. 행동 A~D 각각을 충족(met=true) 또는 미충족(met=false)으로 판정합니다.
    관찰 기회가 있는데 그 행동을 하지 않았으면 미충족입니다.
  · "해당없음": 아래 '해당없음 허용 항목'에서만, 그 항목의 예외 조건에 맞을 때만 고릅니다(예: 대화 전 구간에 감정·부담 신호가 없음).
    감정을 무시했거나 필요한 피드백을 피했다면 해당없음이 아니라 미충족입니다.
  · "보류": 전사문만으로는 판단할 수 없을 때만 고릅니다(예: 끼어들기·침묵 길이처럼 녹음이나 화자 시점 정보가 필요한 행동).
    전사문만으로 끼어들기·비꼼·표정을 단정하지 않습니다.
- 행동마다 근거가 된 리더 발화 번호(evidenceSeqs)를 적습니다. 미충족이면 빈 배열이어도 됩니다.
- 같은 행동을 여러 번 해도 한 번만 인정합니다. 한 발화에 서로 다른 행동이 있으면 각각 인정합니다.
- 리더가 혼자 요약하면 구성원의 '본인 요약'으로 인정하지 않습니다. 침묵이나 짧은 동의를 자발적 합의로 보지 않습니다.
- 점수 합계·환산은 프로그램이 계산하므로 직접 계산하지 않습니다.
- 보복 암시, 인격 비난, 강압적 사생활 질문, 합의 범위를 벗어난 정보 공유가 의심되면 humanReview.needed=true 와 사유를 씁니다.

# 리포트 규칙
- goodPoints 2~3개, improvements 2~3개: 반드시 '리더' 발화의 seq 와 그 발화 원문 일부(quote)를 인용합니다. 구성원 발화는 인용하지 않습니다.
- improvements.betterExample: 그 장면에서 리더가 그대로 따라 말할 수 있는 코칭 문장(열린 질문·요약 확인·구체적 인정 등).
- nextActions: 다음 면담에서 리더가 실천할 행동 1~3개(엑셀 '다음 회기 실천 행동'처럼 한 문장씩).
- recommendation: 가장 보완이 필요한 평가항목 하나와 이유.
- oneLineSummary: 한 문장 총평. 모든 서술은 한국어로 씁니다. 대화가 짧아도 있는 발화 안에서 평가합니다.
"""


def items_guide(rubric: dict) -> str:
    """평가항목 20개와 행동 A~D, 해당없음 허용 항목 (AI가 itemScores 를 빠짐없이 채우도록)."""
    rows = []
    for it in rubric["items"]:
        bh = " / ".join(f"{b['code']} {b['name']}" for b in it["behaviors"])
        rows.append(f"- [{it['area']}] {it['name']}: {bh}" + (" (해당없음 가능)" if it["naAllowed"] else ""))
    na = [it["name"] for it in rubric["items"] if it["naAllowed"]]
    return "# 평가항목과 행동 A~D\n" + "\n".join(rows) + f"\n\n해당없음 허용 항목: {', '.join(na) or '(없음)'}"


def build_instructions(rubric: dict) -> str:
    text = INSTRUCTIONS_HEAD + "\n" + items_guide(rubric) + "\n\n" + rubric["text"]
    if rubric.get("examples"):
        text += "\n\n# 채점 예시 (few-shot) · 항목별 판정 예시 시트\n" + rubric["examples"]
    return text


def scenario_block(sc: dict | None, end_reason: str | None) -> str:
    if not sc:
        return "# 면담 상황\n(시나리오 정보를 찾지 못했습니다. 대화 내용만으로 판단하세요.)"
    b, p = sc.get("briefing", {}), sc.get("persona", {})
    return f"""# 면담 상황 (채점 참고)
상황: {sc.get('title', '')}
{b.get('summary', '')}
리더의 면담 목표: {b.get('learnerGoal', '')}
리더가 알고 있는 정보:
{ev.bullets(b.get('facts'))}
구성원(AI) 설정 — 리더 비공개: {p.get('name', '')}, {p.get('personality', '')}
구성원의 속마음(리더가 잘 물으면 드러남): {p.get('hiddenMotive') or '(없음)'}
구성원이 아는 사실·생각해 둔 방법:
{ev.bullets(sc.get('customerKnowledge'))}
면담 종료 방식: {end_reason or '(알 수 없음)'}"""


def transcript_block(lines: list[dict]) -> str:
    who = {"learner": "리더", "customer": "구성원"}
    return "# 대화 (대괄호 숫자 = 발화 번호 seq)\n" + "\n".join(f"[{l['seq']}] {who.get(l['role'], l['role'])}: {l['content']}" for l in lines)


def output_schema(rubric: dict) -> dict:
    def obj(props: dict) -> dict:
        return {"type": "object", "additionalProperties": False, "required": list(props), "properties": props}

    s, i, b = {"type": "string"}, {"type": "integer"}, {"type": "boolean"}
    seqs = {"type": "array", "items": i}
    names = [it["name"] for it in rubric["items"]]
    return obj(
        {
            "itemScores": {
                "type": "array",
                "items": obj(
                    {
                        "item": {"type": "string", "enum": names},
                        "status": {"type": "string", "enum": list(STATUSES)},
                        "behaviors": {
                            "type": "array",
                            "items": obj({"code": {"type": "string", "enum": list(cr.BEHAVIOR_CODES)}, "met": b, "evidenceSeqs": seqs}),
                        },
                        "reason": s,
                    }
                ),
            },
            "humanReview": obj({"needed": b, "reason": s}),
            "oneLineSummary": s,
            "goodPoints": {"type": "array", "items": obj({"messageSeq": i, "quote": s, "reason": s})},
            "improvements": {"type": "array", "items": obj({"messageSeq": i, "quote": s, "problem": s, "betterExample": s})},
            "nextActions": {"type": "array", "items": s},
            "recommendation": obj({"item": {"type": "string", "enum": names}, "reason": s}),
        }
    )


# ---------- 점수 계산 (프로그램) ----------
def postprocess(raw: dict, rubric: dict, learner_seqs: set[int]) -> dict:
    """AI 판정 → 항목 원점수(0~4) → 영역 환산 → 총점·등급. 엑셀 운영 기준 공식 그대로."""
    warnings: list[str] = []
    notes: list[dict] = []
    by_name = {x["item"]: x for x in raw.get("itemScores", [])}
    items = []
    for it in rubric["items"]:
        x = by_name.get(it["name"])
        if not x:
            warnings.append(f"'{it['name']}' 항목 판정이 빠져 보류로 두었습니다.")
            x = {"status": "보류", "behaviors": [], "reason": "채점 AI가 판정을 빠뜨림"}
        status = x.get("status", "평가")
        if status == "해당없음" and not it["naAllowed"]:
            warnings.append(f"'{it['name']}'은(는) 해당없음을 허용하지 않아 '평가'로 바꿨습니다.")
            status = "평가"
        got = {bh["code"]: bh for bh in x.get("behaviors", [])}
        behaviors = []
        for bdef in it["behaviors"]:
            g = got.get(bdef["code"]) or {}
            seqs = [n for n in g.get("evidenceSeqs", []) if n in learner_seqs]
            behaviors.append({"code": bdef["code"], "name": bdef["name"], "met": bool(g.get("met")) and status == "평가", "evidenceSeqs": seqs})
        raw_score = sum(1 for bh in behaviors if bh["met"]) if status == "평가" else None
        if status == "보류":
            notes.append({"item": it["name"], "note": f"보류: {x.get('reason', '')} 녹음이나 기록을 확인한 뒤 다시 평가해 주세요."})
        items.append(
            {
                "item": it["name"],
                "area": it["area"],
                "status": status,
                "score": raw_score,
                "max": len(it["behaviors"]),
                "behaviors": behaviors,
                "reason": x.get("reason", ""),
                "evidenceSeqs": sorted({n for bh in behaviors for n in bh["evidenceSeqs"]}),
            }
        )

    areas = []
    for a in rubric["areas"]:
        done = [x for x in items if x["area"] == a["name"] and x["status"] == "평가"]
        raw_sum = sum(x["score"] for x in done)
        denom = len(done) * 4
        conv = raw_sum / denom * a["weight"] if denom else 0.0
        if not denom:
            warnings.append(f"'{a['name']}' 영역은 평가 완료 항목이 없어 0점으로 두었습니다(평가자 확인 필요).")
            notes.append({"item": a["name"], "note": "영역 안 항목이 모두 해당없음·보류라 점수를 낼 수 없었어요. 확인해 주세요."})
        areas.append({"name": a["name"], "weight": a["weight"], "raw": raw_sum, "done": len(done), "max": denom, "score": round(conv, 2)})
    total_exact = sum(a["score"] for a in areas)
    total = int(round(total_exact))

    hr = raw.get("humanReview") or {}
    if hr.get("needed"):
        notes.insert(0, {"item": "사람 검토", "note": f"{hr.get('reason', '')} (엑셀 운영 기준: 근거를 확인할 때까지 총점은 참고용으로만 보세요.)"})
    return {
        "items": items,
        "areas": areas,
        "totalExact": round(total_exact, 2),
        "totalScore": total,
        "grade": ev.grade_from_score(total),
        "humanReview": {"needed": bool(hr.get("needed")), "reason": hr.get("reason", "")},
        "reviewNotes": notes,
        "warnings": warnings,
        "oneLineSummary": raw.get("oneLineSummary", ""),
        "goodPoints": [p for p in raw.get("goodPoints", []) if p.get("messageSeq") in learner_seqs],
        "improvements": [p for p in raw.get("improvements", []) if p.get("messageSeq") in learner_seqs],
        "nextActions": raw.get("nextActions", []),
        "recommendation": raw.get("recommendation") or {"item": "", "reason": ""},
    }


def evaluate(client, model: str, conv: dict, sc: dict | None, rubric: dict) -> dict:
    instructions = build_instructions(rubric)
    user_input = f"{scenario_block(sc, conv.get('end_reason'))}\n\n{transcript_block(conv.get('sendLines') or conv['lines'])}"
    started = time.time()
    effort = os.environ.get("PANDORA_EVAL_REASONING") or ev.load_settings().get("evalReasoning") or ""
    res = client.responses.create(
        model=model,
        instructions=instructions,
        input=user_input,
        text={"format": {"type": "json_schema", "name": "pandora_coaching", "schema": output_schema(rubric), "strict": True}},
        **({"reasoning": {"effort": effort}} if effort else {}),
    )
    raw = json.loads(res.output_text)
    learner_seqs = {l["seq"] for l in conv["lines"] if l["role"] == "learner"}
    out = postprocess(raw, rubric, learner_seqs)
    u = res.usage
    out["meta"] = {
        "model": model,
        "rubric": f"{rubric['name']} (리더십 엑셀)",
        "client": rubric["name"],
        "reasoning": effort or None,
        "seconds": round(time.time() - started, 1),
        "pseudonymized": bool(conv.get("pii", {}).get("on")),
        "input_tokens": getattr(u, "input_tokens", None),
        "cached_tokens": getattr(getattr(u, "input_tokens_details", None), "cached_tokens", None),
        "output_tokens": getattr(u, "output_tokens", None),
    }
    return out


# ---------- 웹 리포트 모양 ----------
def web_result(r: dict) -> dict:
    """리더십 채점 결과 → 웹 evaluations.result 모양. 기존 칸도 채워서 기록·목록 화면이 깨지지 않게 합니다."""
    return {
        "oneLineSummary": r["oneLineSummary"],
        "grade": r["grade"],
        "totalScore": r["totalScore"],
        "competencyScores": [],
        "goodPoints": r["goodPoints"],
        "improvements": r["improvements"],
        "checklist": [],
        "emotionTurningPoints": [],
        "missedInfo": [],
        "handoffReview": {"needed": False, "done": False, "comment": ""},
        "recommendation": {"item": r["recommendation"].get("item", ""), "reason": r["recommendation"].get("reason", "")},
        "pandora": {
            "version": 2,
            "format": "coaching",
            "items": [
                {
                    "item": x["item"],
                    "area": x["area"],
                    "max": x["max"],
                    "levels": [4, 3, 2, 1, 0],
                    "score": x["score"],
                    "na": x["status"] == "해당없음",
                    "pending": x["status"] == "보류",
                    "fixed": False,
                    "behaviors": x["behaviors"],
                    "reason": x["reason"],
                    "evidenceSeqs": x["evidenceSeqs"],
                }
                for x in r["items"]
            ],
            "areas": r["areas"],
            "totalExact": r["totalExact"],
            "humanReview": r["humanReview"],
            "nextActions": r["nextActions"],
            "voiceItems": [],
            "textScore": r["totalScore"],
            "textMax": 100,
            "emotionReview": "",
            "emotion": {"models": [], "threshold": 0, "turns": [], "turningPoints": []},
            "meta": r["meta"],
            "warnings": r["warnings"],
            "reviewNotes": r["reviewNotes"],
        },
    }


# ---------- 노트북 리포트 (report.html) ----------
def render(conv: dict, r: dict, created: datetime) -> str:
    esc = ev.esc
    area_rows = "".join(
        f"<tr><td>{esc(a['name'])}</td><td>{a['raw']} / {a['max']}</td><td><b>{a['score']:g}</b> / {a['weight']:g}</td></tr>" for a in r["areas"]
    )
    item_rows = ""
    for x in r["items"]:
        mark = " ".join(f"{b['code']}{'●' if b['met'] else '○'}" for b in x["behaviors"])
        sc = "해당없음" if x["status"] == "해당없음" else "보류" if x["status"] == "보류" else f"{x['score']} / {x['max']}"
        item_rows += f"<tr><td>{esc(x['area'])}</td><td>{esc(x['item'])}</td><td>{sc}</td><td>{mark}</td><td>{esc(x['reason'])}</td></tr>"
    who = {"learner": "리더", "customer": "구성원"}
    talk = "".join(f"<div><b>[{l['seq']}] {who.get(l['role'], l['role'])}</b> {esc(l['content'])}</div>" for l in conv["lines"])
    notes = "".join(f"<li><b>{esc(n['item'])}</b> {esc(n['note'])}</li>" for n in r["reviewNotes"]) or "<li>없음</li>"
    good = "".join(f"<li>[{p['messageSeq']}] “{esc(p['quote'])}” — {esc(p['reason'])}</li>" for p in r["goodPoints"])
    bad = "".join(
        f"<li>[{p['messageSeq']}] “{esc(p['quote'])}” — {esc(p['problem'])}<br>→ {esc(p['betterExample'])}</li>" for p in r["improvements"]
    )
    nxt = "".join(f"<li>{esc(a)}</li>" for a in r["nextActions"])
    return f"""<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>판도라 리더십 채점 · {esc(conv['title'])}</title>
<style>body{{font-family:-apple-system,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#1e293b}}
table{{border-collapse:collapse;width:100%;margin:8px 0 20px}}td,th{{border:1px solid #e2e8f0;padding:6px 8px;font-size:14px;vertical-align:top}}
th{{background:#f8fafc;text-align:left}}.big{{font-size:28px;font-weight:700}}.talk div{{margin:4px 0;font-size:14px}}</style></head><body>
<h1>판도라 리더십(원온원 코칭) 채점</h1>
<p>{esc(conv['title'])} · {created:%Y-%m-%d %H:%M} · 모델 {esc(r['meta']['model'])} · 평가표 {esc(r['meta']['rubric'])}</p>
<p class="big">{r['totalScore']}점 {r['grade']} <span style="font-size:14px;font-weight:400">(정확히 {r['totalExact']:g}점)</span></p>
<p>{esc(r['oneLineSummary'])}</p>
<h2>영역 점수</h2><table><tr><th>영역</th><th>충족 행동</th><th>환산 점수</th></tr>{area_rows}</table>
<h2>평가자 확인 필요</h2><ul>{notes}</ul>
<h2>항목별 판정 (● 충족 ○ 미충족)</h2><table><tr><th>영역</th><th>항목</th><th>원점수</th><th>행동</th><th>판정 이유</th></tr>{item_rows}</table>
<h2>잘한 점</h2><ul>{good}</ul><h2>보완할 점</h2><ul>{bad}</ul><h2>다음 면담 실천 행동</h2><ul>{nxt}</ul>
<h2>대화</h2><div class="talk">{talk}</div>
{('<p>※ ' + esc(' / '.join(r['warnings'])) + '</p>') if r['warnings'] else ''}
</body></html>"""


# ---------- 상담 하나 채점 ----------
def score_coaching_session(
    client, conv: dict, sc: dict | None, arg_model: str | None = None, save: bool = True, arg_client: str | None = None
) -> dict | None:
    """리더십 상담 하나: 평가표 읽기 → 가명처리 → 채점 → DB 저장 → 노트북 리포트. (evaluate.score_session 이 넘겨줌)"""
    settings = ev.load_settings()
    model = ev.resolve_model(arg_model, settings)
    rubric = load_leadership_rubric(settings, arg_client)
    learner_seqs = {l["seq"] for l in conv["lines"] if l["role"] == "learner"}
    if not learner_seqs:
        print(f"리더 발화가 없어 평가하지 않음: {conv['title']}", file=sys.stderr)
        if save:
            ev.db_write("PATCH", f"sessions?id=eq.{conv['id']}&status=in.(ended,evaluating)", {"status": "failed"})
        return None
    ev.pseudonymize(conv, settings)
    print(f"리더십 채점: {conv['title']} (평가표 {rubric['name']})", file=sys.stderr)
    r = evaluate(client, model, conv, sc, rubric)
    result = web_result(r)
    if save:
        ev.save_to_db(conv["id"], result, model)
    created = datetime.now(ev.emo.KST)
    out = ev.LOCAL / "reports" / created.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    payload = {"created": created.isoformat(), "model": model, "format": "coaching", "conversations": [{"id": conv["id"], "title": conv["title"], "result": r}]}
    (out / "result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (out / "report.html").write_text(render(conv, r, created), encoding="utf-8")
    print(
        f"  - {conv['title']}: {r['totalScore']}점 {r['grade']} · 리더십 평가표 {rubric['name']} ({r['meta']['seconds']}초)"
        + (" → 웹 리포트에 저장" if save else " (저장 안 함)"),
        file=sys.stderr,
    )
    print(f"완료: {out / 'report.html'}", flush=True)
    return result


def main() -> None:
    ap = argparse.ArgumentParser(description="판도라 리더십(원온원 코칭) 채점")
    ap.add_argument("--session", required=True, help="상담 id (리더십 시나리오, 개인 연습·미리보기만)")
    ap.add_argument("--client", help="리더십 평가표 고객사 (없으면 설정의 리더십 채점 고객사)")
    ap.add_argument("--model", help="채점 모델 (없으면 설정 → .env → 기본값)")
    ap.add_argument("--no-save", action="store_true", help="DB 에 저장하지 않고 노트북 리포트만")
    args = ap.parse_args()
    conv = ev.load_session(args.session.strip())
    score_coaching_session(ev.openai_client(), conv, ev.load_scenario(conv), args.model, save=not args.no_save, arg_client=args.client)


if __name__ == "__main__":
    main()
