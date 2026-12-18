# ===== 쉬운 설명 =====
# 무엇: 판도라 가명처리 시험 도구. 한국어 개인정보 탐지 모델(atonlee/koelectra-ko-pii-ner)로
#       상담 대화에서 이름·전화번호·주소 같은 개인정보를 찾아 [이름1] 같은 표시로 바꿔 보고,
#       무엇을 찾았고 무엇을 놓쳤을 수 있는지 화면(report.html)으로 보여 줍니다.
# 언제: 가명처리 방식을 정하기 전에 우리 대화로 성능을 확인할 때. 아직 판도라 채점에는 연결하지 않았습니다.
#   사용법 (저장소 맨 위 폴더에서):
#     scripts/pandora/.venv/bin/python scripts/pandora/pii/mask.py --recent 10      # 최근 연습 상담 10개 (텍스트·음성)
#     scripts/pandora/.venv/bin/python scripts/pandora/pii/mask.py --samples        # 직접 만든 시험 문장만
#     scripts/pandora/.venv/bin/python scripts/pandora/pii/mask.py --text "제 번호는 010-1234-5678이에요"
# 리뷰 포인트:
#   - 모델은 노트북 안에서만 돌립니다. 대화 내용을 밖으로 보내지 않습니다(처음 한 번 모델 파일만 내려받음).
#   - DB 는 읽기만 합니다. 결과에는 가리기 전 원문이 들어가므로 pandora-local/pii/ (GitHub 안 올라감)에만 저장합니다.
#   - 모델의 종류 중 장소·기관·날짜·시간·수량('개인정보 아님')은 가리지 않고 회색으로만 표시합니다.
#   - '놓쳤을 수도' 표시는 숫자(아라비아 숫자 4자리 이상, 또는 '공일공 일이삼사'처럼 말로 읽은 숫자)가
#     가려지지 않고 남은 곳입니다. 정답이 아니라 사람이 확인할 후보입니다.
# =====================
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.parse
from collections import Counter
from datetime import datetime
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")  # 만료된 Hugging Face 토큰이 있어도 무시
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "emotion"))
import analyze as emo  # noqa: E402  (DB 읽기·화면 스타일을 감정 분석 도구와 함께 씀)

MODEL_ID = "atonlee/koelectra-ko-pii-ner"
OUT_DIR = emo.ROOT / "pandora-local" / "pii"

# 쉬운 설명: 모델이 주는 종류 이름 → 화면·가명 표시에 쓸 한국어 이름과 단계
#   tier1 = 그 자체로 개인을 알아볼 수 있음(절대 밖으로 보내지 않기), tier2 = 다른 정보와 합치면 알아볼 수 있음(가려서 보내기),
#   none = 개인정보 아님(그대로 둠)
LABELS: dict[str, tuple[str, str]] = {
    "RRN": ("주민번호", "tier1"),
    "ALIEN_ID": ("외국인등록번호", "tier1"),
    "PASSPORT": ("여권번호", "tier1"),
    "DRIVER_LICENSE": ("운전면허번호", "tier1"),
    "IPIN": ("아이핀", "tier1"),
    "CARD_NUMBER": ("카드번호", "tier1"),
    "CARD_EXPIRY": ("카드유효기간", "tier1"),
    "CVC": ("CVC", "tier1"),
    "ACCOUNT_NUMBER": ("계좌번호", "tier1"),
    "SECRET": ("비밀번호", "tier1"),
    "NAME": ("이름", "tier2"),
    "PHONE": ("전화번호", "tier2"),
    "EMAIL": ("이메일", "tier2"),
    "ADDRESS": ("주소", "tier2"),
    "ZIPCODE": ("우편번호", "tier2"),
    "BIRTHDATE": ("생년월일", "tier2"),
    "USER_ID": ("아이디", "tier2"),
    "GENERIC_ID": ("식별번호", "tier2"),
    "VEHICLE_NUMBER": ("차량번호", "tier2"),
    "IP_ADDRESS": ("IP주소", "tier2"),
    "URL": ("링크", "tier2"),
    "DEPARTMENT": ("부서", "tier2"),
    "POSITION": ("직위", "tier2"),
    "ATTRIBUTE": ("개인속성", "tier2"),
    "PLACE": ("장소", "none"),
    "ORGANIZATION": ("기관", "none"),
    "DATE": ("날짜", "none"),
    "TIME": ("시간", "none"),
    "QUANTITY": ("수량", "none"),
}

