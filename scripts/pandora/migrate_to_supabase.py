# ===== 쉬운 설명 =====
# 무엇: 노트북에 있던 판도라 설정(pandora-local/settings.json)과 고객사 평가표 엑셀(pandora-local/clients/<고객사>/)을
#       Supabase(설정 = app_settings 'pandora' 줄, 엑셀 = Storage 'pandora' 버킷 + pandora_rubrics 표)로 한 번 옮깁니다(2026-12-30).
# 언제: supabase/migrations/20261230000000_pandora_storage.sql 을 실행한 뒤 한 번. 테스트 DB 먼저, 실서비스 DB 는 나중에 따로.
#   사용법 (저장소 맨 위 폴더에서):
#     scripts/pandora/.venv/bin/python scripts/pandora/migrate_to_supabase.py        # 무엇을 옮길지 보여 주기만 (아무것도 안 바꿈)
#     scripts/pandora/.venv/bin/python scripts/pandora/migrate_to_supabase.py --yes  # 실제로 옮기기
# 리뷰 포인트:
#   - 어느 Supabase 로 옮길지는 .env(또는 서버 환경변수)의 NEXT_PUBLIC_SUPABASE_URL 이 정합니다. 실행 전에 화면에 나오는 주소를 꼭 확인하세요.
#   - 노트북 파일은 지우거나 옮기지 않습니다(2026-12-30 결정: 백업으로 남김). 대신 pandora-local/backups/옮기기전-<날짜>/ 에 한 벌 복사해 둡니다.
#     (아직 dev 에 합치지 않은 리더십 브랜치는 노트북 파일을 그대로 읽으므로 원본도 그대로 둡니다)
#   - 이미 Supabase 에 같은 고객사 엑셀이 있으면 덮어쓰고, 덮어쓰기 전 파일은 Storage history/ 에 남습니다(store.save_rubric).
# =====================
from __future__ import annotations

import argparse
import json
import shutil
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "emotion"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import analyze as emo  # noqa: E402
import store  # noqa: E402

LOCAL = emo.ROOT / "pandora-local"
OLD_SETTINGS = LOCAL / "settings.json"
OLD_CLIENTS = LOCAL / "clients"
OLD_FILES = {"final": "평가표.xlsx", "draft": "평가표_초안.xlsx"}


def plan() -> tuple[dict | None, list[tuple[str, str, Path]]]:
    settings = json.loads(OLD_SETTINGS.read_text(encoding="utf-8")) if OLD_SETTINGS.exists() else None
    files = []
    if OLD_CLIENTS.exists():
        for d in sorted(OLD_CLIENTS.iterdir()):
            if not d.is_dir() or d.name.startswith(("_", ".")):
                continue
            for kind, fname in OLD_FILES.items():
                if (d / fname).exists():
                    files.append((d.name, kind, d / fname))
    return settings, files


def main() -> None:
    ap = argparse.ArgumentParser(description="판도라 설정·평가표를 노트북에서 Supabase 로 한 번 옮기기")
    ap.add_argument("--yes", action="store_true", help="실제로 옮기기 (없으면 보여 주기만)")
    args = ap.parse_args()

    url = emo.load_env().get("NEXT_PUBLIC_SUPABASE_URL", "(없음)")
    settings, files = plan()
    print(f"옮길 곳 Supabase: {url}")
    print(f"설정: {'settings.json 있음' if settings else '없음 (옮기지 않음)'}")
    for name, kind, path in files:
        print(f"  엑셀: {name} · {'정식 평가표' if kind == 'final' else '초안'} · {path.stat().st_size:,} bytes → pandora/{store.rubric_path(name, kind)}")
    if not args.yes:
        print("\n보여 주기만 했어요. 주소가 맞으면 --yes 를 붙여 다시 실행하세요.")
        return

    # 노트북 원본 한 벌 복사 (원본은 그대로 둠)
    backup = LOCAL / "backups" / f"옮기기전-{datetime.now():%Y%m%d-%H%M%S}"
    backup.mkdir(parents=True, exist_ok=True)
    if OLD_SETTINGS.exists():
        shutil.copy2(OLD_SETTINGS, backup / "settings.json")
    if OLD_CLIENTS.exists():
        shutil.copytree(OLD_CLIENTS, backup / "clients")
    print(f"노트북 백업: {backup}")

    try:
        if settings:
            current = store.get_settings() or {}
            store.put_settings({**current, **settings})
            print("설정 옮김")
        for name, kind, path in files:
            old = store.save_rubric(name, kind, path.read_bytes())
            print(f"엑셀 옮김: {name} ({kind})" + (f" · 덮어쓰기 전 파일: pandora/{old}" if old else ""))
    except store.StoreError as e:
        raise SystemExit(f"옮기다 멈췄습니다: {e}") from e
    print("\n완료. 관리 페이지(admin.py)를 다시 켜서 고객사 목록과 설정이 그대로인지 확인하세요.")


if __name__ == "__main__":
    main()
