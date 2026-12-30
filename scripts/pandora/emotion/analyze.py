# ===== 쉬운 설명 =====
# 무엇: 판도라 감정 분석 시험 도구. 페르소나온에서 넘어온 상담 대화(글)를 받아,
#       고객 발화마다 한국어 감정 모델 여러 개(지금 5개)로 감정을 뽑아 나란히 비교합니다.
#       "상담사의 어떤 말 뒤에 고객 감정이 어떻게 바뀌었는지"를 표(report.html)로 보여 줍니다.
#       페르소나온의 실습 중 감정 판단(GPT 0~4)과는 별개입니다.
# 언제: 판도라 감정 추출 모델을 고를 때 노트북에서 직접 실행합니다. (앱·서버 코드는 이 파일을 쓰지 않음)
#   사용법 (저장소 맨 위 폴더에서):
#     scripts/pandora/.venv/bin/python scripts/pandora/emotion/analyze.py --text "아니 왜 이제 말해요?"
#     scripts/pandora/.venv/bin/python scripts/pandora/emotion/analyze.py --file 대화.json
#     scripts/pandora/.venv/bin/python scripts/pandora/emotion/analyze.py --recent 3
#     (--models m44,m11 처럼 일부 모델만 고를 수 있음)
# 리뷰 포인트:
#   - 모델은 노트북에서 돌아가므로 대화 내용이 밖으로 나가지 않습니다. (모델 파일만 허깅페이스에서 처음 한 번 받음)
#   - DB 는 '읽기'(GET)만 하고, 개인 연습·관리자 미리보기 대화만 읽습니다(실제 교육 차수 대화는 읽지 않음).
#   - 모델마다 감정 이름이 달라서, 비교를 위해 공통 5묶음(GROUPS)으로 나눕니다. 묶는 방법은 MODELS 의 groups 에서 고칩니다.
# =====================
from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

# 쉬운 설명: 노트북에 남아 있는 (만료된) 허깅페이스 로그인 정보를 쓰지 않습니다. 공개 모델이라 로그인이 필요 없습니다.
os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")

ROOT = Path(__file__).resolve().parents[3]
KST = ZoneInfo("Asia/Seoul")

# 쉬운 설명: 비교용 공통 감정 묶음 5개 (이모지·이름·색 이름)
GROUPS = {
    "anger": ("😠", "불만·분노"),
    "anxiety": ("😟", "불안·당황"),
    "sad": ("😢", "슬픔·상처"),
    "positive": ("🙂", "긍정·안심"),
    "neutral": ("😐", "중립"),
}


def _g(**groups: list[str]) -> dict[str, str]:
    """{묶음: [감정 이름…]} → {감정 이름: 묶음}"""
    return {label: g for g, labels in groups.items() for label in labels}


