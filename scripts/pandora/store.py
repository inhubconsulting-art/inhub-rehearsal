# ===== 쉬운 설명 =====
# 무엇: 판도라의 설정과 고객사 평가표 엑셀을 Supabase 에서 읽고 쓰는 '한 곳'입니다(2026-12-30).
#   - 설정        → DB 표 app_settings 의 'pandora' 줄 (값은 settings.json 과 같은 모양)
#   - 평가표 엑셀 → Storage 버킷 'pandora' (경로는 영문: clients/<고객사 번호>/rubric.xlsx · draft.xlsx)
#                   + DB 표 pandora_rubrics (고객사 이름 ↔ 파일 경로 목록)
#   - 바꾸기 전 엑셀은 history/, 지운 고객사 엑셀은 trash/ 아래에 날짜별로 남깁니다(되살릴 수 있게).
# 언제: 채점 도구(evaluate.py)와 판도라 관리 페이지(admin.py)가 설정·평가표를 다룰 때 이 파일의 함수만 씁니다.
# 리뷰 포인트:
#   - 2026-12-30 결정: Supabase 연결이 안 되면 노트북 파일로 대신 채점하지 않습니다(진짜는 Supabase 하나).
#   - 나중에 Google Cloud Storage 로 옮기면 이 파일의 Storage 부분(_storage_*)만 바꾸면 됩니다.
#     DB 에는 전체 주소가 아니라 '경로'만 저장하므로 DB 는 고칠 필요가 없습니다.
#   - Supabase Storage 경로에는 한글을 쓸 수 없어서, 고객사 이름을 짧은 번호(이름의 해시)로 바꿔 씁니다.
#   - 엑셀은 처음 읽을 때 pandora-local/cache/ 에 받아 두고, Supabase 쪽이 바뀌었을 때만 다시 받습니다.
#   - 이 SQL 이 먼저 실행돼 있어야 합니다: supabase/migrations/20261230000000_pandora_storage.sql
#   - (2026-12-30) 인터넷에 올린 관리 페이지의 로그인 확인(sign_in, is_pandora_admin)도 여기서 합니다.
#     페르소나온 계정(이메일·비밀번호)으로 로그인하되, pandora_admins 목록에 있는 사람만 통과
#     (판도라 권한은 페르소나온 권한과 별도, SQL: 20261230010000_pandora_admins.sql).
#   - (2026-12-31) 통화 녹음 올리기: pandora_uploads 표 + pandora 보관함 uploads/<번호>/ (SQL: 20261231000000_pandora_uploads.sql).
#     녹음 파일은 글로 바꾸자마자 지우고, 리포트(가명처리한 글만)는 uploads/<번호>/report.html 에 남깁니다.
# =====================
from __future__ import annotations

import hashlib
import json
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

import analyze as emo  # emotion/analyze.py (load_env: .env + 서버 환경변수)

BUCKET = "pandora"
SETTINGS_KEY = "pandora"
KINDS = ("final", "draft")
FILE_NAMES = {"final": "rubric.xlsx", "draft": "draft.xlsx"}
CACHE_DIR = emo.ROOT / "pandora-local" / "cache"
SQL_FILE = "supabase/migrations/20261230000000_pandora_storage.sql"


class StoreError(RuntimeError):
    """Supabase 에서 설정·평가표를 읽거나 쓰지 못함."""


# ---------- 연결 ----------
def _conn() -> tuple[str, str]:
    env = emo.load_env()
    url, key = env.get("NEXT_PUBLIC_SUPABASE_URL"), env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise StoreError("NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY 가 필요합니다(.env 또는 서버 환경변수).")
    return url.rstrip("/"), key


def _request(method: str, path: str, body: bytes | None = None, headers: dict | None = None) -> bytes:
    url, key = _conn()
    req = urllib.request.Request(
        f"{url}{path}",
        data=body,
        method=method,
        headers={"apikey": key, "Authorization": f"Bearer {key}", **(headers or {})},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.read()
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:300]
        if e.code == 404 and ("pandora_rubrics" in detail or "relation" in detail or "Bucket not found" in detail):
            raise StoreError(f"Supabase 에 판도라 표·보관함이 없습니다. {SQL_FILE} 를 먼저 실행해 주세요.") from e
        raise StoreError(f"Supabase 요청 실패 ({method} {path.split('?')[0]}): {e.code} {detail}") from e
    except urllib.error.URLError as e:
        raise StoreError(f"Supabase 에 연결하지 못했습니다: {e.reason}") from e


