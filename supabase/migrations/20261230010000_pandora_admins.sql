-- ===== 쉬운 설명 =====
-- 무엇: 인터넷에 올린 판도라 관리 페이지에 '들어갈 수 있는 사람' 목록입니다(2026-12-30).
--   ① pandora_admins 표            : 판도라 관리 권한이 있는 계정. 페르소나온 계정(이메일·비밀번호)으로 로그인하되,
--                                    이 목록에 있는 사람만 통과합니다.
--   ② pandora_rubrics.updated_by   : 평가표 엑셀을 누가 올렸는지 (설정은 app_settings.updated_by 에 남음)
-- 언제: 판도라 관리 페이지를 Railway 에 올리기 '전에' Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
--       테스트 DB 먼저, 실서비스 DB 는 main 반영 PR 때.
-- 리뷰 포인트:
--  - 2026-12-30 결정: 판도라 권한은 페르소나온 권한(수강생·강사·운영진·최고 관리자, profiles.role)과 '별도'입니다.
--    페르소나온 최고 관리자라도 이 목록에 없으면 판도라 관리 페이지에 들어갈 수 없습니다. 웹 화면에서는 이 목록을 바꿀 수 없습니다.
--  - 목록에 사람 넣기·빼기는 개발팀이 아래 '사람 추가 예시'처럼 SQL 로 합니다.
--  - 표·칸을 '추가'만 하므로 지금 서비스에는 영향이 없습니다. 읽기·쓰기는 서비스 키(관리 페이지)만 합니다.
-- =====================

-- ① 판도라 관리 권한 목록
create table if not exists public.pandora_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  note text,                                   -- 메모 (예: '개발팀 송가영')
  created_at timestamptz not null default now()
);
alter table public.pandora_admins enable row level security;

-- ② 평가표를 누가 올렸는지
alter table public.pandora_rubrics add column if not exists updated_by uuid references auth.users (id) on delete set null;

-- 사람 추가 예시 (이메일만 바꿔서 실행):
--   insert into public.pandora_admins (user_id, note)
--   select id, '개발팀' from auth.users where email = '이메일@주소' on conflict (user_id) do nothing;
-- 사람 빼기 예시:
--   delete from public.pandora_admins where user_id = (select id from auth.users where email = '이메일@주소');