# 쉬운 설명: 비교할 모델 목록. 순서대로 표에 나옵니다.
#   multi=True 는 '여러 감정을 동시에' 매기는 모델(각 감정 확률 0~1), False 는 '하나를 고르는' 모델(확률 합 1).
#   labels=None 이면 모델 설정 파일의 감정 이름을 씁니다.
MODELS = [
    {
        "key": "m44",
        "repo": "tobykim/koelectra-44emotions",
        "short": "44감정",
        "about": "온라인 댓글(KOTE) · 여러 감정 동시 · 연구·학습용",
        "multi": True,
        "threshold": 0.5,
        # 설정 파일에 이름이 없어 모델 설명 페이지의 순서를 옮김 (12/16 시험 문장으로 순서 확인)
        "labels": [
            "불평/불만", "환영/호의", "감동/감탄", "지긋지긋", "고마움", "슬픔", "화남/분노", "존경", "기대감", "우쭐댐/무시함",
            "안타까움/실망", "비장함", "의심/불신", "뿌듯함", "편안/쾌적", "신기함/관심", "아껴주는", "부끄러움", "공포/무서움", "절망",
            "한심함", "역겨움/징그러움", "짜증", "어이없음", "없음", "패배/자기혐오", "귀찮음", "힘듦/지침", "즐거움/신남", "깨달음",
            "죄책감", "증오/혐오", "흐뭇함(귀여움/예쁨)", "당황/난처", "경악", "부담/안_내킴", "서러움", "재미없음", "불쌍함/연민", "놀람",
            "행복", "불안/걱정", "기쁨", "안심/신뢰",
        ],
        "groups": _g(
            anger=["불평/불만", "지긋지긋", "화남/분노", "우쭐댐/무시함", "한심함", "역겨움/징그러움", "짜증", "어이없음", "증오/혐오", "귀찮음", "경악"],
            # 의심/불신: 고객센터에서 "~맞나요?" 같은 확인 질문에 자주 붙어 불안 쪽으로 둠 (12/16)
            anxiety=["공포/무서움", "당황/난처", "부담/안_내킴", "불안/걱정", "의심/불신"],
            sad=["슬픔", "안타까움/실망", "절망", "패배/자기혐오", "힘듦/지침", "죄책감", "서러움", "불쌍함/연민", "부끄러움"],
            positive=["환영/호의", "감동/감탄", "고마움", "존경", "기대감", "뿌듯함", "편안/쾌적", "신기함/관심", "아껴주는", "즐거움/신남", "흐뭇함(귀여움/예쁨)", "행복", "기쁨", "안심/신뢰", "깨달음"],
            neutral=["없음", "비장함", "재미없음", "놀람"],
        ),
    },
    {
        "key": "m8",
        "repo": "LimYeri/HowRU-KoELECTRA-Emotion-Classifier",
        "short": "8감정",
        "about": "일기·상담 글 · 하나 고름 · MIT",
        "multi": False,
        "labels": None,
        "groups": _g(anger=["분노", "불쾌함"], anxiety=["두려움"], sad=["슬픔"], positive=["기쁨", "설렘"], neutral=["놀라움", "평범함"]),
    },
    {
        "key": "m11",
        "repo": "nlp04/korean_sentiment_analysis_kcelectra",
        "short": "11감정",
        "about": "학습 자료 비공개 · 하나 고름 · MIT",
        "multi": False,
        "labels": None,
        "groups": _g(
            anger=["짜증남"],
            anxiety=["걱정스러운(불안한)"],
            sad=["슬픔(우울한)", "힘듦(지침)"],
            positive=["기쁨(행복한)", "고마운", "설레는(기대하는)", "사랑하는", "즐거운(신나는)"],
            neutral=["일상적인", "생각이 많은"],
        ),
    },
    {
        "key": "m60",
        "repo": "hun3359/klue-bert-base-sentiment",
        "short": "60감정",
        "about": "AI Hub 감성대화 · 하나 고름 · CC-BY-SA (중립 없음)",
        "multi": False,
        "labels": None,
        # AI Hub 감성대화 말뭉치의 큰 분류(번호 순 10개씩): 분노 / 슬픔 / 불안 / 상처 / 당황 / 기쁨
        "groups_by_index": ["anger"] * 10 + ["sad"] * 10 + ["anxiety"] * 10 + ["sad"] * 10 + ["anxiety"] * 10 + ["positive"] * 10,
    },
    {
        "key": "m6",
        "repo": "GGARA02/kcelectra-korean-emotion",
        "short": "6감정",
        "about": "AI Hub 감성대화 · 하나 고름 · AI Hub 약관 (중립 없음)",
        "multi": False,
        "labels": None,
        "groups": _g(anger=["분노"], anxiety=["불안", "당황"], sad=["슬픔", "상처"], positive=["기쁨"]),
    },
]