# 쉬운 설명: 모델이 약할 수 있는 곳을 보려고 직접 지어낸 시험 문장 (실제 사람 정보 아님)
SAMPLES = [
    ("상담사", "감사합니다. 안산도시공사 시설관리팀 박지은 주임입니다. 무엇을 도와드릴까요?"),
    ("고객", "네 제 이름은 김민준이고요, 번호는 010-1234-5678이에요."),
    ("고객", "공일공 일이삼사 오육칠팔로 연락 주세요."),
    ("상담사", "아 네 선생님, 성함이 어떻게 되세요?"),
    ("고객", "이영희요. 이, 영, 희."),
    ("고객", "주소는 안산시 단원구 고잔동 123-45번지 101동 202호예요."),
    ("고객", "차량번호가 12가 3456인데 주차 등록이 안 됐어요."),
    ("고객", "환불은 국민은행 123456-01-234567로 해 주세요."),
    ("고객", "생년월일은 팔오년 삼월 이일이에요."),
    ("고객", "주민번호는 850302-1234567입니다."),
    ("상담사", "주민번호 뒷자리는 말씀 안 하셔도 됩니다."),
    ("상담사", "와스타디움 주차장은 지하 2층에 있고, 요금은 30분에 1,000원입니다."),
    ("고객", "메일은 minjun.kim@example.com 으로 보내 주세요."),
]

# 쉬운 설명: 가려지지 않고 남은 '숫자 같은 것' 찾기 (놓쳤을 수도 있는 후보)
DIGITS_RE = re.compile(r"\d[\d\- ]{2,}\d")
SPOKEN_DIGIT = "공영일이삼사오육칠팔구"
SPOKEN_RE = re.compile(rf"[{SPOKEN_DIGIT}](?:[ ,\-]?[{SPOKEN_DIGIT}]){{3,}}")


class PiiModel:
    def __init__(self) -> None:
        import torch
        from transformers import AutoModelForTokenClassification, AutoTokenizer

        print(f"가명처리 모델 불러오는 중… ({MODEL_ID}, 처음 한 번은 내려받느라 조금 걸려요)", file=sys.stderr)
        self.torch = torch
        self.tok = AutoTokenizer.from_pretrained(MODEL_ID)
        self.model = AutoModelForTokenClassification.from_pretrained(MODEL_ID).eval()
        self.id2label = self.model.config.id2label

    def find(self, text: str) -> list[dict]:
        """글 → 찾은 개인정보 목록 [{start, end, text, label, name, tier, score}]."""
        if not text.strip():
            return []
        enc = self.tok(text, return_offsets_mapping=True, return_tensors="pt", truncation=True, max_length=512)
        offsets = enc.pop("offset_mapping")[0].tolist()
        with self.torch.no_grad():
            probs = self.model(**enc).logits[0].softmax(-1)
        best = probs.argmax(-1).tolist()
        spans: list[dict] = []
        for i, (s, e) in enumerate(offsets):
            if e <= s:  # [CLS]·[SEP] 같은 특수 토큰
                continue
            tag = self.id2label[best[i]]
            p = float(probs[i, best[i]])
            if tag == "O":
                continue
            bio, _, label = tag.partition("-")
            cur = spans[-1] if spans else None
            # I- 는 바로 앞 같은 종류에 이어 붙임 (B- 없이 I- 로 시작해도 새로 시작)
            if bio == "I" and cur and cur["label"] == label and s - cur["end"] <= 1:
                cur["end"] = e
                cur["scores"].append(p)
            else:
                spans.append({"start": s, "end": e, "label": label, "scores": [p]})
        out = []
        for sp in spans:
            name, tier = LABELS.get(sp["label"], (sp["label"], "tier2"))
            out.append(
                {
                    "start": sp["start"],
                    "end": sp["end"],
                    "text": text[sp["start"] : sp["end"]],
                    "label": sp["label"],
                    "name": name,
                    "tier": tier,
                    "score": round(min(sp["scores"]), 3),
                }
            )
        return out


