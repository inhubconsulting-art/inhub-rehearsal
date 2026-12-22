# ===== 쉬운 설명 =====
# 무엇: 판도라 관리 페이지(노트북용). 브라우저에서
#       ① 채점 모델·감정 분석 모델·기본 고객사·기본 평가표를 고르고 ② 고객사별 평가표 연결·few-shot 예시를 보고 고치고
#       ③ 평가표(항목·점수 단계·짝 예시)를 보고 고치거나 새로 만들고 ④ 버튼으로 채점(evaluate.py)을 돌려 리포트를 열 수 있습니다.
#       ⑤ 연습 상담을 채점해 웹 리포트 화면(DB)에 올립니다. '자동 채점'을 켜 두면 새로 끝난 연습 상담을 알아서 채점합니다.
# 언제: 판도라 설정을 바꾸거나 채점을 시험할 때. 실행 (저장소 맨 위 폴더에서):
#       scripts/pandora/.venv/bin/python scripts/pandora/admin.py
#       → 브라우저에서 http://localhost:8765
# 리뷰 포인트:
#   - 이 노트북에서만 열립니다(127.0.0.1). 로그인이 없으므로 외부에 열지 마세요.
#   - 설정은 pandora-local/settings.json, 고객사 예시는 pandora-local/fewshot/clients/<이름>.md 에 저장합니다.
#     평가표는 pandora-local/rubrics/<이름>/평가표.md + 예시.md. 저장할 때마다 이전 내용을 pandora-local/backups/ 에 남깁니다.
#     평가표의 항목 이름·점수 단계는 평가표.md 맨 아래 '채점 항목 표'에서 읽으므로 코드는 안 고쳐도 됩니다(저장할 때 표를 검사).
#     고객사 ↔ 평가표 연결은 settings.json 의 clientRubrics 에 저장합니다.
#     엑셀 평가표(rubrics/<이름>/평가표.xlsx)는 [엑셀 평가표 올리기]로 넣고, 화면에서는 읽기 전용(AI에게 보내는 글 미리보기·검사 결과)입니다.
#     엑셀을 고친 뒤 [엑셀 바꾸기]로 다시 올리면 검사 후 바꾸고, 예전 엑셀은 backups/ 에 남깁니다.
#   - 삭제는 완전히 지우지 않고 pandora-local/backups/삭제됨/ 으로 옮깁니다(되살리려면 그 폴더에서 다시 옮기면 됨).
#     고객사가 쓰고 있거나 기본 평가표인 평가표는 삭제를 막습니다.
#   - 나중에 웹 관리자(DB)로 옮기면 이 페이지는 없어지고, 설정 모양(칸 이름)은 그대로 DB 표로 갑니다.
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

HOST, PORT = "127.0.0.1", 8765
REPORTS_DIR = ev.LOCAL / "reports"
# 쉬운 설명: 평가표 폴더 안에서 화면으로 고칠 수 있는 두 파일 (저장 전 이전 내용을 BACKUP_DIR 에 자동 백업)
RUBRIC_PARTS = {"rubric": ev.RUBRIC_FILE, "examples": ev.EXAMPLES_FILE}
BACKUP_DIR = ev.LOCAL / "backups"
PYTHON = sys.executable
EVALUATE = Path(__file__).resolve().parent / "evaluate.py"
# 쉬운 설명: 채점 모델 목록에 기본으로 보여 줄 이름. 그 밖의 모델은 직접 입력합니다.
KNOWN_EVAL_MODELS = [ev.DEFAULT_MODEL]
# 쉬운 설명: 고객사 이름에 쓸 수 있는 글자 (한글·영문·숫자·띄어쓰기·-·_). 파일 경로 장난을 막습니다.
NAME_RE = re.compile(r"^[0-9A-Za-z가-힣 _\-]{1,40}$")

CLIENT_TEMPLATE = """# {name} 채점 예시 (고객사별)

이 고객사에만 적용되는 기준만 적습니다. 공통 예시(common.md)와 다르면 이 파일이 우선합니다.
자료에 없는 내용은 지어내지 말고 비워 둡니다.

## 고객사 정보
- 최초 인사 표준 멘트:
- 종료 인사 표준 멘트:
- 부서 연결 대표번호·연결 멘트:
- 기관 전용 용어 / 쓰면 안 되는 표현:

## [평가항목 이름] (점수 단계)
### ○점
- 고객:
- 상담사:
- 이유:
"""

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


def list_clients() -> list[str]:
    if not ev.CLIENTS_DIR.exists():
        return []
    return sorted(p.stem for p in ev.CLIENTS_DIR.glob("*.md") if not p.name.startswith("_"))


def backup(path: Path, label: str) -> Path | None:
    """저장 전에 이전 내용을 backups/ 에 남김."""
    if not path.exists():
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    out = BACKUP_DIR / f"{label}-{datetime.now():%Y%m%d-%H%M%S}.md"
    out.write_text(path.read_text(encoding="utf-8"), encoding="utf-8")
    return out


def backup_file(path: Path, label: str) -> Path | None:
    """(엑셀처럼 글이 아닌 파일) 바꾸기 전에 원래 파일을 backups/ 에 그대로 복사."""
    if not path.exists():
        return None
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    out = BACKUP_DIR / f"{label}-{datetime.now():%Y%m%d-%H%M%S}{path.suffix}"
    shutil.copy2(path, out)
    return out


# 쉬운 설명: 엑셀 평가표 올리기 크기 한도 (대표님 평가표는 약 0.1MB)
MAX_XLSX_BYTES = 20 * 1024 * 1024