# ---------- 모델 ----------
class Models:
    def __init__(self, keys: list[str] | None = None) -> None:
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        self.torch = torch
        self.device = "mps" if torch.backends.mps.is_available() else "cpu"
        self.specs = [m for m in MODELS if not keys or m["key"] in keys]
        print(f"모델 {len(self.specs)}개 불러오는 중… (장비: {self.device}, 처음 한 번은 내려받느라 몇 분 걸릴 수 있어요)", file=sys.stderr)
        self.loaded = []
        for spec in self.specs:
            print(f"  - {spec['short']}: {spec['repo']}", file=sys.stderr)
            tok = AutoTokenizer.from_pretrained(spec["repo"])
            model = AutoModelForSequenceClassification.from_pretrained(spec["repo"]).to(self.device).eval()
            labels = spec["labels"]
            if labels is None:
                id2label = model.config.id2label
                labels = [str(id2label.get(i, id2label.get(str(i)))) for i in range(len(id2label))]
            if model.config.num_labels != len(labels):
                raise SystemExit(f"{spec['repo']}: 감정 수({model.config.num_labels})와 이름 수({len(labels)})가 다릅니다.")
            if "groups_by_index" in spec:
                groups = {l: spec["groups_by_index"][i] for i, l in enumerate(labels)}
            else:
                groups = spec["groups"]
                missing = [l for l in labels if l not in groups]
                if missing:
                    print(f"    (묶음 미지정 → 중립 처리: {missing})", file=sys.stderr)
            self.loaded.append({**spec, "tok": tok, "model": model, "label_names": labels, "group_of": groups})

    def _probs(self, m: dict, texts: list[str]) -> list[list[float]]:
        out = []
        for i in range(0, len(texts), 16):
            batch = m["tok"](texts[i : i + 16], return_tensors="pt", truncation=True, padding=True, max_length=512)
            batch = {k: v.to(self.device) for k, v in batch.items() if k in ("input_ids", "attention_mask", "token_type_ids")}
            with self.torch.no_grad():
                logits = m["model"](**batch).logits.float().cpu()
            out.append(self.torch.sigmoid(logits) if m["multi"] else self.torch.softmax(logits, dim=-1))
        return self.torch.cat(out).tolist()

    def analyze(self, texts: list[str]) -> list[dict]:
        """문장마다 {모델키: 결과} 를 돌려줍니다."""
        if not texts:
            return []
        per_text: list[dict] = [{} for _ in texts]
        for m in self.loaded:
            for i, probs in enumerate(self._probs(m, texts)):
                ranked = sorted(zip(m["label_names"], probs), key=lambda x: -x[1])
                top_label, top_p = ranked[0]
                # 쉬운 설명: 묶음별 점수(0~1). 여러 감정 모델은 묶음 안에서 가장 강한 감정의 확률,
                #   하나 고르는 모델은 묶음 안 감정 확률의 합 (그래프용)
                scores = {g: 0.0 for g in GROUPS}
                for l, p in ranked:
                    g = m["group_of"].get(l, "neutral")
                    scores[g] = max(scores[g], p) if m["multi"] else scores[g] + p
                per_text[i][m["key"]] = {
                    "scores": {g: round(v, 4) for g, v in scores.items()},
                    "top": [{"label": l, "p": round(p, 4), "group": m["group_of"].get(l, "neutral")} for l, p in ranked[:5]],
                    # 대표 묶음 = 1위 감정의 묶음
                    "group": m["group_of"].get(top_label, "neutral"),
                    # 여러 감정 모델: 기준을 넘은 감정들
                    "detected": [l for l, p in ranked if p >= m.get("threshold", 1.1)] if m["multi"] else [top_label],
                }
        return per_text


# ---------- 입력 ----------
def split_sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[.?!…~])\s+|\n+", text.strip())
    return [p.strip() for p in parts if p.strip()]


def load_env() -> dict[str, str]:
    """설정값(Supabase 주소·키, OpenAI 키 등) 읽기.

    쉬운 설명 (2026-12-30): 노트북에서는 저장소 맨 위 .env 파일을 읽습니다(예전 그대로).
    서버(구글 클라우드 VM)에서는 .env 파일 대신 서버 환경변수에 값을 넣으므로, 환경변수에 같은 이름이 있으면 그 값을 먼저 씁니다.
    """
    env: dict[str, str] = {}
    path = ROOT / ".env"
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    env.update({k: v for k, v in os.environ.items() if v})
    return env


