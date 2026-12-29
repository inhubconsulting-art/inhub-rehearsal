# ===== 쉬운 설명 =====
# 무엇: 판도라 관리 페이지(노트북용). 브라우저에서
#       ① 채점 모델·감정 분석 모델·채점할 고객사(정식 엑셀이 있는 고객사만)를 고르고
#       ② 고객사마다 평가표 엑셀 1개(평가 기준 + 판정 예시)를 올리거나 바꾸고, 검사 결과·AI에게 보내는 글을 보고
#       ③ 버튼으로 채점(evaluate.py)을 시험해 리포트를 열 수 있습니다.
#       ▶ 연습 상담을 채점해 웹 리포트 화면(DB)에 올립니다. '자동 채점'을 켜 두면 새로 끝난 연습 상담을 알아서 채점합니다.
# 언제: 판도라 설정을 바꾸거나 고객사 평가표를 올리거나 채점을 시험할 때. 실행 (저장소 맨 위 폴더에서):
#       scripts/pandora/.venv/bin/python scripts/pandora/admin.py
#       → 브라우저에서 http://localhost:8765
# 리뷰 포인트:
#   - 이 노트북에서만 열립니다(127.0.0.1). 로그인이 없으므로 외부에 열지 마세요.
#   - 설정은 pandora-local/settings.json, 고객사 평가표는 pandora-local/clients/<고객사>/평가표.xlsx 에 저장합니다.
#     (2026-12-23 사용자 결정: 고객사마다 PINO 형식 엑셀 1개. 예전 md 평가표·공통 예시·고객사 예시 화면은 삭제)
#   - 엑셀은 화면에서 고칠 수 없습니다(읽기 전용 미리보기). 엑셀을 고친 뒤 [엑셀 바꾸기]로 다시 올리면 검사 후 바꾸고,
#     예전 엑셀은 pandora-local/backups/ 에 남깁니다. 검사 규칙은 xlsx_rubric.py.
#   - 평가표_초안.xlsx 는 확인 전 초안이라 채점에 쓰지 않습니다(목록에는 보이지만 '채점할 고객사'로는 고를 수 없음).
#   - 삭제는 완전히 지우지 않고 pandora-local/backups/삭제됨/ 으로 옮깁니다(되살리려면 그 폴더에서 clients/ 로 다시 옮기면 됨).
#     지금 '채점할 고객사'인 고객사는 삭제를 막습니다.
#   - 나중에 웹 관리자(DB)로 옮기면 이 페이지는 없어지고, 설정 모양(칸 이름)은 그대로 DB 표로 갑니다.
#   - (2026-12-29) 리더십(원온원 코칭) 평가표 엑셀도 올릴 수 있습니다. '원온원 평가표' 시트가 있으면 리더십 엑셀로 보고
#     leadership/coaching_rubric.py 로 검사합니다. ① 설정의 '리더십 채점 고객사'로 고른 엑셀은 리더십 시나리오 상담 채점에 쓰고,
#     '채점할 고객사'(CS)로는 고를 수 없습니다.
# =====================
from __future__ import annotations

import base64
import binascii
import json
import re
import shutil
import signal
import subprocess
import sys
import threading
import urllib.parse
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import evaluate as ev  # noqa: E402  (설정 읽기/쓰기·경로를 채점 도구와 함께 씀)

sys.path.insert(0, str(Path(__file__).resolve().parent / "leadership"))
import coaching_rubric as cr  # noqa: E402  (리더십 평가표 엑셀 검사, 2026-12-29)


def is_coaching(name: str) -> bool:
    """이 고객사 엑셀이 리더십(원온원 코칭) 평가표인지."""
    return ev.has_excel(name) and cr.is_coaching_workbook(ev.client_xlsx(name))


def check_any_excel(path: Path) -> dict:
    """엑셀 검사: 리더십 엑셀이면 리더십 검사, 아니면 CS 검사(예전 그대로)."""
    return cr.load_coaching_rubric(path) if cr.is_coaching_workbook(path) else ev.xr.load_excel_rubric(path)

HOST, PORT = "127.0.0.1", 8765
REPORTS_DIR = ev.LOCAL / "reports"
BACKUP_DIR = ev.LOCAL / "backups"
PYTHON = sys.executable
EVALUATE = Path(__file__).resolve().parent / "evaluate.py"
# 쉬운 설명: 채점 모델 목록에 기본으로 보여 줄 이름. 그 밖의 모델은 직접 입력합니다.
KNOWN_EVAL_MODELS = [ev.DEFAULT_MODEL]
# 쉬운 설명: 고객사 이름에 쓸 수 있는 글자 (한글·영문·숫자·띄어쓰기·-·_). 파일 경로 장난을 막습니다.
NAME_RE = re.compile(r"^[0-9A-Za-z가-힣 _\-]{1,40}$")
# 쉬운 설명: 엑셀 올리기 크기 한도 (대표님 평가표는 약 0.1MB)
MAX_XLSX_BYTES = 20 * 1024 * 1024

# ---------- 채점 실행 (한 번에 하나) ----------
job_lock = threading.Lock()
job = {"running": False, "log": [], "report": None, "started": None, "ok": None}


NOISE = ("Loading weights", "Warning", "it/s]")