def mask_conversation(model: PiiModel, lines: list[dict]) -> list[dict]:
    """대화 전체를 가림. 같은 글자는 대화 안에서 같은 표시로 (예: 김민준 → 항상 [이름1])."""
    numbering: dict[tuple[str, str], str] = {}
    counts: Counter = Counter()
    rows = []
    for l in lines:
        text = l["content"] or ""
        found = model.find(text)
        masked, last = [], 0
        for f in found:
            if f["tier"] == "none":
                continue
            key = (f["label"], f["text"].strip())
            if key not in numbering:
                counts[f["label"]] += 1
                numbering[key] = f"[{f['name']}{counts[f['label']]}]"
            f["tag"] = numbering[key]
            masked.append(text[last : f["start"]] + f["tag"])
            last = f["end"]
        masked.append(text[last:])
        masked_text = "".join(masked)
        suspects = [m.group(0) for m in DIGITS_RE.finditer(masked_text)] + [m.group(0) for m in SPOKEN_RE.finditer(masked_text)]
        rows.append({"seq": l.get("seq"), "role": l["role"], "text": text, "masked": masked_text, "found": found, "suspects": suspects})
    return rows


# ---------- 대화 불러오기 (DB 읽기만) ----------
def load_recent_any(n: int) -> list[dict]:
    """개인 연습·관리자 미리보기의 최근 끝난 상담 n개 (텍스트·음성 모두)."""
    env = emo.load_env()
    url, key = env.get("NEXT_PUBLIC_SUPABASE_URL"), env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise SystemExit(".env 에 NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 가 필요합니다.")
    cohorts = emo.supabase_get(url, key, "cohorts?select=id&client_name=in.(__practice__,__preview__)")
    ids = ",".join(c["id"] for c in cohorts)
    sessions = emo.supabase_get(
        url,
        key,
        "sessions?select=id,started_at,mode,turn_count,scenarios(title)"
        f"&cohort_id=in.({ids})&turn_count=gte.2&order=started_at.desc&limit={n}",
    )
    convs = []
    for s in sessions:
        msgs = emo.supabase_get(url, key, f"messages?select=seq,role,content&session_id=eq.{urllib.parse.quote(s['id'])}&order=seq.asc")
        started = datetime.fromisoformat(s["started_at"].replace("Z", "+00:00")).astimezone(emo.KST)
        mode = "음성" if s.get("mode") == "voice" else "텍스트"
        convs.append({"title": f"{(s.get('scenarios') or {}).get('title', '시나리오')} · {mode} · {started:%Y-%m-%d %H:%M}", "lines": msgs})
    return convs


# ---------- 화면 ----------
esc = emo.esc
WHO = {"learner": "상담사", "customer": "고객", "상담사": "상담사", "고객": "고객"}


def highlight(row: dict) -> str:
    text, out, last = row["text"], [], 0
    for f in row["found"]:
        out.append(esc(text[last : f["start"]]))
        title = f'{f["name"]} ({f["label"]}) · 확신 {f["score"]:.0%}'
        out.append(f'<mark class="{f["tier"]}" title="{esc(title)}">{esc(f["text"])}<sub>{esc(f["name"])}</sub></mark>')
        last = f["end"]
    out.append(esc(text[last:]))
    return "".join(out)


def masked_html(row: dict) -> str:
    s = esc(row["masked"])
    s = re.sub(r"\[([^\]\d]+)(\d+)\]", r'<span class="tag">[\1\2]</span>', s)
    for x in row["suspects"]:
        s = s.replace(esc(x), f'<span class="sus" title="가려지지 않은 숫자 — 놓쳤는지 확인">{esc(x)}</span>', 1)
    return s