def supabase_get(url: str, key: str, path: str):
    req = urllib.request.Request(
        f"{url.rstrip('/')}/rest/v1/{path}",
        headers={"apikey": key, "Authorization": f"Bearer {key}", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.loads(res.read().decode("utf-8"))


def load_recent(n: int) -> list[dict]:
    """개인 연습·관리자 미리보기의 최근 텍스트 대화 n개를 읽어 옵니다 (읽기만)."""
    env = load_env()
    url, key = env.get("NEXT_PUBLIC_SUPABASE_URL"), env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise SystemExit(".env 에 NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 가 필요합니다.")
    cohorts = supabase_get(url, key, "cohorts?select=id&client_name=in.(__practice__,__preview__)")
    if not cohorts:
        raise SystemExit("개인 연습·미리보기 차수를 찾지 못했습니다.")
    ids = ",".join(c["id"] for c in cohorts)
    sessions = supabase_get(
        url,
        key,
        "sessions?select=id,started_at,mode,turn_count,end_reason,scenario_id,scenario_version,scenarios(title)"
        f"&cohort_id=in.({ids})&mode=eq.text&turn_count=gte.4&order=started_at.desc&limit={n}",
    )
    convs = []
    for s in sessions:
        msgs = supabase_get(
            url, key, f"messages?select=seq,role,content,emotion&session_id=eq.{urllib.parse.quote(s['id'])}&order=seq.asc"
        )
        started = datetime.fromisoformat(s["started_at"].replace("Z", "+00:00")).astimezone(KST)
        convs.append(
            {
                "id": s["id"],
                "title": f"{(s.get('scenarios') or {}).get('title', '시나리오')} · {started:%Y-%m-%d %H:%M}",
                "lines": msgs,
                # 판도라 채점(evaluate.py)이 시나리오 정답 정보를 읽을 때 씀
                "scenario_id": s.get("scenario_id"),
                "scenario_version": s.get("scenario_version"),
                "end_reason": s.get("end_reason"),
            }
        )
    return convs


def load_file(path: str) -> list[dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if isinstance(data, list) and data and isinstance(data[0], dict) and "role" in data[0]:
        data = [{"title": Path(path).stem, "lines": data}]
    elif isinstance(data, dict):
        data = [data]
    for i, c in enumerate(data):
        c.setdefault("title", f"{Path(path).stem} #{i + 1}")
        c.setdefault("id", c["title"])
    return data


# ---------- 분석 ----------
def analyze_conversation(models: Models, conv: dict) -> dict:
    """고객 발화마다: 바로 앞 상담사 말 + 발화 전체 감정(모델별) + 문장별 감정(모델별)."""
    turns, last_learner = [], None
    for line in conv["lines"]:
        if line["role"] == "learner":
            last_learner = line
            continue
        sentences = split_sentences(line["content"])
        whole, *per_sentence = models.analyze([line["content"]] + (sentences if len(sentences) > 1 else []))
        turns.append(
            {
                "seq": line["seq"],
                "learner": last_learner,
                "customer": line["content"],
                "personaon_emotion": line.get("emotion"),
                "whole": whole,
                "sentences": [{"text": t, "result": r} for t, r in zip(sentences, per_sentence)] if per_sentence else [],
            }
        )
        last_learner = None
    return {"id": conv.get("id"), "title": conv["title"], "turns": turns}


# ---------- 화면 출력 ----------
def print_text_result(models: Models, text: str, r: dict) -> None:
    print(f"\n▶ {text}")
    for m in models.loaded:
        res = r[m["key"]]
        emoji = GROUPS[res["group"]][0]
        print(f"  {emoji} [{m['short']:>4}] " + ", ".join(f"{x['label']} {x['p']:.0%}" for x in res["top"][:3]))


def esc(s) -> str:
    return html.escape(str(s if s is not None else ""))


def chip(x: dict, weak: bool = False) -> str:
    return f'<span class="chip g-{x["group"]}{" weak" if weak else ""}">{esc(x["label"])} {x["p"]:.0%}</span>'


def cell(m: dict, res: dict, n: int = 2) -> str:
    th = m.get("threshold") if m["multi"] else None
    return " ".join(chip(x, weak=th is not None and x["p"] < th) for x in res["top"][:n])


PERSONAON_LABELS = ["차분", "약간 불만", "불만", "화남", "매우 화남"]
# 쉬운 설명: 그래프 선 색 순서 (모델 순서대로 1~5번 색, 참고선은 회색 점선)
LINE_SLOTS = ["c1", "c2", "c3", "c4", "c5"]
# 쉬운 설명: 그래프에 처음부터 보이는 모델 (나머지는 위쪽 체크박스로 켭니다). 전환점도 이 모델들의 평균으로 찾습니다.
MAIN_MODELS = ["m44", "m11"]
# 쉬운 설명: 감정 온도가 직전 고객 발화보다 이만큼 넘게 바뀌면 '전환점'으로 표시합니다 (온도 범위 -1 ~ +1).
TURN_THRESHOLD = 0.5
CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩"


def temperature(res: dict) -> float:
    """감정 온도 = 불만·분노 점수 − 긍정·안심 점수. +1 화남 / 0 평범 / -1 누그러짐."""
    s = res["scores"]
    return round(s["anger"] - s["positive"], 4)


def main_keys(models: Models) -> list[str]:
    keys = [m["key"] for m in models.loaded if m["key"] in MAIN_MODELS]
    return keys or [m["key"] for m in models.loaded]


def turning_points(models: Models, turns: list[dict]) -> list[dict]:
    """기본 모델들의 평균 감정 온도가 직전보다 크게 바뀐 고객 발화."""
    keys = main_keys(models)
    out = []
    for i in range(1, len(turns)):
        d = sum(temperature(turns[i]["whole"][k]) - temperature(turns[i - 1]["whole"][k]) for k in keys) / len(keys)
        if abs(d) >= TURN_THRESHOLD:
            out.append({"index": i, "delta": round(d, 2)})
    return out


def temp_chart(models: Models, turns: list[dict], tps: list[dict]) -> str:
    """감정 온도 선 그래프 (모델별 1줄 + 실습 중 감정 점선) + 전환점 번호."""
    if len(turns) < 2:
        return ""
    w, h, left, right, top, bottom = 900, 250, 78, 16, 30, 26
    n = len(turns)
    xs = [left + i * (w - left - right) / (n - 1) for i in range(n)]

    def y(v: float) -> float:
        return top + (1 - v) / 2 * (h - top - bottom)

    grid = "".join(
        f'<line x1="{left}" x2="{w - right}" y1="{y(v):.1f}" y2="{y(v):.1f}" class="{"zero" if v == 0 else "grid"}"/>'
        f'<text x="{left - 8}" y="{y(v) + 4:.1f}" class="ax" text-anchor="end">{label}</text>'
        for v, label in ((1, "😠 화남"), (0, "평범"), (-1, "🙂 누그러짐"))
    )
    xlab = "".join(f'<text x="{x:.1f}" y="{h - 6}" class="ax" text-anchor="middle">#{t["seq"]}</text>' for x, t in zip(xs, turns))
    marks = "".join(
        f'<line x1="{xs[tp["index"]]:.1f}" x2="{xs[tp["index"]]:.1f}" y1="{top - 8}" y2="{h - bottom}" class="tpline"/>'
        f'<circle cx="{xs[tp["index"]]:.1f}" cy="{top - 16}" r="10" class="tpbadge {"up" if tp["delta"] > 0 else "down"}"/>'
        f'<text x="{xs[tp["index"]]:.1f}" y="{top - 12}" class="tpnum" text-anchor="middle">{k + 1}</text>'
        for k, tp in enumerate(tps)
    )

    def series(key: str, cls: str, values: list[float | None], tips: list[str]) -> str:
        pts = [(x, v, tip) for x, v, tip in zip(xs, values, tips) if v is not None]
        if not pts:
            return ""
        line = f'<polyline class="ln {cls}" points="{" ".join(f"{x:.1f},{y(v):.1f}" for x, v, _ in pts)}"/>'
        dots = "".join(
            f'<g class="pt"><circle cx="{x:.1f}" cy="{y(v):.1f}" r="4" class="dot {cls}"/>'
            f'<circle cx="{x:.1f}" cy="{y(v):.1f}" r="10" class="hit"><title>{esc(tip)}</title></circle></g>'
            for x, v, tip in pts
        )
        return f'<g class="series s-{key}">{line}{dots}</g>'

    ref_vals = [None if t["personaon_emotion"] is None else t["personaon_emotion"] / 4 for t in turns]
    ref_tips = [
        "" if t["personaon_emotion"] is None else f'참고: 실습 중 감정 · #{t["seq"]}: {t["personaon_emotion"]} ({PERSONAON_LABELS[t["personaon_emotion"]]})'
        for t in turns
    ]
    body = series("ref", "ref", ref_vals, ref_tips)
    for slot, m in zip(LINE_SLOTS, models.loaded):
        res = [t["whole"][m["key"]] for t in turns]
        vals = [temperature(r) for r in res]
        tips = [
            f'{m["short"]} · #{t["seq"]}: 온도 {v:+.2f} (' + ", ".join(f'{x["label"]} {x["p"]:.0%}' for x in r["top"][:2]) + ")"
            for t, r, v in zip(turns, res, vals)
        ]
        body += series(m["key"], slot, vals, tips)
    return f'<svg class="tchart" viewBox="0 0 {w} {h}" role="img" aria-label="감정 온도 흐름">{grid}{xlab}{marks}{body}</svg>'


def tp_cards(models: Models, turns: list[dict], tps: list[dict]) -> str:
    """전환점마다: 바로 앞 상담사 말 → 고객 말 → 기본 모델이 읽은 감정."""
    if not tps:
        return '<p class="muted">감정이 크게 바뀐 지점이 없어요.</p>'
    keys = main_keys(models)
    by_key = {m["key"]: m for m in models.loaded}
    cards = []
    for k, tp in enumerate(tps):
        t = turns[tp["index"]]
        up = tp["delta"] > 0
        learner = t["learner"]
        learner_html = (
            f'<div class="say"><span class="who">상담사 #{learner["seq"]}</span>{esc(learner["content"])}</div>' if learner else ""
        )
        labels = " · ".join(f'{esc(by_key[key]["short"])} {cell(by_key[key], t["whole"][key])}' for key in keys)
        cards.append(
            f'<div class="tp {"up" if up else "down"}">'
            f'<div class="tphead"><span class="badge">{CIRCLED[k] if k < len(CIRCLED) else k + 1}</span>'
            f'{"▲ 감정이 나빠짐" if up else "▼ 감정이 누그러짐"} <span class="muted">({tp["delta"]:+.2f})</span></div>'
            f'{learner_html}<div class="say"><span class="who">고객 #{t["seq"]}</span>{esc(t["customer"])}</div>'
            f'<div class="labels">{labels}</div></div>'
        )
    return f'<div class="tps">{"".join(cards)}</div>'


def global_legend(models: Models) -> str:
    items = "".join(
        f'<label><input type="checkbox" data-k="s-{m["key"]}"{" checked" if m["key"] in MAIN_MODELS else ""}>'
        f'<i class="sw {slot}"></i>{esc(m["short"])}</label>'
        for slot, m in zip(LINE_SLOTS, models.loaded)
    )
    return (
        f'<div class="legend">그래프에 보일 모델: {items}'
        '<label><input type="checkbox" data-k="s-ref" checked><i class="sw ref"></i>참고: 실습 중 감정 (0~4 → 0~1)</label></div>'
    )


def detail_table(models: Models, conv: dict) -> str:
    # 쉬운 설명: 모델 칸에 series 표시를 달아, 위쪽 체크박스로 그래프 선과 함께 켜고 끕니다.
    mh = "".join(f'<th class="series s-{m["key"]}">{esc(m["short"])}</th>' for m in models.loaded)
    rows = []
    for t in conv["turns"]:
        learner = t["learner"]
        learner_html = f'<span class="muted">#{learner["seq"]}</span> {esc(learner["content"])}' if learner else '<span class="muted">(없음)</span>'
        sent = ""
        if t["sentences"]:
            srows = "".join(
                f'<tr><td>{esc(s["text"])}</td>'
                + "".join(f'<td class="series s-{m["key"]}">{cell(m, s["result"][m["key"]], 1)}</td>' for m in models.loaded)
                + "</tr>"
                for s in t["sentences"]
            )
            sent = (
                f'<details><summary>문장별로 보기 ({len(t["sentences"])}문장)</summary>'
                f'<table class="sent"><thead><tr><th>문장</th>{mh}</tr></thead><tbody>{srows}</tbody></table></details>'
            )
        rows.append(
            f'<tr><td class="learner">{learner_html}</td>'
            f'<td class="customer"><span class="muted">#{t["seq"]}</span> {esc(t["customer"])}{sent}</td>'
            + "".join(f'<td class="series s-{m["key"]}">{cell(m, t["whole"][m["key"]], 3 if m["multi"] else 2)}</td>' for m in models.loaded)
            + "</tr>"
        )
    return f'<table class="detail"><thead><tr><th>바로 앞 상담사 말</th><th>고객 말</th>{mh}</tr></thead><tbody>{"".join(rows)}</tbody></table>'


def report_css() -> str:
    """감정 분석 화면과 판도라 채점 리포트가 함께 쓰는 화면 스타일."""
    colors = {
    "anger": ("#fdecea", "#b71c1c", "#3b1f1f", "#ff8a80"),
    "anxiety": ("#fff4e0", "#8a5300", "#3a2c12", "#ffc66d"),
    "sad": ("#e8eefc", "#1f3f8a", "#1c2540", "#9db7ff"),
    "positive": ("#e8f5e9", "#1b5e20", "#1f3322", "#a5d6a7"),
    "neutral": ("#f0f0f2", "#555", "#2c2c2e", "#bbb"),
    }
    light = "".join(f".g-{k} {{ background:{bg}; color:{fg}; }}" for k, (bg, fg, _, _) in colors.items())
    dark = "".join(f".g-{k} {{ background:{bg}; color:{fg}; }}" for k, (_, _, bg, fg) in colors.items())
    return (
        """:root { color-scheme: light dark; --fg:#1d1d1f; --bg:#fff; --muted:#86868b; --line:#e5e5ea; }
@media (prefers-color-scheme: dark) { :root { --fg:#f5f5f7; --bg:#1c1c1e; --muted:#98989d; --line:#38383a; } }
body { font-family: -apple-system, "Apple SD Gothic Neo", sans-serif; color:var(--fg); background:var(--bg); margin:24px; line-height:1.5; }
h1 { font-size:20px; margin:0 0 4px; } h2 { font-size:17px; margin:40px 0 4px; padding-top:16px; border-top:2px solid var(--line); }
h3 { font-size:13px; color:var(--muted); font-weight:600; margin:16px 0 6px; }
.note { color:var(--muted); font-size:13px; max-width:960px; }
table { border-collapse:collapse; font-size:13px; }
th, td { border-bottom:1px solid var(--line); padding:6px; text-align:left; vertical-align:top; }
th { font-weight:600; color:var(--muted); font-size:12px; }
table.models td { font-size:12px; }
table.flow td { text-align:center; font-size:12px; min-width:76px; border:2px solid var(--bg); border-radius:6px; }
table.flow .emo { font-size:18px; } table.flow .p { opacity:.7; }
table.flow th.mname { white-space:nowrap; text-align:right; } td.ref, th.ref { color:var(--muted); font-size:12px; text-align:center; }
table.detail { width:100%; } td.learner { width:20%; } td.customer { width:26%; }
table.sent { margin-top:4px; font-size:12px; } table.sent td { padding:3px 4px; }
.muted { color:var(--muted); }
.chip { display:inline-block; padding:1px 6px; border-radius:10px; margin:1px 0; font-size:12px; white-space:nowrap; }
.chip.weak { opacity:.5; }
details { margin-top:4px; } summary { cursor:pointer; color:var(--muted); font-size:12px; }
"""
        + light
        + """
@media (prefers-color-scheme: dark) { """
        + dark
        + """ }
:root { --c1:#257de0; --c2:#f47230; --c3:#00b894; --c4:#f2a600; --c5:#ee7fac; --ref:#8e8e93; }
@media (prefers-color-scheme: dark) { :root { --c1:#338ced; --c2:#e76624; --c3:#00a888; --c4:#d28e05; --c5:#e24d8b; --ref:#98989d; } }
:root { --up:#c62828; --down:#2e7d32; }
@media (prefers-color-scheme: dark) { :root { --up:#ff6b6b; --down:#5fbf6a; } }
svg.tchart { width:100%; max-width:900px; height:auto; overflow:visible; display:block; }
.grid { stroke:var(--line); stroke-width:1; } .zero { stroke:var(--muted); stroke-width:1; opacity:.6; }
.ax { fill:var(--muted); font-size:11px; }
.tpline { stroke:var(--muted); stroke-width:1; stroke-dasharray:2 3; opacity:.6; }
.tpbadge.up { fill:var(--up); } .tpbadge.down { fill:var(--down); }
.tpnum { fill:#fff; font-size:11px; font-weight:700; }
.tps { display:grid; grid-template-columns:repeat(auto-fill, minmax(320px, 1fr)); gap:12px; max-width:1100px; }
.tp { border:1px solid var(--line); border-left:4px solid; border-radius:8px; padding:10px 12px; font-size:13px; }
.tp.up { border-left-color:var(--up); } .tp.down { border-left-color:var(--down); }
.tphead { font-weight:700; margin-bottom:6px; } .tp.up .tphead { color:var(--up); } .tp.down .tphead { color:var(--down); }
.tphead .badge { margin-right:6px; }
.say { margin:4px 0; } .say .who { display:inline-block; min-width:76px; color:var(--muted); font-size:12px; }
.labels { margin-top:6px; font-size:12px; color:var(--muted); }
details.more { margin-top:16px; } details.more > summary { font-size:13px; }
.legend { position:sticky; top:0; z-index:1; background:var(--bg); padding:8px 0; border-bottom:1px solid var(--line); }
.legend label { cursor:pointer; white-space:nowrap; } .legend input { margin:0 4px 0 0; vertical-align:middle; }
.ln { fill:none; stroke-width:2; stroke-linejoin:round; stroke-linecap:round; }
.ln.ref { stroke-dasharray:4 4; }
.dot { stroke:var(--bg); stroke-width:2; } .hit { fill:transparent; cursor:default; }
.pt:hover .dot { r:6; }
.ln.c1 { stroke:var(--c1); } .dot.c1, .sw.c1 { fill:var(--c1); background:var(--c1); }
.ln.c2 { stroke:var(--c2); } .dot.c2, .sw.c2 { fill:var(--c2); background:var(--c2); }
.ln.c3 { stroke:var(--c3); } .dot.c3, .sw.c3 { fill:var(--c3); background:var(--c3); }
.ln.c4 { stroke:var(--c4); } .dot.c4, .sw.c4 { fill:var(--c4); background:var(--c4); }
.ln.c5 { stroke:var(--c5); } .dot.c5, .sw.c5 { fill:var(--c5); background:var(--c5); }
.ln.ref { stroke:var(--ref); } .dot.ref { fill:var(--ref); }
.sw.ref { background:repeating-linear-gradient(90deg, var(--ref) 0 4px, transparent 4px 7px); height:2px !important; }
.legend { display:flex; flex-wrap:wrap; gap:4px 16px; font-size:12px; color:var(--fg); margin:4px 0 8px; }
.legend .sw { display:inline-block; width:14px; height:4px; border-radius:2px; margin-right:6px; vertical-align:middle; }
"""
    )


def render_html(models: Models, results: list[dict], created: datetime) -> str:
    model_rows = "".join(
        f"<tr><td>{esc(m['short'])}</td><td>{esc(m['repo'])}</td><td>{len(m['label_names'])}개</td><td>{esc(m['about'])}</td></tr>"
        for m in models.loaded
    )
    legend = " ".join(f'<span class="chip g-{k}">{e} {esc(n)}</span>' for k, (e, n) in GROUPS.items())
    sections = []
    for c in results:
        tps = turning_points(models, c["turns"])
        sections.append(
            f'<section><h2>{esc(c["title"])}</h2>'
            f'<h3>감정 온도 (위 = 화남, 아래 = 누그러짐 · 점에 마우스를 올리면 값이 보여요)</h3>{temp_chart(models, c["turns"], tps)}'
            f'<h3>감정이 크게 바뀐 지점: 상담사가 무슨 말을 했나</h3>{tp_cards(models, c["turns"], tps)}'
            f'<h3>대사별 감정 판단 (모델 칸은 위쪽 체크박스로 켜고 끌 수 있어요)</h3>{detail_table(models, c)}</section>'
        )
    sections = "".join(sections)
    return f"""<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>판도라 감정 분석 · 모델 비교</title>
<style>
{report_css()}
</style></head><body>
<h1>판도라 감정 분석 · 모델 {len(models.loaded)}개 비교</h1>
<p class="note">{created:%Y-%m-%d %H:%M} (한국 시간) · 고객 발화마다 한국어 감정 모델로 감정을 뽑았습니다. 모델마다 감정 이름이 달라 공통 5묶음 색으로 칠했습니다.<br>
{legend}<br>
44감정 모델은 여러 감정을 동시에 매기며, 50% 미만은 흐리게 표시합니다. 나머지는 하나를 고르는 모델입니다. 60감정·6감정 모델에는 '중립'이 없습니다.<br>
'참고: 실습 중 감정'은 페르소나온이 실습 중 GPT로 매긴 값(0 차분 ~ 4 매우 화남)으로 비교용입니다.</p>
<p class="note">감정 온도 = 불만·분노 점수 − 긍정·안심 점수 (+1 화남 ~ 0 평범 ~ −1 누그러짐). 불안·걱정은 온도에 넣지 않습니다.<br>
①② 전환점: {", ".join(esc(m["short"]) for m in models.loaded if m["key"] in main_keys(models))} 평균 온도가 직전 고객 발화보다 {TURN_THRESHOLD} 넘게 바뀐 곳입니다.</p>
<details><summary>모델 정보</summary><table class="models"><thead><tr><th>이름</th><th>모델</th><th>감정 수</th><th>특징</th></tr></thead><tbody>{model_rows}</tbody></table></details>
{global_legend(models)}
{sections}
<script>
// 쉬운 설명: 위쪽 체크박스로 그래프에 보일 모델을 켜고 끕니다.
document.querySelectorAll('.legend input').forEach(function (cb) {{
  function apply() {{ document.querySelectorAll('.series.' + cb.dataset.k).forEach(function (g) {{ g.style.display = cb.checked ? '' : 'none'; }}); }}
  cb.addEventListener('change', apply); apply();
}});
</script>
</body></html>"""


def main() -> None:
    ap = argparse.ArgumentParser(description="판도라 감정 분석 시험 도구")
    ap.add_argument("--text", action="append", help="분석할 문장 (여러 번 쓸 수 있음)")
    ap.add_argument("--file", help="대화 JSON 파일: [{seq, role, content}] 또는 {title, lines}")
    ap.add_argument("--recent", type=int, help="DB의 최근 텍스트 연습 대화 N개")
    ap.add_argument("--models", help=f"쓸 모델만 쉼표로 (기본: 전부) 예: {','.join(m['key'] for m in MODELS)}")
    args = ap.parse_args()
    if not (args.text or args.file or args.recent):
        ap.print_help()
        return

    models = Models(args.models.split(",") if args.models else None)
    if args.text:
        for text, r in zip(args.text, models.analyze(args.text)):
            print_text_result(models, text, r)
        if not (args.file or args.recent):
            return

    convs = load_file(args.file) if args.file else load_recent(args.recent)
    if not convs:
        raise SystemExit("분석할 대화가 없습니다.")
    results = []
    for c in convs:
        print(f"분석 중: {c['title']} ({len(c['lines'])}줄)", file=sys.stderr)
        results.append(analyze_conversation(models, c))

    created = datetime.now(KST)
    out = ROOT / "pandora-local" / "emotion" / created.strftime("%Y%m%d-%H%M%S")
    out.mkdir(parents=True, exist_ok=True)
    meta = {"created": created.isoformat(), "models": [{k: m[k] for k in ("key", "repo", "short", "about")} for m in models.loaded]}
    (out / "result.json").write_text(json.dumps({**meta, "conversations": results}, ensure_ascii=False, indent=2), encoding="utf-8")
    (out / "report.html").write_text(render_html(models, results, created), encoding="utf-8")
    print(f"\n완료: {out / 'report.html'}")


if __name__ == "__main__":
    main()