def _rest(method: str, path: str, data=None, prefer: str = "return=minimal"):
    body = json.dumps(data, ensure_ascii=False).encode("utf-8") if data is not None else None
    raw = _request(method, f"/rest/v1/{path}", body, {"Content-Type": "application/json", "Accept": "application/json", "Prefer": prefer})
    return json.loads(raw.decode("utf-8")) if raw else None


# ---------- Storage (Google Cloud Storage 로 옮길 때 이 묶음만 바꿈) ----------
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _storage_put(path: str, data: bytes, ctype: str = XLSX_TYPE) -> None:
    _request(
        "POST",
        f"/storage/v1/object/{BUCKET}/{urllib.parse.quote(path)}",
        data,
        {"Content-Type": ctype, "x-upsert": "true"},
    )


def _storage_get(path: str) -> bytes:
    return _request("GET", f"/storage/v1/object/authenticated/{BUCKET}/{urllib.parse.quote(path)}")


def _storage_copy(src: str, dst: str) -> None:
    body = json.dumps({"bucketId": BUCKET, "sourceKey": src, "destinationKey": dst}).encode("utf-8")
    _request("POST", "/storage/v1/object/copy", body, {"Content-Type": "application/json"})


def _storage_delete(paths: list[str]) -> None:
    body = json.dumps({"prefixes": paths}).encode("utf-8")
    _request("DELETE", f"/storage/v1/object/{BUCKET}", body, {"Content-Type": "application/json"})


# ---------- 설정 ----------
def get_settings() -> dict | None:
    """저장된 판도라 설정(없으면 None)."""
    rows = _rest("GET", f"app_settings?select=value&key=eq.{SETTINGS_KEY}", prefer="")
    return rows[0]["value"] if rows else None


def put_settings(value: dict, actor: str | None = None) -> None:
    """판도라 설정 저장(통째로 덮어씀). 바꾼 시각은 updated_at, 바꾼 사람(관리 페이지 로그인 계정)은 updated_by 에 남습니다."""
    _rest(
        "POST",
        "app_settings?on_conflict=key",
        {"key": SETTINGS_KEY, "value": value, "updated_at": datetime.now().astimezone().isoformat(), "updated_by": actor},
        prefer="resolution=merge-duplicates,return=minimal",
    )


# ---------- 평가표 ----------
def client_code(name: str) -> str:
    """고객사 이름 → Storage 경로에 쓸 영문 번호 (같은 이름이면 늘 같은 번호)."""
    return "c" + hashlib.sha256(name.encode("utf-8")).hexdigest()[:16]


def rubric_path(name: str, kind: str) -> str:
    return f"clients/{client_code(name)}/{FILE_NAMES[kind]}"


def list_rubrics() -> list[dict]:
    """평가표 목록: [{client_name, kind, storage_path, size_bytes, updated_at}]"""
    return _rest("GET", "pandora_rubrics?select=client_name,kind,storage_path,size_bytes,updated_at&order=client_name.asc", prefer="") or []


def list_clients() -> list[str]:
    return sorted({r["client_name"] for r in list_rubrics()})


def rubric_row(name: str, kind: str = "final") -> dict | None:
    q = urllib.parse.quote(name)
    rows = _rest("GET", f"pandora_rubrics?select=client_name,kind,storage_path,size_bytes,updated_at&client_name=eq.{q}&kind=eq.{kind}", prefer="")
    return rows[0] if rows else None


def has_rubric(name: str | None, kind: str = "final") -> bool:
    return bool(name) and rubric_row(name, kind) is not None