def excel_check(name: str) -> dict:
    """엑셀 평가표 검사 결과 (관리 페이지 표시용): 항목·가감점·문제·AI에게 보내는 글 길이."""
    x = ev.xr.load_excel_rubric(ev.RUBRICS_DIR / name / ev.RUBRIC_XLSX)
    return {
        "items": [{"name": n, "levels": lv} for n, lv in x.get("allItems", [])],
        "adjustments": x.get("adjustments", []),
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
                    "clients": list_clients(),
                    "rubrics": ev.list_rubrics(),
                    "rubricFormats": {r: ev.rubric_format(r) for r in ev.list_rubrics()},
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
            name = (q.get("name") or [""])[0]
            if not NAME_RE.match(name):
                return self.send_json({"error": "고객사 이름이 올바르지 않습니다."}, 400)
            path = ev.CLIENTS_DIR / f"{name}.md"
            exists = path.exists()
            settings = ev.load_settings()
            return self.send_json(
                {
                    "name": name,
                    "exists": exists,
                    "content": path.read_text(encoding="utf-8") if exists else CLIENT_TEMPLATE.format(name=name),
                    "rubric": settings["clientRubrics"].get(name, ""),
                }
            )
        if u.path == "/api/rubric":
            name, part = (q.get("name") or [""])[0], (q.get("part") or ["rubric"])[0]
            if name not in ev.list_rubrics() or part not in RUBRIC_PARTS:
                return self.send_json({"error": "없는 평가표"}, 404)
            used_by = [c for c, r in ev.load_settings()["clientRubrics"].items() if r == name]
            if ev.rubric_format(name) == "excel":
                # 쉬운 설명: 엑셀 평가표는 읽기 전용 — AI에게 보내는 글(시트 원문)과 검사 결과를 보여 줌
                chk = excel_check(name)
                content = chk.pop("text") if part == "rubric" else chk["examples"]
                chk.pop("examples")
                return self.send_json({"name": name, "part": part, "format": "excel", "content": content, "usedBy": used_by, "check": chk})
            path = ev.RUBRICS_DIR / name / RUBRIC_PARTS[part]
            content = path.read_text(encoding="utf-8") if path.exists() else ""
            return self.send_json({"name": name, "part": part, "format": "md", "content": content, "usedBy": used_by})
        if u.path == "/api/rubric-xlsx":
            # 쉬운 설명: 엑셀 평가표 원본 내려받기
            name = (q.get("name") or [""])[0]
            path = ev.RUBRICS_DIR / name / ev.RUBRIC_XLSX
            if name not in ev.list_rubrics() or not path.exists():
                return self.send_json({"error": "엑셀 평가표가 없습니다."}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
            self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(f"{name}_평가표.xlsx"))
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
            if client and client not in list_clients():
                return self.send_json({"error": "없는 고객사입니다."}, 400)
            rubric = str(body.get("defaultRubric", "")).strip()
            if rubric not in ev.list_rubrics():
                return self.send_json({"error": "기본 평가표를 골라 주세요."}, 400)
            reasoning = str(body.get("evalReasoning", "")).strip()
            if reasoning not in ("", "none", "low", "medium", "high"):
                return self.send_json({"error": "생각 깊이는 기본·none·low·medium·high 중에서 골라 주세요."}, 400)
            saved = save_settings_keep(
                evalModel=model,
                emotionModels=emo_keys,
                defaultClient=client,
                defaultRubric=rubric,
                pseudonymize=bool(body.get("pseudonymize", True)),
                evalReasoning=reasoning,
            )
            return self.send_json({"ok": True, "settings": saved})

        if u.path == "/api/client":
            name = str(body.get("name", "")).strip()
            if not NAME_RE.match(name):
                return self.send_json({"error": "고객사 이름은 한글·영문·숫자·띄어쓰기·-·_ 로 40자 이내여야 합니다."}, 400)
            content = str(body.get("content", ""))
            rubric = str(body.get("rubric", "")).strip()
            if rubric and rubric not in ev.list_rubrics():
                return self.send_json({"error": "없는 평가표입니다."}, 400)
            ev.CLIENTS_DIR.mkdir(parents=True, exist_ok=True)
            (ev.CLIENTS_DIR / f"{name}.md").write_text(content, encoding="utf-8")
            # 쉬운 설명: 고객사 ↔ 평가표 연결 저장 (비우면 연결을 지워 기본 평가표를 씀)
            links = dict(ev.load_settings()["clientRubrics"])
            if rubric:
                links[name] = rubric
            else:
                links.pop(name, None)
            saved = save_settings_keep(clientRubrics=links)
            return self.send_json({"ok": True, "clients": list_clients(), "settings": saved})

        if u.path == "/api/rubric":
            # 쉬운 설명: 평가표·짝 예시 저장. 평가표는 '채점 항목 표'를 검사해 틀리면 저장하지 않음. 저장 전 이전 내용 백업
            name, part = str(body.get("name", "")), str(body.get("part", ""))
            if name not in ev.list_rubrics() or part not in RUBRIC_PARTS:
                return self.send_json({"error": "없는 평가표"}, 404)
            if ev.rubric_format(name) == "excel":
                return self.send_json({"error": "엑셀 평가표는 여기서 고칠 수 없어요. 엑셀 파일을 고친 뒤 [엑셀 올리기]로 바꿔 주세요."}, 400)
            content = str(body.get("content", ""))
            if part == "rubric" and not content.strip():
                return self.send_json({"error": "빈 내용은 저장할 수 없습니다."}, 400)
            warnings = []
            if part == "rubric":
                _, errors, warnings = ev.parse_items_block(content)
                if errors:
                    return self.send_json({"error": "채점 항목 표를 확인해 주세요: " + " / ".join(errors)}, 400)
            path = ev.RUBRICS_DIR / name / RUBRIC_PARTS[part]
            saved_backup = backup(path, f"{name}-{path.stem}")
            path.write_text(content, encoding="utf-8")
            return self.send_json(
                {"ok": True, "warnings": warnings, "backup": str(saved_backup.relative_to(ev.LOCAL)) if saved_backup else None}
            )

        if u.path == "/api/rubric-new":
            # 쉬운 설명: 새 평가표 = 기존 평가표 폴더를 복사해서 시작 (항목 표 모양을 그대로 따라 고치면 됨)
            name, src = str(body.get("name", "")).strip(), str(body.get("from", "")).strip()
            if not NAME_RE.match(name):
                return self.send_json({"error": "평가표 이름은 한글·영문·숫자·띄어쓰기·-·_ 로 40자 이내여야 합니다."}, 400)
            if name in ev.list_rubrics():
                return self.send_json({"error": "같은 이름의 평가표가 이미 있습니다."}, 400)
            if src not in ev.list_rubrics():
                return self.send_json({"error": "복사할 평가표를 골라 주세요."}, 400)
            dest = ev.RUBRICS_DIR / name
            dest.mkdir(parents=True)
            for f in RUBRIC_PARTS.values():
                if (ev.RUBRICS_DIR / src / f).exists():
                    (dest / f).write_text((ev.RUBRICS_DIR / src / f).read_text(encoding="utf-8"), encoding="utf-8")
            if (ev.RUBRICS_DIR / src / ev.RUBRIC_XLSX).exists():
                shutil.copy2(ev.RUBRICS_DIR / src / ev.RUBRIC_XLSX, dest / ev.RUBRIC_XLSX)
            return self.send_json({"ok": True, "rubrics": ev.list_rubrics()})

        if u.path == "/api/rubric-xlsx":
            # 쉬운 설명: 엑셀 평가표 올리기 (새로 만들기 또는 바꾸기). 검사를 통과해야 저장하고, 바꿀 때는 예전 엑셀을 backups/ 에 남김
            name = str(body.get("name", "")).strip()
            if not NAME_RE.match(name):
                return self.send_json({"error": "평가표 이름은 한글·영문·숫자·띄어쓰기·-·_ 로 40자 이내여야 합니다."}, 400)
            try:
                data = base64.b64decode(str(body.get("data", "")), validate=True)
            except (ValueError, binascii.Error):
                return self.send_json({"error": "파일을 읽지 못했습니다."}, 400)
            if not data or len(data) > MAX_XLSX_BYTES:
                return self.send_json({"error": "엑셀 파일이 비어 있거나 너무 큽니다(20MB 이하)."}, 400)
            tmp = BACKUP_DIR / f"_upload-{datetime.now():%Y%m%d-%H%M%S}.xlsx"
            BACKUP_DIR.mkdir(parents=True, exist_ok=True)
            tmp.write_bytes(data)
            try:
                chk = ev.xr.load_excel_rubric(tmp)
                if chk["errors"]:
                    return self.send_json({"error": "엑셀 평가표를 확인해 주세요: " + " / ".join(chk["errors"])}, 400)
                dest = ev.RUBRICS_DIR / name
                existed = name in ev.list_rubrics()
                dest.mkdir(parents=True, exist_ok=True)
                saved_backup = backup_file(dest / ev.RUBRIC_XLSX, f"{name}-평가표")
                shutil.copy2(tmp, dest / ev.RUBRIC_XLSX)
            finally:
                tmp.unlink(missing_ok=True)
            note = []
            if existed and (dest / ev.RUBRIC_FILE).exists():
                note.append("이 폴더의 평가표.md 대신 엑셀을 써요")
            return self.send_json(
                {
                    "ok": True,
                    "rubrics": ev.list_rubrics(),
                    "replaced": existed,
                    "notes": note,
                    "backup": str(saved_backup.relative_to(ev.LOCAL)) if saved_backup else None,
                    "items": len(chk["allItems"]),
                    "adjustments": len(chk["adjustments"]),
                }
            )

        if u.path == "/api/rubric-delete":
            # 쉬운 설명: 평가표 삭제. 고객사가 쓰고 있거나 기본 평가표면 막음. 지우면 backups/삭제됨/ 으로 옮김
            name = str(body.get("name", "")).strip()
            rubrics = ev.list_rubrics()
            if name not in rubrics:
                return self.send_json({"error": "없는 평가표입니다."}, 404)
            settings = ev.load_settings()
            used_by = [c for c, r in settings["clientRubrics"].items() if r == name]
            if used_by:
                return self.send_json({"error": f"{', '.join(used_by)} 고객사가 이 평가표를 쓰고 있어요. ② 고객사에서 평가표 연결을 먼저 바꿔 주세요."}, 400)
            if settings["defaultRubric"] == name:
                return self.send_json({"error": "기본 평가표라서 지울 수 없어요. ① 모델 설정에서 기본 평가표를 먼저 바꿔 주세요."}, 400)
            if len(rubrics) <= 1:
                return self.send_json({"error": "평가표가 하나뿐이라 지울 수 없어요."}, 400)
            dest = move_to_trash(ev.RUBRICS_DIR / name, f"평가표-{name}")
            return self.send_json({"ok": True, "rubrics": ev.list_rubrics(), "movedTo": str(dest.relative_to(ev.LOCAL))})

        if u.path == "/api/client-delete":
            # 쉬운 설명: 고객사 삭제. 고객사 예시 파일을 backups/삭제됨/ 으로 옮기고, 평가표 연결·기본 고객사 설정도 정리
            name = str(body.get("name", "")).strip()
            if not NAME_RE.match(name):
                return self.send_json({"error": "고객사 이름이 올바르지 않습니다."}, 400)
            path = ev.CLIENTS_DIR / f"{name}.md"
            settings = ev.load_settings()
            if not path.exists() and name not in settings["clientRubrics"]:
                return self.send_json({"error": "없는 고객사입니다."}, 404)
            dest = move_to_trash(path, f"고객사-{name}") if path.exists() else None
            links = {c: r for c, r in settings["clientRubrics"].items() if c != name}
            changes = {"clientRubrics": links}
            if settings["defaultClient"] == name:
                changes["defaultClient"] = ""
            saved = save_settings_keep(**changes)
            return self.send_json(
                {"ok": True, "clients": list_clients(), "settings": saved, "movedTo": str(dest.relative_to(ev.LOCAL)) if dest else None}
            )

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
                if client:
                    if client not in list_clients():
                        return self.send_json({"error": "없는 고객사입니다."}, 400)
                    args += ["--client", client]
                else:
                    args += ["--client", ""]  # 기본 고객사를 쓰지 않고 공통만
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
  <p>판도라(상담 채점 엔진)의 설정을 바꾸고 채점을 시험하는 곳이에요. 이 노트북에서만 열리고, 설정·평가표·예시는 <code>pandora-local/</code> 폴더에 저장돼요(GitHub에는 안 올라가요).</p>

  <h3>칸별 사용법</h3>
  <table>
    <tr><th style="width:150px">칸</th><th>할 수 있는 것</th></tr>
    <tr><td>▶ 연습 상담 → 웹 리포트</td><td><b>자동 채점</b>을 켜 두면 새로 끝난 연습 상담을 알아서 채점해 웹 리포트 화면에 올려요. 목록의 <b>판도라 채점 / 다시 채점</b> 버튼으로 상담 하나만 채점할 수도 있어요. 이 페이지를 끄면 자동 채점도 꺼져요.</td></tr>
    <tr><td>① 모델 설정</td><td><b>채점 모델</b>, <b>감정 분석 모델</b>, <b>기본 고객사</b>(자동 채점에 쓰는 고객사), <b>기본 평가표</b>(고객사가 없거나 고객사에 평가표를 연결하지 않았을 때), <b>가명처리</b> 켜기/끄기를 고르고 <b>설정 저장</b>.
      가명처리를 켜면 감정 분석은 원문으로 하고, 채점 AI(OpenAI)에는 이름·번호 등을 [이름1]처럼 가린 대화만 보내요. DB의 대화 원문은 바뀌지 않아요.</td></tr>
    <tr><td>② 고객사</td><td>고객사마다 <b>이 고객사의 평가표</b>를 연결하고, 그 고객사만의 기준(표준 멘트·실제 평가 기록)을 <b>고객사 예시</b>로 적어요.</td></tr>
    <tr><td>③ 평가표</td><td>평가표를 고르고 <b>평가표</b> / <b>짝 예시</b> 탭에서 고쳐요. <b>+ 새 평가표</b>로 기존 평가표를 복사해 새로 만들어요. 저장할 때마다 이전 내용이 <code>pandora-local/backups/</code>에 남아요.</td></tr>
    <tr><td>④ 채점 실행</td><td>최근 연습 대화로 채점을 <b>시험</b>해요(웹 리포트·DB에는 저장 안 함). 고객사를 고르면 쓸 평가표가 옆에 자동으로 표시돼요.</td></tr>
  </table>

  <h3>채점에 들어가는 재료 3가지</h3>
  <table>
    <tr><th style="width:150px">무엇</th><th>내용</th><th style="width:260px">저장 위치</th></tr>
    <tr><td><b>평가표</b></td><td>그 기관의 평가 항목과 점수 기준. 맨 아래 <b>채점 항목 표</b>가 실제 채점 기준이에요.</td><td><code>rubrics/&lt;평가표&gt;/평가표.md</code></td></tr>
    <tr><td><b>짝 예시</b></td><td>그 평가표 항목별로 "이렇게 말하면 몇 점"인 일반적인 예시</td><td><code>rubrics/&lt;평가표&gt;/예시.md</code></td></tr>
    <tr><td><b>고객사 예시</b></td><td>그 기관만의 현장 기준 (예: "선생님" 호칭 우대, 우수자 기록). 자료가 없으면 비워 둬도 돼요.</td><td><code>fewshot/clients/&lt;고객사&gt;.md</code></td></tr>
  </table>
  <p class="muted">채점할 때: 고객사를 고르면 → 그 고객사에 연결된 평가표 + 짝 예시 + 고객사 예시가 함께 채점 AI에게 들어가요. 고객사 예시는 연결된 평가표 항목에 맞춰 쓴 것이라, 다른 평가표로 채점하면 자동으로 빠져요.</p>

  <h3>새 고객사 추가하는 법 (예: ○○공단)</h3>
  <ol>
    <li><span class="step">평가표 만들기</span> — ③ 평가표에서 <b>+ 새 평가표</b> → 이름 <code>○○공단</code> → 항목 구성이 비슷한 평가표를 골라 복사.
      <b>평가표</b> 탭 내용을 ○○공단 평가표로 바꾸고, <b>맨 아래 채점 항목 표</b>를 ○○공단 항목으로 고친 뒤 저장.</li>
    <li><span class="step">짝 예시 쓰기</span> — 같은 화면 <b>짝 예시</b> 탭에서 항목 이름·점수를 ○○공단 채점 항목 표에 맞게 고치고 저장. 항목 이름은 표와 <b>똑같이</b> 써요.</li>
    <li><span class="step">고객사 만들고 연결</span> — ② 고객사에서 <b>+ 새 고객사</b> → <code>○○공단</code> → <b>이 고객사의 평가표</b>에서 <code>○○공단</code> 선택 → 고객사 예시를 채우고(없으면 틀 그대로) 저장.</li>
    <li><span class="step">시험 채점</span> — ④ 채점 실행에서 고객사 <code>○○공단</code>을 고르고 "평가표: ○○공단 (자동)"이 보이는지 확인 → <b>채점하기</b> → 리포트 확인.</li>
    <li><span class="step">연습 상담 자동 채점에 쓰기</span> — ① 모델 설정에서 <b>기본 고객사</b>를 <code>○○공단</code>으로 바꾸고 저장.
      연습 시나리오(AI 고객)는 웹 관리자 화면(<code>/admin/scenarios/new</code>)에서 따로 넣어요.</li>
  </ol>

  <h3>채점 항목 표 쓰는 법</h3>
  <p>평가표 맨 아래에 이런 모양으로 둬요. 한 줄에 한 항목입니다.</p>
<pre>```채점항목
글   | 최초 인사 | 10/7/4/1
글   | 연결 응대 | 10/7/4/1 | 해당없음
음성 | 종료 시점 | 10
```</pre>
  <ul>
    <li><b>첫 칸</b>: 대화 글로 판단할 수 있으면 <code>글</code>, 목소리를 들어야 하면 <code>음성</code> (음성 항목은 지금은 '음성 분석 필요'로만 표시)</li>
    <li><b>둘째 칸</b>: 항목 이름 (평가표 본문 제목·짝 예시와 똑같이)</li>
    <li><b>셋째 칸</b>: 고를 수 있는 점수를 큰 것부터 <code>/</code>로 (음성 항목은 만점 하나만)</li>
    <li><b>넷째 칸(선택)</b>: 상황이 없을 수 있는 항목(연결 등)은 <code>해당없음</code> → 그 상황이 없으면 빼고 100점으로 환산</li>
    <li>표가 틀리면(점수 순서가 섞임, 이름 중복 등) 저장할 때 이유를 알려 주고 저장하지 않아요. 만점 합이 100이 아니면 참고 안내만 나와요.</li>
  </ul>

  <h3>삭제하는 법</h3>
  <ul>
    <li><b>고객사 삭제</b>: ② 고객사에서 고객사를 고르고 <b>고객사 삭제</b>. 평가표 연결도 함께 지워지고, 기본 고객사였다면 '없음'으로 바뀌어요.</li>
    <li><b>평가표 삭제</b>: ③ 평가표에서 평가표를 고르고 <b>평가표 삭제</b>. 고객사가 쓰고 있거나 기본 평가표면 지울 수 없어요(먼저 연결을 바꾸세요).</li>
    <li>완전히 지워지지 않고 <code>pandora-local/backups/삭제됨/</code>으로 옮겨져요. 되살리려면 그 폴더에서 원래 자리(<code>rubrics/</code> 또는 <code>fewshot/clients/</code>)로 옮기고 이름을 원래대로 바꾸면 돼요.</li>
  </ul>

  <h3>막히면</h3>
  <p>평가표 캡처와 평가 기록을 Claude에게 주면 1~3번을 대신 만들어 줄 수 있어요. 화면이 이상하면 캡처해서 보여 주세요.</p>
</details>

<section>
  <h2>▶ 연습 상담 → 웹 리포트 <span class="muted">(개인 연습·관리자 미리보기 상담만)</span></h2>
  <div class="bar" style="justify-content:flex-start;margin-top:0">
    <label class="switch"><input type="checkbox" id="watchToggle" onchange="toggleWatch()"> <b>자동 채점</b></label>
    <span class="msg" id="watchMsg"></span>
  </div>
  <div class="muted">켜 두면 10초마다 새로 끝난 연습 상담을 찾아 채점하고 웹 리포트 화면에 올려요(상담 1개에 약 20~40초). 이 페이지를 끄면 자동 채점도 꺼져요. 채점 모델·고객사는 아래 ①의 저장된 설정을, 평가표는 그 고객사에 연결된 평가표를 써요.</div>
  <pre class="log" id="watchLog" hidden></pre>
  <table class="sess"><thead><tr><th>시작</th><th>시나리오</th><th>방식</th><th>상태</th><th>웹 리포트</th><th></th></tr></thead><tbody id="sessRows"><tr><td colspan="6" class="muted">불러오는 중…</td></tr></tbody></table>
  <div class="bar"><span class="msg" id="sessMsg"></span><button onclick="loadSessions()">목록 새로고침</button></div>
</section>

<section>
  <h2>① 모델 설정</h2>
  <label class="row">채점 모델
    <span><input type="text" id="evalModel" list="evalModels" placeholder="비우면 기본값">
    <datalist id="evalModels"></datalist>
    <span class="soon">Gemini — 준비 중</span></span>
  </label>
  <label class="row">감정 분석 <span class="checks" id="emoChecks"></span></label>
  <label class="row">기본 고객사 <select id="defaultClient"></select></label>
  <label class="row">기본 평가표 <span><select id="defaultRubric"></select> <span class="muted">고객사가 없거나 고객사에 평가표를 연결하지 않았을 때</span></span></label>
  <label class="row">생각 깊이 <span><select id="evalReasoning"><option value="">모델 기본값</option><option value="none">none</option><option value="low">low (추천)</option><option value="medium">medium</option><option value="high">high</option></select>
    <span class="muted">높일수록 점수가 덜 흔들리지만 느리고 비싸요 (12/22 시험: low 약 20초·흔들림 8점, high 약 2분 20초·3점)</span></span></label>
  <label class="row">가명처리 <span><label class="switch"><input type="checkbox" id="pseudonymize"> 채점 AI에 보내기 전에 이름·번호 등을 가리기</label> <span class="muted">(시험 단계 · '금식' 같은 말을 이름으로 착각할 수 있어요)</span></span></label>
  <div class="bar"><span class="msg" id="setMsg"></span><button class="primary" onclick="saveSettings()">설정 저장</button></div>
</section>

<section>
  <h2>② 고객사 <span class="muted">(평가표 연결 · 고객사 추가 예시)</span></h2>
  <div class="split">
    <div class="list"><div id="clientList"></div><button onclick="newClient()">+ 새 고객사</button></div>
    <div>
      <div class="muted" id="clientTitle">왼쪽에서 고객사를 고르거나 새로 만드세요.</div>
      <label class="row">이 고객사의 평가표 <span><select id="clientRubric" disabled></select> <span class="muted">이 고객사로 채점하면 자동으로 이 평가표를 써요</span></span></label>
      <textarea id="clientText" disabled></textarea>
      <div class="bar"><span class="msg" id="clientMsg"></span>
        <button onclick="deleteClient()" id="delClientBtn" class="danger" disabled>고객사 삭제</button>
        <button onclick="reloadClient()" id="revertBtn" disabled>되돌리기</button>
        <button class="primary" onclick="saveClient()" id="saveClientBtn" disabled>저장</button></div>
    </div>
  </div>
</section>

<section>
  <h2>③ 평가표 <span class="muted">(평가표마다 짝 예시가 함께 있어요)</span></h2>
  <div class="split">
    <div class="list"><div id="rubricList"></div><button onclick="newRubric()">+ 새 평가표</button>
      <button onclick="pickXlsx(null)">📊 엑셀 평가표 올리기</button>
      <input type="file" id="xlsxFile" accept=".xlsx" hidden onchange="uploadXlsx(this)"></div>
    <div>
      <div class="muted" id="rubricTitle">왼쪽에서 평가표를 고르세요.</div>
      <div class="tabs"><button id="tab-rubric" onclick="openRubric(currentRubric, 'rubric')">평가표</button><button id="tab-examples" onclick="openRubric(currentRubric, 'examples')">짝 예시 (few-shot)</button></div>
      <div class="warn" id="rubricWarn" hidden>💡 맨 아래 <b>채점 항목 표</b>(```채점항목 … ```)가 실제 채점 항목·점수 단계예요. 항목 이름이나 점수를 바꾸면 이 표도 같이 고치세요. 저장할 때 표가 틀렸으면 알려 드리고 저장하지 않아요. 짝 예시의 항목 이름도 표와 맞춰 주세요.</div>
      <div class="warn" id="xlsxWarn" hidden></div>
      <textarea id="docText" disabled></textarea>
      <div class="bar"><span class="msg" id="docMsg"></span>
        <a id="xlsxDown" hidden><button>엑셀 내려받기</button></a>
        <button onclick="pickXlsx(currentRubric)" id="xlsxReplace" hidden>엑셀 바꾸기</button>
        <button onclick="deleteRubric()" id="delRubricBtn" class="danger" disabled>평가표 삭제</button>
        <button onclick="openRubric(currentRubric, currentPart)" id="docRevert" disabled>되돌리기</button>
        <button class="primary" onclick="saveRubric()" id="docSave" disabled>저장</button></div>
      <div class="muted">저장할 때마다 이전 내용이 pandora-local/backups/ 에 자동으로 남아요.</div>
    </div>
  </div>
</section>

<section>
  <h2>④ 채점 실행</h2>
  <label class="row">대화 <select id="runRecent"><option value="1">최근 연습 대화 1개</option><option value="3" selected>최근 연습 대화 3개</option><option value="5">최근 연습 대화 5개</option></select></label>
  <label class="row">고객사 <span><select id="runClient" onchange="showRunRubric()"></select> <span class="muted" id="runRubric"></span></span></label>
  <label class="row">few-shot <select id="runFewshot"><option value="on">있음</option><option value="both">있음 / 없음 비교</option><option value="off">없음</option></select></label>
  <div class="muted">채점 모델·감정 분석은 위 ①의 저장된 설정을, 평가표는 고객사에 연결된 평가표(없으면 기본 평가표)를 씁니다. 대화 1개당 약 10~15초 걸려요.</div>
  <div class="bar"><span class="msg" id="runMsg"></span><button class="primary" id="runBtn" onclick="run()">▶ 채점하기</button></div>
  <pre class="log" id="log" hidden></pre>
  <div class="muted">지난 리포트</div><ul class="reports" id="reports"></ul>
</section>
</main>
<script>
let state = null, currentClient = null, polling = null;
const $ = (id) => document.getElementById(id);
function flash(id, text, ok) { const el = $(id); el.textContent = text; el.className = 'msg ' + (ok ? 'ok' : 'err'); }
async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '오류');
  return data;
}
function fillClientSelect(sel, value, emptyLabel) {
  sel.innerHTML = '';
  const o = document.createElement('option'); o.value = ''; o.textContent = emptyLabel; sel.appendChild(o);
  for (const c of state.clients) { const op = document.createElement('option'); op.value = c; op.textContent = c; sel.appendChild(op); }
  sel.value = value || '';
}
function rubricOf(client) { return (client && state.settings.clientRubrics[client]) || state.settings.defaultRubric; }
function fillRubricSelect(sel, value, emptyLabel) {
  sel.innerHTML = '';
  if (emptyLabel) { const o = document.createElement('option'); o.value = ''; o.textContent = emptyLabel; sel.appendChild(o); }
  for (const r of state.rubrics) { const op = document.createElement('option'); op.value = r; op.textContent = r; sel.appendChild(op); }
  sel.value = value || '';
}
function showRunRubric() { $('runRubric').textContent = '→ 평가표: ' + rubricOf($('runClient').value) + ' (자동)'; }
function renderRubrics() {
  const box = $('rubricList'); box.innerHTML = '';
  for (const r of state.rubrics) {
    const b = document.createElement('button'); b.textContent = ((state.rubricFormats || {})[r] === 'excel' ? '📊 ' : '') + r; if (r === currentRubric) b.className = 'on';
    b.onclick = () => openRubric(r, 'rubric'); box.appendChild(b);
  }
  fillRubricSelect($('defaultRubric'), state.settings.defaultRubric);
  fillRubricSelect($('clientRubric'), $('clientRubric').value, '(기본 평가표 사용)');
}
function renderClients() {
  const box = $('clientList'); box.innerHTML = '';
  if (!state.clients.length) box.innerHTML = '<div class="muted" style="margin-bottom:8px">아직 없어요</div>';
  for (const c of state.clients) {
    const b = document.createElement('button'); b.textContent = c; if (c === currentClient) b.className = 'on';
    const sub = document.createElement('div'); sub.className = 'muted'; sub.textContent = '평가표: ' + rubricOf(c); b.appendChild(sub);
    b.onclick = () => openClient(c); box.appendChild(b);
  }
  fillClientSelect($('defaultClient'), state.settings.defaultClient, '(없음 · 평가표 예시만)');
  fillClientSelect($('runClient'), $('runClient').value || state.settings.defaultClient, '(없음 · 평가표 예시만)');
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
  renderRubrics(); renderClients(); renderReports(); renderJob();
  if (state.job.running) startPolling();
}
let currentRubric = null, currentPart = 'rubric';
async function openRubric(name, part) {
  if (!name) return;
  try {
    const r = await api('/api/rubric?name=' + encodeURIComponent(name) + '&part=' + part);
    const xl = r.format === 'excel';
    currentRubric = name; currentPart = part; $('docText').value = r.content; $('docText').disabled = false; $('docText').readOnly = xl;
    $('docSave').disabled = xl; $('docRevert').disabled = xl; $('delRubricBtn').disabled = false;
    $('rubricWarn').hidden = xl; $('xlsxWarn').hidden = !xl; $('xlsxDown').hidden = !xl; $('xlsxReplace').hidden = !xl;
    $('tab-rubric').textContent = xl ? '평가표 시트 (AI에게 보내는 글)' : '평가표';
    $('tab-examples').textContent = xl ? '판정 예시 시트' : '짝 예시 (few-shot)';
    $('tab-rubric').className = part === 'rubric' ? 'on' : ''; $('tab-examples').className = part === 'examples' ? 'on' : '';
    const file = xl ? '평가표.xlsx' : (part === 'rubric' ? '평가표.md' : '예시.md');
    $('rubricTitle').textContent = name + ' · ' + file + ' · 쓰는 고객사: ' + (r.usedBy.length ? r.usedBy.join(', ') : '없음') + (state.settings.defaultRubric === name ? ' (기본 평가표)' : '');
    if (xl) {
      const c = r.check;
      $('xlsxDown').href = '/api/rubric-xlsx?name=' + encodeURIComponent(name);
      $('xlsxWarn').innerHTML = (c.errors.length ? '⚠️ <b>문제:</b> ' + c.errors.join(' / ') + '<br>' : '✅ 검사 통과 · ')
        + '기본 ' + c.items.length + '항목(' + c.items.map((i) => i.name + ' ' + i.levels.join('/')).join(', ') + ')'
        + ' · 가점·감점 ' + c.adjustments.length + '개(' + c.adjustments.map((a) => a.name + ' ' + (a.value > 0 ? '+' : '') + a.value + (a.voiceOnly ? ' · 음성 확인' : '')).join(', ') + ')'
        + '<br>📄 엑셀 시트 4개를 원문 그대로 AI에게 보내요(약 ' + Math.round(c.chars / 1000) + '천 자). 여기서는 고칠 수 없어요 — 엑셀을 고친 뒤 <b>엑셀 바꾸기</b>로 올려 주세요.'
        + '<br>통화 만족도는 C1~C6 판정으로 프로그램이 계산하고, 음성과 전달력은 7점 잠정, 불쾌 유발 언행은 음성 확인 전까지 적용하지 않아요.';
    }
    flash('docMsg', '', true); renderRubrics();
  } catch (e) { flash('docMsg', e.message, false); }
}
let xlsxTarget = null;
function pickXlsx(name) { xlsxTarget = name; $('xlsxFile').value = ''; $('xlsxFile').click(); }
async function uploadXlsx(input) {
  const f = input.files[0];
  if (!f) return;
  const guess = xlsxTarget || f.name.replace(/\.xlsx$/i, '').replace(/[^0-9A-Za-z가-힣 _\-]/g, '_').slice(0, 40);
  const name = xlsxTarget || prompt('평가표 이름 (같은 이름이 있으면 그 평가표의 엑셀을 바꿔요)', guess);
  if (!name) return;
  if (xlsxTarget && !confirm("평가표 '" + name + "'의 엑셀을 '" + f.name + "'(으)로 바꿀까요?\n(예전 엑셀은 pandora-local/backups/ 에 남아요)")) return;
  try {
    flash('docMsg', '엑셀을 검사하는 중…', true);
    const buf = new Uint8Array(await f.arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    const r = await api('/api/rubric-xlsx', { name: name.trim(), data: btoa(bin) });
    state = await api('/api/state'); renderRubrics(); await openRubric(name.trim(), 'rubric');
    flash('docMsg', (r.replaced ? '엑셀을 바꿨어요' : '엑셀 평가표를 만들었어요') + ' · 기본 ' + r.items + '항목, 가점·감점 ' + r.adjustments + '개'
      + (r.backup ? ' · 예전 엑셀 백업: ' + r.backup : '') + (r.notes.length ? ' · ' + r.notes.join(' ') : ''), true);
  } catch (e) { flash('docMsg', e.message, false); }
}
async function saveRubric() {
  try {
    const r = await api('/api/rubric', { name: currentRubric, part: currentPart, content: $('docText').value });
    flash('docMsg', '저장했어요' + (r.warnings.length ? ' · 참고: ' + r.warnings.join(' ') : '') + (r.backup ? ' · 이전 내용 백업: ' + r.backup : ''), true);
  } catch (e) { flash('docMsg', e.message, false); }
}
async function deleteRubric() {
  if (!currentRubric || !confirm("평가표 '" + currentRubric + "'을(를) 삭제할까요?\n(평가표와 짝 예시가 pandora-local/backups/삭제됨/ 으로 옮겨져요. 거기서 되살릴 수 있어요)")) return;
  try {
    const r = await api('/api/rubric-delete', { name: currentRubric });
    state.rubrics = r.rubrics; currentRubric = null;
    $('docText').value = ''; $('docText').disabled = true; $('docSave').disabled = true; $('docRevert').disabled = true; $('delRubricBtn').disabled = true;
    $('xlsxWarn').hidden = true; $('xlsxDown').hidden = true; $('xlsxReplace').hidden = true;
    $('rubricTitle').textContent = '왼쪽에서 평가표를 고르세요.'; renderRubrics();
    flash('docMsg', '삭제했어요 · 옮긴 곳: ' + r.movedTo, true);
  } catch (e) { flash('docMsg', e.message, false); }
}
async function deleteClient() {
  if (!currentClient || !confirm("고객사 '" + currentClient + "'을(를) 삭제할까요?\n(고객사 예시가 pandora-local/backups/삭제됨/ 으로 옮겨지고, 평가표 연결도 지워져요)")) return;
  try {
    const r = await api('/api/client-delete', { name: currentClient });
    state.clients = r.clients; state.settings = r.settings; currentClient = null;
    $('clientText').value = ''; $('clientText').disabled = true; $('clientRubric').disabled = true;
    $('saveClientBtn').disabled = true; $('revertBtn').disabled = true; $('delClientBtn').disabled = true;
    $('clientTitle').textContent = '왼쪽에서 고객사를 고르거나 새로 만드세요.'; renderClients();
    flash('clientMsg', '삭제했어요' + (r.movedTo ? ' · 옮긴 곳: ' + r.movedTo : ''), true);
  } catch (e) { flash('clientMsg', e.message, false); }
}
async function newRubric() {
  const name = prompt('새 평가표 이름 (예: ○○공단)');
  if (!name) return;
  const from = prompt('어느 평가표를 복사해서 시작할까요? (' + state.rubrics.join(', ') + ')', currentRubric || state.settings.defaultRubric);
  if (!from) return;
  try {
    const r = await api('/api/rubric-new', { name: name.trim(), from: from.trim() });
    state.rubrics = r.rubrics; renderRubrics(); openRubric(name.trim(), 'rubric');
    flash('docMsg', '만들었어요 · 평가표 내용과 맨 아래 채점 항목 표를 이 기관 것으로 고쳐 주세요', true);
  } catch (e) { flash('docMsg', e.message, false); }
}
async function saveSettings() {
  try {
    const emotionModels = [...document.querySelectorAll('#emoChecks input:checked')].map((i) => i.value);
    const r = await api('/api/settings', { evalModel: $('evalModel').value.trim(), emotionModels, defaultClient: $('defaultClient').value, defaultRubric: $('defaultRubric').value, pseudonymize: $('pseudonymize').checked, evalReasoning: $('evalReasoning').value });
    state.settings = r.settings; flash('setMsg', '저장했어요', true); renderClients();
  } catch (e) { flash('setMsg', e.message, false); }
}
async function openClient(name) {
  try {
    const r = await api('/api/client?name=' + encodeURIComponent(name));
    currentClient = name; $('clientText').value = r.content; $('clientText').disabled = false;
    $('clientRubric').disabled = false; $('clientRubric').value = r.rubric || '';
    $('saveClientBtn').disabled = false; $('revertBtn').disabled = false; $('delClientBtn').disabled = !r.exists;
    $('clientTitle').textContent = name + '.md' + (r.exists ? '' : ' (새 파일 · 저장 전)');
    flash('clientMsg', '', true); renderClients();
  } catch (e) { flash('clientMsg', e.message, false); }
}
function reloadClient() { if (currentClient) openClient(currentClient); }
function newClient() {
  const name = prompt('새 고객사 이름 (예: 안산도시공사)');
  if (name) openClient(name.trim());
}
async function saveClient() {
  try {
    const r = await api('/api/client', { name: currentClient, content: $('clientText').value, rubric: $('clientRubric').value });
    state.clients = r.clients; state.settings = r.settings; $('clientTitle').textContent = currentClient + '.md'; $('delClientBtn').disabled = false;
    flash('clientMsg', '저장했어요', true); renderClients();
  } catch (e) { flash('clientMsg', e.message, false); }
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
  try { btn.disabled = true; await api('/api/run-session', { id }); startPolling(); flash('sessMsg', '채점 중… 아래 ④의 기록에서 진행 상황을 볼 수 있어요', true); }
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