def run_job(args: list[str]) -> None:
    proc = subprocess.Popen(
        [PYTHON, "-u", str(EVALUATE), *args],
        cwd=str(ev.emo.ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    assert proc.stdout
    for line in proc.stdout:
        line = line.rstrip()
        # 모델 불러오기 진행 막대 같은 잡음은 숨김
        if not line or any(n in line for n in NOISE):
            continue
        job["log"].append(line)
        m = re.search(r"완료: (.+report\.html)", line)
        if m:
            job["report"] = Path(m.group(1)).parent.name
    proc.wait()
    job["ok"] = proc.returncode == 0
    if not job["ok"]:
        job["log"].append(f"※ 채점이 실패했습니다 (종료 코드 {proc.returncode}). 위 메시지를 확인하세요.")
    job["running"] = False


# ---------- 자동 채점 (evaluate.py --watch 를 켜 두기) ----------
watcher = {"proc": None, "log": []}


def watcher_running() -> bool:
    p = watcher["proc"]
    return p is not None and p.poll() is None


def _read_watcher(proc: subprocess.Popen) -> None:
    assert proc.stdout
    for line in proc.stdout:
        line = line.rstrip()
        if line and not any(n in line for n in NOISE):
            watcher["log"] = (watcher["log"] + [line])[-200:]
    watcher["log"].append(f"[{datetime.now():%H:%M:%S}] 자동 채점이 멈췄습니다.")


def start_watcher() -> None:
    if watcher_running():
        return
    proc = subprocess.Popen(
        [PYTHON, "-u", str(EVALUATE), "--watch"],
        cwd=str(ev.emo.ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    watcher.update(proc=proc, log=[f"[{datetime.now():%H:%M:%S}] 자동 채점 켜는 중… (감정 모델을 불러오느라 10~20초 걸려요)"])
    threading.Thread(target=_read_watcher, args=(proc,), daemon=True).start()


def stop_watcher() -> None:
    if watcher_running():
        watcher["proc"].terminate()


# ---------- 고객사 (평가표 엑셀) ----------
def client_rows() -> list[dict]:
    """고객사 목록 + 엑셀·초안이 있는지 (목록 표시용)."""
    return [
        {"name": c, "excel": ev.has_excel(c), "coaching": is_coaching(c), "draft": (ev.CLIENTS_DIR / c / ev.DRAFT_XLSX).exists()}
        for c in ev.list_clients()
    ]


def backup_file(path: Path, label: str) -> Path | None:
    """바꾸기 전에 원래 엑셀을 backups/ 에 그대로 복사."""
    if not path.exists():
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    out = BACKUP_DIR / f"{label}-{datetime.now():%Y%m%d-%H%M%S}{path.suffix}"
    shutil.copy2(path, out)
    return out


def excel_check(path: Path) -> dict:
    """엑셀 평가표 검사 결과 (관리 페이지 표시용): 항목·가감점·잠정 점수·문제·AI에게 보내는 글."""
    x = check_any_excel(path)
    return {
        "coaching": x.get("format") == "coaching",
        "items": [{"name": n, "levels": lv} for n, lv in x.get("allItems", [])],
        "adjustments": x.get("adjustments", []),
        "provisional": x.get("provisional", {}),
        "satisfaction": bool(x.get("satisfaction")),
        "sheets": x.get("sheets", []),
        "errors": x["errors"],
        "warnings": x["warnings"],
        "chars": len(x.get("text") or "") + len(x.get("examples") or ""),
        "text": x.get("text") or "",
        "examples": x.get("examples") or "",
    }


def move_to_trash(path: Path, label: str) -> Path:
    """삭제 = backups/삭제됨/ 으로 옮기기 (실수해도 되살릴 수 있게)."""
    trash = BACKUP_DIR / "삭제됨"
    trash.mkdir(parents=True, exist_ok=True)
    dest = trash / f"{label}-{datetime.now():%Y%m%d-%H%M%S}{path.suffix}"
    shutil.move(str(path), str(dest))
    return dest


def save_settings_keep(**changes) -> dict:
    """설정 일부만 바꿔 저장 (나머지 칸은 그대로)."""
    return ev.save_settings({**ev.load_settings(), **changes})


def list_reports() -> list[dict]:
    if not REPORTS_DIR.exists():
        return []
    out = []
    for d in sorted(REPORTS_DIR.iterdir(), reverse=True)[:15]:
        if (d / "report.html").exists():
            meta = {}
            try:
                data = json.loads((d / "result.json").read_text(encoding="utf-8"))
                meta = {"model": data.get("model"), "count": len(data.get("conversations", []))}
            except (ValueError, OSError):
                pass
            out.append({"id": d.name, **meta})
    return out


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *a):  # 터미널을 조용하게
        pass

    # --- 응답 도우미 ---
    def send(self, code: int, body: bytes, ctype: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, data, code: int = 200) -> None:
        self.send(code, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

    def read_json(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n).decode("utf-8") or "{}")

    def same_origin(self) -> bool:
        # 다른 웹사이트가 이 페이지로 몰래 요청을 보내지 못하게 막음
        origin = self.headers.get("Origin")
        return origin is None or origin in (f"http://{HOST}:{PORT}", f"http://localhost:{PORT}")

    # --- GET ---
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/":
            return self.send(200, PAGE.encode("utf-8"), "text/html; charset=utf-8")
        if u.path == "/api/state":
            return self.send_json(
                {
                    "settings": ev.load_settings(),
                    "knownEvalModels": KNOWN_EVAL_MODELS,
                    "emotionModels": [{"key": m["key"], "short": m["short"], "about": m["about"]} for m in ev.emo.MODELS],
                    "clients": client_rows(),
                    "reports": list_reports(),
                    "job": job,
                    "watcher": {"running": watcher_running(), "log": watcher["log"][-60:]},
                }
            )
        if u.path == "/api/sessions":
            try:
                return self.send_json({"sessions": ev.list_sessions(12)})
            except (Exception, SystemExit) as e:
                return self.send_json({"error": f"상담 목록을 읽지 못했습니다: {e}"}, 500)
        if u.path == "/api/client":
            # 쉬운 설명: 고객사 하나 — 엑셀 검사 결과와 AI에게 보내는 글(평가 기준 시트 / 판정 예시 시트). 엑셀이 없으면 초안 검사 결과
            name = (q.get("name") or [""])[0]
            if name not in ev.list_clients():
                return self.send_json({"error": "없는 고객사입니다."}, 404)
            settings = ev.load_settings()
            draft = ev.CLIENTS_DIR / name / ev.DRAFT_XLSX
            path = ev.client_xlsx(name) if ev.has_excel(name) else (draft if draft.exists() else None)
            return self.send_json(
                {
                    "name": name,
                    "excel": ev.has_excel(name),
                    "draft": draft.exists(),
                    "checked": "평가표" if ev.has_excel(name) else ("초안" if path else None),
                    "check": excel_check(path) if path else None,
                    "isDefault": settings["defaultClient"] == name or settings.get("leadershipClient") == name,
                }
            )
        if u.path == "/api/client-xlsx":
            # 쉬운 설명: 고객사 엑셀(또는 초안) 원본 내려받기
            name, kind = (q.get("name") or [""])[0], (q.get("kind") or ["평가표"])[0]
            if name not in ev.list_clients() or kind not in ("평가표", "초안"):
                return self.send_json({"error": "없는 고객사입니다."}, 404)
            path = ev.CLIENTS_DIR / name / (ev.RUBRIC_XLSX if kind == "평가표" else ev.DRAFT_XLSX)
            if not path.exists():
                return self.send_json({"error": "엑셀이 없습니다."}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(f"{name}_{path.name}"))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(path.read_bytes())
            return
        m = re.match(r"^/reports/([0-9\-]+)/report\.html$", u.path)
        if m:
            path = REPORTS_DIR / m.group(1) / "report.html"
            if path.exists():
                return self.send(200, path.read_bytes(), "text/html; charset=utf-8")
        return self.send_json({"error": "없는 주소"}, 404)

    # --- POST ---
    def do_POST(self):
        if not self.same_origin():
            return self.send_json({"error": "허용되지 않은 요청"}, 403)
        u = urllib.parse.urlparse(self.path)
        try:
            body = self.read_json()
        except ValueError:
            return self.send_json({"error": "요청 형식 오류"}, 400)

        if u.path == "/api/settings":
            model = str(body.get("evalModel", "")).strip()
            if model and not re.match(r"^[0-9A-Za-z.\-_:]{1,60}$", model):
                return self.send_json({"error": "채점 모델 이름에 쓸 수 없는 글자가 있습니다."}, 400)
            valid = {m["key"] for m in ev.emo.MODELS}
            emo_keys = [k for k in body.get("emotionModels", []) if k in valid]
            if not emo_keys:
                return self.send_json({"error": "감정 분석 모델을 하나 이상 골라 주세요."}, 400)
            client = str(body.get("defaultClient", "")).strip()
            if not ev.has_excel(client):
                return self.send_json({"error": "채점할 고객사를 골라 주세요(평가표 엑셀이 있는 고객사만 고를 수 있어요)."}, 400)
            if is_coaching(client):
                return self.send_json({"error": "리더십 평가표는 '채점할 고객사'(CS)로 고를 수 없어요. '리더십 채점 고객사'에서 골라 주세요."}, 400)
            lead_client = str(body.get("leadershipClient", "")).strip()
            if lead_client and not is_coaching(lead_client):
                return self.send_json({"error": "리더십 채점 고객사는 리더십(원온원 코칭) 평가표 엑셀이 있는 고객사만 고를 수 있어요."}, 400)
            reasoning = str(body.get("evalReasoning", "")).strip()
            if reasoning not in ("", "none", "low", "medium", "high"):
                return self.send_json({"error": "생각 깊이는 기본·none·low·medium·high 중에서 골라 주세요."}, 400)
            saved = save_settings_keep(
                evalModel=model,
                emotionModels=emo_keys,
                defaultClient=client,
                leadershipClient=lead_client,
                pseudonymize=bool(body.get("pseudonymize", True)),
                evalReasoning=reasoning,
            )
            return self.send_json({"ok": True, "settings": saved})

        if u.path == "/api/client-xlsx":
            # 쉬운 설명: 고객사 평가표 엑셀 올리기 (새 고객사 또는 바꾸기). 검사를 통과해야 저장하고, 바꿀 때는 예전 엑셀을 backups/ 에 남김
            name = str(body.get("name", "")).strip()
            if not NAME_RE.match(name):
                return self.send_json({"error": "고객사 이름은 한글·영문·숫자·띄어쓰기·-·_ 로 40자 이내여야 합니다."}, 400)
            try:
                data = base64.b64decode(str(body.get("data", "")), validate=True)
            except (ValueError, binascii.Error):
                return self.send_json({"error": "파일을 읽지 못했습니다."}, 400)
            if not data or len(data) > MAX_XLSX_BYTES:
                return self.send_json({"error": "엑셀 파일이 비어 있거나 너무 큽니다(20MB 이하)."}, 400)
            BACKUP_DIR.mkdir(parents=True, exist_ok=True)
            tmp = BACKUP_DIR / f"_upload-{datetime.now():%Y%m%d-%H%M%S}.xlsx"
            tmp.write_bytes(data)
            try:
                chk = check_any_excel(tmp)
                if chk["errors"]:
                    return self.send_json({"error": "엑셀 평가표를 확인해 주세요: " + " / ".join(chk["errors"])}, 400)
                existed = ev.has_excel(name)
                dest = ev.client_xlsx(name)
                dest.parent.mkdir(parents=True, exist_ok=True)
                saved_backup = backup_file(dest, f"{name}-평가표")
                shutil.copy2(tmp, dest)
            finally:
                tmp.unlink(missing_ok=True)
            return self.send_json(
                {
                    "ok": True,
                    "clients": client_rows(),
                    "replaced": existed,
                    "backup": str(saved_backup.relative_to(ev.LOCAL)) if saved_backup else None,
                    "items": len(chk["allItems"]),
                    "adjustments": len(chk["adjustments"]),
                    "warnings": chk["warnings"],
                }
            )

        if u.path == "/api/client-delete":
            # 쉬운 설명: 고객사 삭제 = 고객사 폴더(엑셀·초안)를 backups/삭제됨/ 으로 옮김. 지금 채점할 고객사는 막음
            name = str(body.get("name", "")).strip()
            if name not in ev.list_clients():
                return self.send_json({"error": "없는 고객사입니다."}, 404)
            settings = ev.load_settings()
            if settings["defaultClient"] == name or settings.get("leadershipClient") == name:
                return self.send_json({"error": "지금 채점할 고객사라서 지울 수 없어요. ① 설정에서 채점할 고객사를 먼저 바꿔 주세요."}, 400)
            dest = move_to_trash(ev.CLIENTS_DIR / name, f"고객사-{name}")
            return self.send_json({"ok": True, "clients": client_rows(), "movedTo": str(dest.relative_to(ev.LOCAL))})

        if u.path == "/api/run":
            with job_lock:
                if job["running"]:
                    return self.send_json({"error": "이미 채점 중입니다."}, 409)
                recent = int(body.get("recent") or 3)
                if not 1 <= recent <= 10:
                    return self.send_json({"error": "대화 수는 1~10개입니다."}, 400)
                fewshot = body.get("fewshot") if body.get("fewshot") in ("both", "on", "off") else "on"
                args = ["--recent", str(recent), "--fewshot", fewshot]
                client = str(body.get("client", "")).strip()
                if not ev.has_excel(client):
                    return self.send_json({"error": "평가표 엑셀이 있는 고객사를 골라 주세요."}, 400)
                args += ["--client", client]
                job.update(running=True, log=[f"[{datetime.now():%H:%M:%S}] 채점 시작: {' '.join(args)}"], report=None, ok=None, started=datetime.now().isoformat())
                threading.Thread(target=run_job, args=(args,), daemon=True).start()
            return self.send_json({"ok": True})

        if u.path == "/api/run-session":
            # 쉬운 설명: 상담 하나를 채점해 웹 리포트(DB)에 저장 (개인 연습·미리보기만, evaluate.py 가 다시 확인)
            sid = str(body.get("id", "")).strip()
            if not re.match(r"^[0-9a-fA-F\-]{36}$", sid):
                return self.send_json({"error": "상담 id 형식 오류"}, 400)
            with job_lock:
                if job["running"]:
                    return self.send_json({"error": "이미 채점 중입니다."}, 409)
                job.update(running=True, log=[f"[{datetime.now():%H:%M:%S}] 상담 채점 → 웹 리포트 저장: {sid}"], report=None, ok=None, started=datetime.now().isoformat())
                threading.Thread(target=run_job, args=(["--session", sid],), daemon=True).start()
            return self.send_json({"ok": True})

        if u.path == "/api/watch":
            if body.get("on"):
                start_watcher()
            else:
                stop_watcher()
            return self.send_json({"ok": True, "running": watcher_running()})

        return self.send_json({"error": "없는 주소"}, 404)


PAGE = r"""<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>판도라 관리</title>
<style>
:root { color-scheme: light dark; --fg:#1d1d1f; --bg:#fff; --card:#f7f7f9; --muted:#86868b; --line:#e5e5ea; --acc:#257de0; --ok:#2e7d32; --err:#c62828; }
@media (prefers-color-scheme: dark) { :root { --fg:#f5f5f7; --bg:#1c1c1e; --card:#2a2a2d; --muted:#98989d; --line:#38383a; --acc:#338ced; --ok:#5fbf6a; --err:#ff6b6b; } }
* { box-sizing:border-box; }
body { font-family:-apple-system,"Apple SD Gothic Neo",sans-serif; color:var(--fg); background:var(--bg); margin:0; line-height:1.5; }
header { display:flex; align-items:center; justify-content:space-between; padding:16px 24px; border-bottom:1px solid var(--line); position:sticky; top:0; background:var(--bg); z-index:2; }
h1 { font-size:18px; margin:0; } h2 { font-size:15px; margin:0 0 12px; }
main { max-width:1100px; margin:0 auto; padding:16px 24px 48px; display:grid; gap:16px; }
section { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px 20px; }
label.row { display:grid; grid-template-columns:110px 1fr; gap:12px; align-items:center; margin:8px 0; font-size:14px; }
input[type=text], select, textarea { font:inherit; color:inherit; background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:6px 10px; }
input[type=text], select { max-width:320px; width:100%; }
textarea { width:100%; min-height:420px; font-family:ui-monospace,Menlo,monospace; font-size:13px; line-height:1.55; }
button { font:inherit; font-size:14px; border-radius:8px; border:1px solid var(--line); background:var(--bg); color:var(--fg); padding:6px 14px; cursor:pointer; }
button.danger { color:var(--err); border-color:var(--err); }
button.primary { background:var(--acc); border-color:var(--acc); color:#fff; font-weight:600; }
button:disabled { opacity:.5; cursor:default; }
.muted { color:var(--muted); font-size:13px; }
.checks label { margin-right:16px; font-size:14px; }
.split { display:grid; grid-template-columns:200px 1fr; gap:16px; }
.list button { display:block; width:100%; text-align:left; margin-bottom:6px; }
.list button.on { border-color:var(--acc); color:var(--acc); font-weight:600; }
.bar { display:flex; gap:8px; justify-content:flex-end; margin-top:8px; align-items:center; }
.msg { font-size:13px; margin-right:auto; }
.msg.ok { color:var(--ok); } .msg.err { color:var(--err); }
pre.log { background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:10px; font-size:12.5px; max-height:220px; overflow:auto; white-space:pre-wrap; margin:8px 0; }
ul.reports { padding-left:18px; margin:6px 0; font-size:13px; }
details pre { white-space:pre-wrap; font-size:12.5px; background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:10px; max-height:360px; overflow:auto; }
.soon { color:var(--muted); font-size:13px; margin-left:12px; }
.tabs { display:flex; gap:8px; margin-bottom:8px; }
.tabs button.on { border-color:var(--acc); color:var(--acc); font-weight:600; }
table.sess { width:100%; border-collapse:collapse; font-size:13px; margin-top:10px; }
table.sess th, table.sess td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); }
table.sess th { color:var(--muted); font-weight:500; }
.tag { display:inline-block; font-size:12px; border-radius:6px; padding:1px 8px; border:1px solid var(--line); }
.tag.pd { border-color:var(--acc); color:var(--acc); font-weight:600; }
label.switch { font-size:14px; cursor:pointer; }
details.help { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:12px 20px; }
details.help > summary { font-size:15px; font-weight:600; cursor:pointer; }
details.help h3 { font-size:14px; margin:18px 0 6px; }
details.help p, details.help li, details.help td, details.help th { font-size:13.5px; }
details.help ol, details.help ul { padding-left:20px; margin:4px 0; }
details.help li { margin-bottom:4px; }
details.help table { border-collapse:collapse; width:100%; margin:6px 0; }
details.help th, details.help td { text-align:left; padding:6px 8px; border-bottom:1px solid var(--line); vertical-align:top; }
details.help th { color:var(--muted); font-weight:500; }
details.help code, details.help pre { font-family:ui-monospace,Menlo,monospace; font-size:12.5px; }
details.help pre { background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:8px 10px; margin:6px 0; white-space:pre; overflow:auto; }
details.help .step { font-weight:600; }
.warn { font-size:13px; border:1px solid #f2a600; background:rgba(242,166,0,.12); border-radius:8px; padding:8px 12px; margin-bottom:8px; }
</style></head><body>
<header><h1>판도라 관리</h1><span class="muted">이 노트북에서만 열리는 페이지예요 · 설정은 pandora-local/ 에 저장</span></header>
<main>

<details class="help" id="help">
  <summary>📖 사용법 · 새 고객사 추가하는 법</summary>

  <h3>이 페이지는 무엇인가요?</h3>
  <p>판도라(상담 채점 엔진)의 설정을 바꾸고, 고객사 평가표 엑셀을 올리고, 채점을 시험하는 곳이에요. 이 노트북에서만 열리고, 설정·엑셀은 <code>pandora-local/</code> 폴더에 저장돼요(GitHub에는 안 올라가요).</p>

  <h3>칸별 사용법</h3>
  <table>
    <tr><th style="width:150px">칸</th><th>할 수 있는 것</th></tr>
    <tr><td>▶ 연습 상담 → 웹 리포트</td><td><b>자동 채점</b>을 켜 두면 새로 끝난 연습 상담을 알아서 채점해 웹 리포트 화면에 올려요. 목록의 <b>판도라 채점 / 다시 채점</b> 버튼으로 상담 하나만 채점할 수도 있어요. 이 페이지를 끄면 자동 채점도 꺼져요.</td></tr>
    <tr><td>① 설정</td><td><b>채점 모델</b>, <b>감정 분석 모델</b>, <b>채점할 고객사</b>(자동 채점·상담 채점에 쓰는 고객사 · 정식 엑셀이 있는 고객사만), <b>생각 깊이</b>, <b>가명처리</b>를 고르고 <b>설정 저장</b>.
      가명처리를 켜면 감정 분석은 원문으로 하고, 채점 AI(OpenAI)에는 이름·번호 등을 [이름1]처럼 가린 대화만 보내요. DB의 대화 원문은 바뀌지 않아요.</td></tr>
    <tr><td>② 고객사 (평가표 엑셀)</td><td>고객사마다 <b>평가표 엑셀 1개</b>를 올려요. 엑셀 안에 평가 기준과 판정 예시(채점 예시)가 함께 들어 있어요. 검사 결과와 AI에게 보내는 글을 볼 수 있어요.</td></tr>
    <tr><td>③ 채점 실행</td><td>최근 연습 대화로 채점을 <b>시험</b>해요(웹 리포트·DB에는 저장 안 함). 고객사를 고르면 쓸 엑셀이 옆에 표시돼요.</td></tr>
  </table>

  <h3>평가표 엑셀 형식 (PINO 전화친절도 형식)</h3>
  <table>
    <tr><th style="width:190px">시트 이름</th><th>들어갈 내용</th><th style="width:70px">필수</th></tr>
    <tr><td><b>전화친절도_AI산출용</b></td><td>평가 항목·배점·점수별 판정 기준·가점·감점. 열 순서 A 구분 / B 평가항목 / C 배점 / D 점수별 판정 기준</td><td>✅</td></tr>
    <tr><td><b>판정 예시</b></td><td>표현·상황별 판정 사례 (AI 채점 예시로 써요)</td><td>✅</td></tr>
    <tr><td>신호어 사전</td><td>항목별 신호어·판정 조건·예외</td><td>선택</td></tr>
    <tr><td>정성적 만족도_판정절차</td><td>'통화 만족도' 항목이 있을 때 C1~C6 판정 절차</td><td>선택</td></tr>
  </table>
  <ul>
    <li><b>구분</b> 칸에는 <code>기본</code> / <code>가점</code> / <code>감점</code>만 써요. 이 세 가지가 적힌 줄만 읽어요.</li>
    <li><b>배점</b>은 숫자만 (가점은 양수, 감점은 음수). <b>기본 항목 합계는 100점</b>.</li>
    <li><b>점수별 판정 기준</b>은 셀 안에서 줄을 바꿔(Alt+Enter) 단계를 나누고, <b>각 줄 맨 앞에 'N점'</b>을 높은 점수부터.</li>
    <li>항목 이름·개수는 고객사마다 자유예요.</li>
    <li>녹음이 없어 음성으로만 판단할 항목은 첫 시트 아무 곳에 <code>○○은 7점을 잠정 적용</code>처럼 적으면 그 점수로 두고 '평가자 확인 필요'에 남겨요.</li>
    <li>감점 기준에 <code>음성으로 확인</code>이 있으면 녹음이 없는 지금은 그 감점을 적용하지 않아요.</li>
  </ul>

  <h3>새 고객사 추가하는 법 (예: ○○공단)</h3>
  <ol>
    <li><span class="step">엑셀 만들기</span> — 인허브 엑셀을 <b>엑셀 내려받기</b>로 받아 복사본을 만들고, 시트 이름은 그대로 두고 내용을 ○○공단 기준으로 바꿔요.</li>
    <li><span class="step">올리기</span> — ② 고객사에서 <b>+ 새 고객사 (엑셀 올리기)</b> → 이름 <code>○○공단</code> → 엑셀 선택. 검사에서 문제가 있으면 이유를 알려 주고 저장하지 않아요.</li>
    <li><span class="step">시험 채점</span> — ③ 채점 실행에서 고객사 <code>○○공단</code>을 고르고 <b>채점하기</b> → 리포트 확인.</li>
    <li><span class="step">연습 상담 자동 채점에 쓰기</span> — ① 설정에서 <b>채점할 고객사</b>를 <code>○○공단</code>으로 바꾸고 저장.
      연습 시나리오(AI 고객)는 웹 관리자 화면(<code>/admin/scenarios/new</code>)에서 따로 넣어요.</li>
  </ol>

  <h3>초안·삭제</h3>
  <ul>
    <li><b>초안</b>: 고객사 폴더에 <code>평가표_초안.xlsx</code>만 있으면 아직 확인 전이라 채점에 쓰지 않아요(채점할 고객사로 고를 수 없어요). 확정되면 초안을 내려받아 <b>엑셀 올리기</b>로 올리면 돼요.</li>
    <li><b>고객사 삭제</b>: 고객사 폴더가 <code>pandora-local/backups/삭제됨/</code>으로 옮겨져요. 되살리려면 그 폴더를 <code>pandora-local/clients/</code>로 옮기고 이름을 원래대로 바꾸면 돼요. 지금 채점할 고객사는 지울 수 없어요.</li>
  </ul>

  <h3>막히면</h3>
  <p>평가표 자료를 Claude에게 주면 이 형식의 엑셀 초안을 만들어 줄 수 있어요. 화면이 이상하면 캡처해서 보여 주세요.</p>
</details>

<section>
  <h2>▶ 연습 상담 → 웹 리포트 <span class="muted">(개인 연습·관리자 미리보기 상담만)</span></h2>
  <div class="bar" style="justify-content:flex-start;margin-top:0">
    <label class="switch"><input type="checkbox" id="watchToggle" onchange="toggleWatch()"> <b>자동 채점</b></label>
    <span class="msg" id="watchMsg"></span>
  </div>
  <div class="muted">켜 두면 10초마다 새로 끝난 연습 상담을 찾아 채점하고 웹 리포트 화면에 올려요(상담 1개에 약 20~40초). 이 페이지를 끄면 자동 채점도 꺼져요. 채점 모델·고객사는 아래 ①의 저장된 설정을 써요.</div>
  <pre class="log" id="watchLog" hidden></pre>
  <table class="sess"><thead><tr><th>시작</th><th>시나리오</th><th>방식</th><th>상태</th><th>웹 리포트</th><th></th></tr></thead><tbody id="sessRows"><tr><td colspan="6" class="muted">불러오는 중…</td></tr></tbody></table>
  <div class="bar"><span class="msg" id="sessMsg"></span><button onclick="loadSessions()">목록 새로고침</button></div>
</section>

<section>
  <h2>① 설정</h2>
  <label class="row">채점 모델
    <span><input type="text" id="evalModel" list="evalModels" placeholder="비우면 기본값">
    <datalist id="evalModels"></datalist>
    <span class="soon">Gemini — 준비 중</span></span>
  </label>
  <label class="row">감정 분석 <span class="checks" id="emoChecks"></span></label>
  <label class="row">채점할 고객사 <span><select id="defaultClient"></select> <span class="muted">이 고객사의 평가표 엑셀로 채점해요 (정식 엑셀이 있는 고객사만 보여요)</span></span></label>
  <label class="row">리더십 채점 고객사 <span><select id="leadershipClient"></select> <span class="muted">리더십(원온원 코칭) 시나리오 상담은 이 고객사의 리더십 평가표로 채점해요</span></span></label>
  <label class="row">생각 깊이 <span><select id="evalReasoning"><option value="">모델 기본값</option><option value="none">none</option><option value="low">low (추천)</option><option value="medium">medium</option><option value="high">high</option></select>
    <span class="muted">높일수록 점수가 덜 흔들리지만 느리고 비싸요 (12/22 시험: low 약 20초·흔들림 8점, high 약 2분 20초·3점)</span></span></label>
  <label class="row">가명처리 <span><label class="switch"><input type="checkbox" id="pseudonymize"> 채점 AI에 보내기 전에 이름·번호 등을 가리기</label> <span class="muted">(시험 단계 · '금식' 같은 말을 이름으로 착각할 수 있어요)</span></span></label>
  <div class="bar"><span class="msg" id="setMsg"></span><button class="primary" onclick="saveSettings()">설정 저장</button></div>
</section>

<section>
  <h2>② 고객사 <span class="muted">(고객사마다 평가표 엑셀 1개 = 평가 기준 + 판정 예시)</span></h2>
  <div class="split">
    <div class="list"><div id="clientList"></div>
      <button onclick="pickXlsx(null)">+ 새 고객사 (엑셀 올리기)</button>
      <input type="file" id="xlsxFile" accept=".xlsx" hidden onchange="uploadXlsx(this)"></div>
    <div>
      <div class="muted" id="clientTitle">왼쪽에서 고객사를 고르거나, 엑셀을 올려 새 고객사를 만드세요.</div>
      <div class="warn" id="xlsxWarn" hidden></div>
      <div class="tabs" id="tabs" hidden><button id="tab-text" onclick="showPart('text')">평가 기준 시트 (AI에게 보내는 글)</button><button id="tab-examples" onclick="showPart('examples')">판정 예시 시트 (채점 예시)</button></div>
      <textarea id="docText" readonly disabled></textarea>
      <div class="bar"><span class="msg" id="docMsg"></span>
        <a id="draftDown" hidden><button>초안 내려받기</button></a>
        <a id="xlsxDown" hidden><button>엑셀 내려받기</button></a>
        <button onclick="pickXlsx(currentClient)" id="xlsxReplace" disabled>엑셀 올리기·바꾸기</button>
        <button onclick="deleteClient()" id="delClientBtn" class="danger" disabled>고객사 삭제</button></div>
      <div class="muted">엑셀은 여기서 고칠 수 없어요 — 엑셀 파일을 고친 뒤 <b>엑셀 올리기·바꾸기</b>로 다시 올려 주세요. 예전 엑셀은 pandora-local/backups/ 에 남아요.</div>
    </div>
  </div>
</section>

<section>
  <h2>③ 채점 실행</h2>
  <label class="row">대화 <select id="runRecent"><option value="1">최근 연습 대화 1개</option><option value="3" selected>최근 연습 대화 3개</option><option value="5">최근 연습 대화 5개</option></select></label>
  <label class="row">고객사 <span><select id="runClient" onchange="showRunRubric()"></select> <span class="muted" id="runRubric"></span></span></label>
  <label class="row">판정 예시 <select id="runFewshot"><option value="on">있음</option><option value="both">있음 / 없음 비교</option><option value="off">없음</option></select></label>
  <div class="muted">채점 모델·감정 분석은 위 ①의 저장된 설정을 씁니다. '판정 예시 없음'은 엑셀의 판정 예시 시트를 빼고 채점해 효과를 비교하는 시험이에요. 대화 1개당 약 10~15초 걸려요.</div>
  <div class="bar"><span class="msg" id="runMsg"></span><button class="primary" id="runBtn" onclick="run()">▶ 채점하기</button></div>
  <pre class="log" id="log" hidden></pre>
  <div class="muted">지난 리포트</div><ul class="reports" id="reports"></ul>
</section>
</main>
<script>
let state = null, currentClient = null, current = null, currentPart = 'text', polling = null;
const $ = (id) => document.getElementById(id);
function flash(id, text, ok) { const el = $(id); el.textContent = text; el.className = 'msg ' + (ok ? 'ok' : 'err'); }
async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '오류');
  return data;
}
function hasExcel(name) { return state.clients.some((c) => c.name === name && c.excel); }
function fillSelect(sel, names, value, emptyLabel) {
  sel.innerHTML = '';
  if (emptyLabel) { const o = document.createElement('option'); o.value = ''; o.textContent = emptyLabel; sel.appendChild(o); }
  for (const c of names) { const op = document.createElement('option'); op.value = c; op.textContent = c; sel.appendChild(op); }
  sel.value = value || '';
}
function showRunRubric() {
  const c = $('runClient').value;
  $('runRubric').textContent = c ? '→ clients/' + c + '/평가표.xlsx' : '';
}
function renderClients() {
  const box = $('clientList'); box.innerHTML = '';
  if (!state.clients.length) box.innerHTML = '<div class="muted" style="margin-bottom:8px">아직 없어요</div>';
  for (const c of state.clients) {
    const b = document.createElement('button'); b.textContent = (c.excel ? '📊 ' : '📝 ') + c.name; if (c.name === currentClient) b.className = 'on';
    const sub = document.createElement('div'); sub.className = 'muted';
    sub.textContent = c.excel ? (c.coaching ? '리더십 평가표 엑셀' : '평가표 엑셀') : (c.draft ? '초안만 (채점에 안 씀)' : '엑셀 없음');
    if (c.name === state.settings.defaultClient || c.name === state.settings.leadershipClient) sub.textContent += ' · 채점 중';
    b.appendChild(sub); b.onclick = () => openClient(c.name); box.appendChild(b);
  }
  const names = state.clients.map((c) => c.name), withExcel = state.clients.filter((c) => c.excel && !c.coaching).map((c) => c.name);
  const coachingExcel = state.clients.filter((c) => c.excel && c.coaching).map((c) => c.name);
  // 쉬운 설명: 채점할 고객사·채점 실행 고객사는 정식 CS 엑셀이 있는 고객사 중에서만 고름 (초안만 있는 고객사, 리더십 엑셀은 안 보임)
  fillSelect($('defaultClient'), withExcel, state.settings.defaultClient);
  fillSelect($('leadershipClient'), coachingExcel, state.settings.leadershipClient, '(없음)');
  fillSelect($('runClient'), withExcel, withExcel.includes($('runClient').value) ? $('runClient').value : state.settings.defaultClient);
  showRunRubric();
}
function renderReports() {
  const ul = $('reports'); ul.innerHTML = '';
  for (const r of state.reports) {
    const li = document.createElement('li');
    const a = document.createElement('a'); a.href = '/reports/' + r.id + '/report.html'; a.target = '_blank';
    a.textContent = r.id.replace(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/, '$2/$3 $4:$5');
    li.appendChild(a); li.append(' · ' + (r.model || '-') + ' · 대화 ' + (r.count ?? '-') + '개'); ul.appendChild(li);
  }
  if (!state.reports.length) ul.innerHTML = '<li class="muted">없음</li>';
}
function renderJob() {
  const j = state.job, log = $('log');
  if (j.log.length) { log.hidden = false; log.textContent = j.log.join('\n'); log.scrollTop = log.scrollHeight; }
  $('runBtn').disabled = j.running;
  if (j.running) flash('runMsg', '채점 중…', true);
  else if (j.ok && j.report) { $('runMsg').innerHTML = '완료 · <a target="_blank" href="/reports/' + j.report + '/report.html">리포트 열기</a>'; $('runMsg').className = 'msg ok'; }
  else if (j.ok === false) flash('runMsg', '실패 — 아래 메시지를 확인하세요', false);
}
async function load() {
  state = await api('/api/state');
  $('evalModel').value = state.settings.evalModel;
  $('pseudonymize').checked = state.settings.pseudonymize !== false;
  $('evalReasoning').value = state.settings.evalReasoning || '';
  $('evalModels').innerHTML = state.knownEvalModels.map((m) => '<option value="' + m + '">').join('');
  $('emoChecks').innerHTML = state.emotionModels.map((m) =>
    '<label title="' + m.about + '"><input type="checkbox" value="' + m.key + '"' + (state.settings.emotionModels.includes(m.key) ? ' checked' : '') + '> ' + m.short + '</label>').join('');
  renderClients(); renderReports(); renderJob();
  if (state.job.running) startPolling();
}
function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
async function openClient(name) {
  try {
    const r = await api('/api/client?name=' + encodeURIComponent(name));
    currentClient = name; current = r;
    const c = r.check;
    let t = name + ' · ' + (r.excel ? 'clients/' + name + '/평가표.xlsx' : (r.draft ? '초안만 있음 (clients/' + name + '/평가표_초안.xlsx) · 확정 전이라 채점에 쓰지 않아요' : '엑셀 없음'));
    if (r.isDefault) t += ' · 지금 채점할 고객사';
    $('clientTitle').textContent = t;
    $('xlsxDown').hidden = !r.excel; $('xlsxDown').href = '/api/client-xlsx?name=' + encodeURIComponent(name) + '&kind=평가표';
    $('draftDown').hidden = !r.draft; $('draftDown').href = '/api/client-xlsx?name=' + encodeURIComponent(name) + '&kind=초안';
    $('xlsxReplace').disabled = false; $('delClientBtn').disabled = false;
    $('tabs').hidden = !c; $('xlsxWarn').hidden = !c;
    if (c) {
      const what = r.checked === '초안' ? '📝 <b>초안</b> 검사 결과 (아직 채점에 쓰지 않아요) · ' : '';
      $('xlsxWarn').innerHTML = what + (c.errors.length ? '⚠️ <b>문제:</b> ' + esc(c.errors.join(' / ')) + '<br>' : '✅ 검사 통과 · ')
        + '기본 ' + c.items.length + '항목(' + esc(c.items.map((i) => i.name + ' ' + i.levels.join('/')).join(', ')) + ')'
        + ' · 가점·감점 ' + c.adjustments.length + '개' + (c.adjustments.length ? '(' + esc(c.adjustments.map((a) => a.name + ' ' + (a.value > 0 ? '+' : '') + a.value + (a.voiceOnly ? ' · 음성 확인' : '')).join(', ')) + ')' : '')
        + '<br>📄 시트 ' + c.sheets.length + '개(' + esc(c.sheets.join(', ')) + ')를 원문 그대로 AI에게 보내요(약 ' + Math.round(c.chars / 1000) + '천 자).'
        + (Object.keys(c.provisional).length ? '<br>🎧 잠정 점수: ' + esc(Object.entries(c.provisional).map(([n, v]) => n + ' ' + v + '점').join(', ')) + ' (녹음 확인 전)' : '')
        + (c.satisfaction ? '<br>📞 통화 만족도는 C1~C6 판정으로 프로그램이 계산해요.' : '')
        + (c.warnings.length ? '<br>💡 참고: ' + esc(c.warnings.join(' / ')) : '');
    }
    $('docText').disabled = !c; showPart(currentPart);
    flash('docMsg', '', true); renderClients();
  } catch (e) { flash('docMsg', e.message, false); }
}
function showPart(part) {
  currentPart = part;
  $('tab-text').className = part === 'text' ? 'on' : ''; $('tab-examples').className = part === 'examples' ? 'on' : '';
  $('docText').value = current && current.check ? current.check[part] : '';
}
let xlsxTarget = null;
function pickXlsx(name) { xlsxTarget = name; $('xlsxFile').value = ''; $('xlsxFile').click(); }
async function uploadXlsx(input) {
  const f = input.files[0];
  if (!f) return;
  const guess = f.name.replace(/\.xlsx$/i, '').replace(/[^0-9A-Za-z가-힣 _\-]/g, '_').slice(0, 40);
  const name = xlsxTarget || prompt('고객사 이름 (같은 이름이 있으면 그 고객사의 엑셀을 바꿔요)', guess);
  if (!name) return;
  if (hasExcel(name.trim()) && !confirm("고객사 '" + name.trim() + "'의 평가표 엑셀을 '" + f.name + "'(으)로 바꿀까요?\n(예전 엑셀은 pandora-local/backups/ 에 남아요)")) return;
  try {
    flash('docMsg', '엑셀을 검사하는 중…', true);
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const r = await api('/api/client-xlsx', { name: name.trim(), data: btoa(bin) });
    state = await api('/api/state'); await openClient(name.trim());
    flash('docMsg', (r.replaced ? '엑셀을 바꿨어요' : '평가표 엑셀을 올렸어요') + ' · 기본 ' + r.items + '항목, 가점·감점 ' + r.adjustments + '개'
      + (r.backup ? ' · 예전 엑셀 백업: ' + r.backup : ''), true);
  } catch (e) { flash('docMsg', e.message, false); }
}
async function deleteClient() {
  if (!currentClient || !confirm("고객사 '" + currentClient + "'을(를) 삭제할까요?\n(고객사 폴더(엑셀·초안)가 pandora-local/backups/삭제됨/ 으로 옮겨져요. 거기서 되살릴 수 있어요)")) return;
  try {
    const r = await api('/api/client-delete', { name: currentClient });
    state.clients = r.clients; currentClient = null; current = null;
    $('docText').value = ''; $('docText').disabled = true; $('tabs').hidden = true; $('xlsxWarn').hidden = true;
    $('xlsxDown').hidden = true; $('draftDown').hidden = true; $('xlsxReplace').disabled = true; $('delClientBtn').disabled = true;
    $('clientTitle').textContent = '왼쪽에서 고객사를 고르거나, 엑셀을 올려 새 고객사를 만드세요.'; renderClients();
    flash('docMsg', '삭제했어요 · 옮긴 곳: ' + r.movedTo, true);
  } catch (e) { flash('docMsg', e.message, false); }
}
async function saveSettings() {
  try {
    const emotionModels = [...document.querySelectorAll('#emoChecks input:checked')].map((i) => i.value);
    const r = await api('/api/settings', { evalModel: $('evalModel').value.trim(), emotionModels, defaultClient: $('defaultClient').value, leadershipClient: $('leadershipClient').value, pseudonymize: $('pseudonymize').checked, evalReasoning: $('evalReasoning').value });
    state.settings = r.settings; flash('setMsg', '저장했어요', true); renderClients();
  } catch (e) { flash('setMsg', e.message, false); }
}
async function run() {
  try {
    await api('/api/run', { recent: Number($('runRecent').value), client: $('runClient').value, fewshot: $('runFewshot').value });
    startPolling();
  } catch (e) { flash('runMsg', e.message, false); }
}
function startPolling() {
  clearInterval(polling);
  polling = setInterval(async () => {
    state = await api('/api/state'); renderJob();
    if (!state.job.running) { clearInterval(polling); renderReports(); loadSessions(); }
  }, 1500);
}
// --- 연습 상담 → 웹 리포트 ---
const STATUS = { ended: '끝남 · 채점 대기', evaluating: '기존 채점 중', evaluated: '채점 완료', failed: '채점 안 됨' };
function td(text, cls) { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; return c; }
async function loadSessions() {
  try {
    const r = await api('/api/sessions'); const body = $('sessRows'); body.innerHTML = '';
    if (!r.sessions.length) body.innerHTML = '<tr><td colspan="6" class="muted">끝난 연습 상담이 없어요</td></tr>';
    for (const s of r.sessions) {
      const tr = document.createElement('tr');
      tr.append(td(s.started), td(s.title), td(s.mode === 'voice' ? '음성' : '텍스트'), td(STATUS[s.status] || s.status));
      const rep = document.createElement('td');
      const tag = document.createElement('span');
      tag.className = 'tag' + (s.pandora ? ' pd' : '');
      tag.textContent = s.pandora ? '판도라 ' + s.score + '점 ' + s.grade : (s.score != null ? '기존 채점 ' + s.score + '점' : '없음');
      rep.appendChild(tag); tr.appendChild(rep);
      const act = document.createElement('td'); const b = document.createElement('button');
      b.textContent = s.pandora ? '다시 채점' : '판도라 채점'; b.onclick = () => scoreSession(s.id, b);
      act.appendChild(b); tr.appendChild(act); body.appendChild(tr);
    }
    flash('sessMsg', '', true);
  } catch (e) { flash('sessMsg', e.message, false); }
}
async function scoreSession(id, btn) {
  try { btn.disabled = true; await api('/api/run-session', { id }); startPolling(); flash('sessMsg', '채점 중… 아래 ③의 기록에서 진행 상황을 볼 수 있어요', true); }
  catch (e) { btn.disabled = false; flash('sessMsg', e.message, false); }
}
function renderWatcher() {
  const w = state.watcher; $('watchToggle').checked = w.running;
  flash('watchMsg', w.running ? '켜짐 · 새 상담을 기다리는 중' : '꺼짐', w.running);
  const log = $('watchLog');
  if (w.log.length) { log.hidden = false; log.textContent = w.log.join('\n'); log.scrollTop = log.scrollHeight; }
}
async function toggleWatch() {
  try { await api('/api/watch', { on: $('watchToggle').checked }); state = await api('/api/state'); renderWatcher(); }
  catch (e) { flash('watchMsg', e.message, false); }
}
let lastLogLen = 0;
setInterval(async () => {
  if (!state || !state.watcher.running) return;
  state = await api('/api/state'); renderWatcher();
  if (state.watcher.log.length !== lastLogLen) { lastLogLen = state.watcher.log.length; loadSessions(); }
}, 3000);
load().then(() => { renderWatcher(); loadSessions(); });
</script></body></html>"""


def _on_term(*_):
    raise KeyboardInterrupt


def main() -> None:
    signal.signal(signal.SIGTERM, _on_term)  # 종료 신호를 받아도 자동 채점을 정리하고 끝냄
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"판도라 관리 페이지: http://localhost:{PORT}  (끄려면 Ctrl+C)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_watcher()  # 관리 페이지를 끄면 자동 채점도 함께 끔


if __name__ == "__main__":
    main()