def rubric_file(name: str, kind: str = "final") -> Path | None:
    """평가표 엑셀을 내려받아 둔 노트북(또는 VM) 파일 경로. 없으면 None. Supabase 쪽이 바뀌었을 때만 다시 받습니다."""
    row = rubric_row(name, kind)
    if not row:
        return None
    stamp = re.sub(r"[^0-9]", "", row["updated_at"])[:20]
    path = CACHE_DIR / client_code(name) / f"{kind}-{stamp}.xlsx"
    if not path.exists():
        data = _storage_get(row["storage_path"])
        path.parent.mkdir(parents=True, exist_ok=True)
        for old in path.parent.glob(f"{kind}-*.xlsx"):
            old.unlink(missing_ok=True)
        tmp = path.with_suffix(".part")
        tmp.write_bytes(data)
        tmp.replace(path)
    return path


def rubric_bytes(name: str, kind: str = "final") -> bytes | None:
    path = rubric_file(name, kind)
    return path.read_bytes() if path else None


def _stamp() -> str:
    return datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")


def save_rubric(name: str, kind: str, data: bytes, actor: str | None = None) -> str | None:
    """평가표 올리기(새로 또는 바꾸기). 바꿀 때는 예전 파일을 history/ 에 남기고 그 경로를 돌려줍니다."""
    path = rubric_path(name, kind)
    backup = None
    if rubric_row(name, kind):
        backup = f"history/{client_code(name)}/{_stamp()}-{FILE_NAMES[kind]}"
        _storage_copy(path, backup)
    _storage_put(path, data)
    _rest(
        "POST",
        "pandora_rubrics?on_conflict=client_name,kind",
        {"client_name": name, "kind": kind, "storage_path": path, "size_bytes": len(data), "updated_at": datetime.now().astimezone().isoformat(), "updated_by": actor},
        prefer="resolution=merge-duplicates,return=minimal",
    )
    return backup


def delete_client(name: str) -> list[str]:
    """고객사 삭제 = 엑셀을 trash/ 로 옮기고 목록에서 뺌. 옮긴 경로들을 돌려줍니다."""
    moved = []
    for kind in KINDS:
        row = rubric_row(name, kind)
        if not row:
            continue
        dest = f"trash/{client_code(name)}/{_stamp()}-{FILE_NAMES[kind]}"
        _storage_copy(row["storage_path"], dest)
        _storage_delete([row["storage_path"]])
        moved.append(dest)
    _rest("DELETE", f"pandora_rubrics?client_name=eq.{urllib.parse.quote(name)}")
    return moved