def render(convs: list[dict], created: datetime) -> str:
    total = Counter()
    sus_total = 0
    sections = []
    for c in convs:
        for r in c["rows"]:
            for f in r["found"]:
                total[(f["tier"], f["name"])] += 1
            sus_total += len(r["suspects"])
        rows = "".join(
            f'<tr><td class="who">{esc(WHO.get(r["role"], r["role"]))}{" #" + str(r["seq"]) if r["seq"] is not None else ""}</td>'
            f'<td>{highlight(r)}</td><td>{masked_html(r)}</td></tr>'
            for r in c["rows"]
        )
        sections.append(f'<section><h2>{esc(c["title"])}</h2><table class="pii"><thead><tr><th>누구</th><th>원문 (찾은 것 표시)</th><th>가린 글 (판도라가 AI에 보낼 글)</th></tr></thead><tbody>{rows}</tbody></table></section>')
    tier_name = {"tier1": "1단계 · 절대 밖으로 X", "tier2": "2단계 · 가려서 보냄", "none": "개인정보 아님 · 그대로"}
    summary = "".join(
        f'<tr><td><mark class="{t}">{esc(tier_name[t])}</mark></td><td>{esc(n)}</td><td>{k}</td></tr>'
        for (t, n), k in sorted(total.items(), key=lambda x: (x[0][0], -x[1]))
    ) or '<tr><td colspan="3" class="muted">찾은 것 없음</td></tr>'
    css = """
table.pii { width:100%; border-collapse:collapse; font-size:13.5px; }
table.pii th, table.pii td { text-align:left; vertical-align:top; padding:6px 8px; border-bottom:1px solid var(--line); }
table.pii td.who { white-space:nowrap; color:var(--muted); width:80px; }
table.pii td:nth-child(2), table.pii td:nth-child(3) { width:46%; }
mark { border-radius:4px; padding:0 3px; }
mark sub { font-size:10px; margin-left:2px; opacity:.75; }
mark.tier1 { background:#ffcdd2; color:#7f0000; } mark.tier2 { background:#ffe0b2; color:#6d3b00; } mark.none { background:#e0e0e0; color:#424242; }
@media (prefers-color-scheme: dark) { mark.tier1 { background:#5c1f1f; color:#ffcdd2; } mark.tier2 { background:#5a3d12; color:#ffe0b2; } mark.none { background:#3a3a3c; color:#ccc; } }
.tag { font-weight:600; color:var(--c1); }
.sus { outline:2px dashed #e53935; border-radius:3px; }
table.sum { border-collapse:collapse; font-size:13px; margin:6px 0 12px; } table.sum td, table.sum th { padding:4px 10px; border-bottom:1px solid var(--line); text-align:left; }
"""
    return f"""<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>판도라 가명처리 시험</title>
<style>{emo.report_css()}{css}</style></head><body>
<h1>판도라 가명처리 시험</h1>
<p class="note">{created:%Y-%m-%d %H:%M} (한국 시간) · 모델 {MODEL_ID} (노트북 안에서 실행) · 대화 {len(convs)}개<br>
원문의 색: <mark class="tier1">1단계</mark> 주민번호·카드·계좌 등 / <mark class="tier2">2단계</mark> 이름·전화·주소·부서 등 (가림) / <mark class="none">개인정보 아님</mark> 장소·기관·날짜 (안 가림). 표시 위에 마우스를 올리면 종류와 모델 확신 정도가 보여요.<br>
<span class="sus">빨간 점선</span> = 가려지지 않고 남은 숫자(놓쳤을 수도 있는 후보, {sus_total}곳). 같은 글자는 대화 안에서 같은 표시가 돼요(예: 김민준 → 항상 [이름1]).</p>
<h3>찾은 것 합계</h3><table class="sum"><tr><th>단계</th><th>종류</th><th>개수</th></tr>{summary}</table>
{"".join(sections)}
</body></html>"""


def main() -> None:
    ap = argparse.ArgumentParser(description="판도라 가명처리 시험 도구")
    ap.add_argument("--recent", type=int, help="최근 연습·미리보기 상담 N개 (텍스트·음성)")
    ap.add_argument("--samples", action="store_true", help="직접 만든 시험 문장")
    ap.add_argument("--text", help="문장 하나만 시험")
    args = ap.parse_args()
    if not (args.recent or args.samples or args.text):
        ap.print_help()
        return
    model = PiiModel()
    if args.text:
        for r in mask_conversation(model, [{"role": "고객", "content": args.text}]):
            for f in r["found"]:
                print(f'  {f["name"]:<8} {f["tier"]:<5} {f["score"]:.0%}  "{f["text"]}"')
            print("→", r["masked"])
        return
    convs = []
    if args.samples:
        convs.append({"title": "직접 만든 시험 문장 (실제 정보 아님)", "lines": [{"seq": i + 1, "role": w, "content": t} for i, (w, t) in enumerate(SAMPLES)]})
    if args.recent:
        convs += load_recent_any(args.recent)
    for c in convs:
        print(f"가명처리: {c['title']}", file=sys.stderr)
        c["rows"] = mask_conversation(model, c["lines"])
    created = datetime.now(emo.KST)
    out = OUT_DIR / created.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    (out / "result.json").write_text(json.dumps({"created": created.isoformat(), "model": MODEL_ID, "conversations": convs}, ensure_ascii=False, indent=2), encoding="utf-8")
    (out / "report.html").write_text(render(convs, created), encoding="utf-8")
    print(f"완료: {out / 'report.html'}")


if __name__ == "__main__":
    main()
