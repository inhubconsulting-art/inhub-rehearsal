-- ===== 쉬운 설명 =====
-- 무엇: 판도라(자동 채점)의 설정과 고객사 평가표 엑셀을 노트북 폴더에서 Supabase 로 옮기기 위한 DB 구조입니다(2026-12-30).
--   ① Storage 버킷 'pandora'      : 평가표 엑셀 보관함(비공개). 경로는 영문만 씁니다(clients/<고객사 번호>/rubric.xlsx).
--                                   바꾸기 전 엑셀은 history/, 지운 고객사는 trash/ 아래에 날짜별로 남깁니다.
--   ② pandora_rubrics 표           : 어느 고객사에 정식 평가표·초안이 있는지 목록(고객사 이름 ↔ 파일 경로).
--   ③ app_settings 의 'pandora' 줄 : 판도라 설정(채점 고객사·모델 등). 표는 녹음 기능 때 이미 만든 것이고,
--                                   값은 처음 옮길 때 scripts/pandora/migrate_to_supabase.py 가 넣습니다.
-- 언제: 판도라를 구글 클라우드 VM 에서 돌리기 '전에' Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
--       테스트 DB 에 먼저 실행하고, 실서비스 DB 는 main 반영 PR 때 실행합니다.
-- 리뷰 포인트:
--  - 표·버킷을 '추가'만 합니다. 이 SQL 을 먼저 실행해도 웹·상시 서버는 그대로 돌아갑니다(웹은 app_settings 의 'recording' 줄만 읽음).
--  - 읽기·쓰기는 서비스 키(판도라·관리 페이지)만 합니다. 정책을 만들지 않아 일반 로그인 사용자는 볼 수 없습니다.
-- =====================

-- ① 평가표 보관함 (비공개)
insert into storage.buckets (id, name, public)
values ('pandora', 'pandora', false)
on conflict (id) do nothing;

-- ② 고객사별 평가표 목록
create table if not exists public.pandora_rubrics (
  client_name text not null,
  kind text not null check (kind in ('final', 'draft')),  -- final = 정식 평가표(채점에 씀), draft = 확인 전 초안(채점에 안 씀)
  storage_path text not null,                              -- pandora 버킷 안 경로 (영문)
  size_bytes integer,
  updated_at timestamptz not null default now(),
  primary key (client_name, kind)
);
alter table public.pandora_rubrics enable row level security;

-- ③ 설정 표 (녹음 기능 SQL 20261228020000 에서 이미 만들었으면 그대로 둠)
create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null
);
alter table public.app_settings enable row level security;