# ---------- 관리 페이지 로그인 (2026-12-30) ----------
def sign_in(email: str, password: str) -> dict:
    """페르소나온 계정(이메일·비밀번호)으로 로그인 확인. 맞으면 {id, email}, 틀리면 StoreError."""
    env = emo.load_env()
    url, _ = _conn()
    # 쉬운 설명: 로그인 확인은 공개 키(anon)로 합니다. 없으면 서비스 키로 대신합니다.
    key = env.get("NEXT_PUBLIC_SUPABASE_ANON_KEY") or env.get("SUPABASE_SERVICE_ROLE_KEY")
    req = urllib.request.Request(
        f"{url}/auth/v1/token?grant_type=password",
        data=json.dumps({"email": email, "password": password}).encode("utf-8"),
        method="POST",
        headers={"apikey": key, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as res:
            user = json.loads(res.read().decode("utf-8")).get("user") or {}
    except urllib.error.HTTPError as e:
        if e.code in (400, 401, 422):
            raise StoreError("이메일 또는 비밀번호가 맞지 않아요.") from e
        raise StoreError(f"로그인 확인 실패: {e.code}") from e
    except urllib.error.URLError as e:
        raise StoreError(f"Supabase 에 연결하지 못했습니다: {e.reason}") from e
    if not user.get("id"):
        raise StoreError("로그인 정보를 확인하지 못했어요.")
    return {"id": user["id"], "email": user.get("email") or email}


def is_pandora_admin(user_id: str) -> bool:
    """판도라 관리 권한 목록(pandora_admins)에 있는지. 페르소나온 역할과는 별도입니다."""
    if not re.match(r"^[0-9a-fA-F-]{36}$", user_id or ""):
        return False
    try:
        rows = _rest("GET", f"pandora_admins?select=user_id&user_id=eq.{user_id}", prefer="")
    except StoreError as e:
        if "pandora_admins" in str(e) or "does not exist" in str(e):
            raise StoreError("Supabase 에 판도라 관리 권한 표가 없습니다. supabase/migrations/20261230010000_pandora_admins.sql 를 먼저 실행해 주세요.") from e
        raise
    return bool(rows)


# ---------- 통화 녹음 올리기 (2026-12-31) ----------
UPLOADS_SQL = "supabase/migrations/20261231000000_pandora_uploads.sql"
UPLOAD_COLS = "id,client_name,title,audio_seconds,status,stt_provider,swapped,rescore,total_score,grade,report_path,error,tries,created_at,updated_at"


def _uploads_rest(method: str, path: str, data=None, prefer: str = "return=minimal"):
    try:
        return _rest(method, path, data, prefer)
    except StoreError as e:
        if "pandora_uploads" in str(e) or "does not exist" in str(e):
            raise StoreError(f"Supabase 에 녹음 올리기 표가 없습니다. {UPLOADS_SQL} 를 먼저 실행해 주세요.") from e
        raise


def create_upload(client_name: str, title: str, audio: bytes, seconds: float, actor: str | None = None) -> str:
    """녹음 1개 등록: 표에 한 줄(상태 '대기') 만들고 → 보관함에 녹음(mp3) 저장. 새 번호를 돌려줍니다."""
    row = _uploads_rest(
        "POST",
        "pandora_uploads",
        {"client_name": client_name, "title": title[:120], "audio_seconds": seconds, "created_by": actor},
        prefer="return=representation",
    )[0]
    path = f"uploads/{row['id']}/audio.mp3"
    try:
        _storage_put(path, audio, "audio/mpeg")
    except StoreError:
        _uploads_rest("DELETE", f"pandora_uploads?id=eq.{row['id']}")
        raise
    _uploads_rest("PATCH", f"pandora_uploads?id=eq.{row['id']}", {"audio_path": path})
    return row["id"]


def list_uploads(limit: int = 50) -> list[dict]:
    return _uploads_rest("GET", f"pandora_uploads?select={UPLOAD_COLS}&order=created_at.desc&limit={limit}", prefer="") or []


def get_upload(upload_id: str, with_transcript: bool = False) -> dict | None:
    if not re.match(r"^[0-9a-fA-F-]{36}$", upload_id or ""):
        return None
    cols = UPLOAD_COLS + ",audio_path" + (",transcript" if with_transcript else "")
    rows = _uploads_rest("GET", f"pandora_uploads?select={cols}&id=eq.{upload_id}", prefer="")
    return rows[0] if rows else None


def update_upload(upload_id: str, **fields) -> None:
    _uploads_rest("PATCH", f"pandora_uploads?id=eq.{upload_id}", {**fields, "updated_at": datetime.now().astimezone().isoformat()})


def uploads_todo(max_tries: int = 2) -> list[dict]:
    """채점할 녹음: 새로 올라왔거나(대기) '다시 채점'을 누른 것 중 실패가 max_tries 번 미만인 것 (먼저 올린 것부터)."""
    rows = _uploads_rest(
        "GET",
        f"pandora_uploads?select={UPLOAD_COLS},audio_path&or=(status.eq.queued,rescore.is.true)&tries=lt.{max_tries}&order=created_at.asc",
        prefer="",
    )
    return rows or []


def upload_audio(path: str) -> bytes:
    return _storage_get(path)


def delete_objects(paths: list[str]) -> None:
    if paths:
        _storage_delete(paths)


def save_upload_report(upload_id: str, html_text: str) -> str:
    path = f"uploads/{upload_id}/report.html"
    _storage_put(path, html_text.encode("utf-8"), "text/html; charset=utf-8")
    return path


def upload_report(upload_id: str) -> bytes | None:
    row = get_upload(upload_id)
    if not row or not row.get("report_path"):
        return None
    return _storage_get(row["report_path"])


def delete_upload(upload_id: str) -> None:
    """올린 녹음 지우기: 보관함의 녹음·리포트 파일과 표의 줄을 모두 지움."""
    row = get_upload(upload_id)
    if not row:
        return
    delete_objects([p for p in (row.get("audio_path"), row.get("report_path")) if p])
    _uploads_rest("DELETE", f"pandora_uploads?id=eq.{upload_id}")
