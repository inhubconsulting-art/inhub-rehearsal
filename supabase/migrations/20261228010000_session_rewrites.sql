-- ===== 쉬운 설명 =====
-- 무엇: 상담이 끝나고 리포트를 보기 전에 '내 멘트 고쳐 보기'를 하는 단계에 필요한 DB 구조입니다(2026-12-28).
--   ① sessions.rewrite_required : 이 상담이 고쳐 보기를 거쳐야 하는지. 연습하기·관리자 테스트로 새로 시작한 상담만 true.
--                                  예전 상담은 false 라서 지금처럼 바로 리포트를 볼 수 있습니다.
--   ② session_rewrites          : 상담사가 고친 말. 원래 대화(messages)와 채점 결과는 건드리지 않고 따로 보관합니다.
-- 언제: 이 기능을 dev·main 에 반영하기 '전에' Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
-- 리뷰 포인트:
--  - 칸·표를 '추가'만 합니다. 이 SQL을 먼저 실행해도 지금 서비스는 그대로 돌아갑니다.
--  - 판도라·서버 채점은 고친 말을 쓰지 않습니다(리포트에서 비교만).
--  - 쓰기는 서버만, 읽기는 본인 상담만(관리자·강사는 서버를 통해 봄).
-- =====================

-- ①
alter table public.sessions add column if not exists rewrite_required boolean not null default false;

-- ②
create table if not exists public.session_rewrites (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions (id) on delete cascade,
  message_id uuid not null unique references public.messages (id) on delete cascade,
  seq int not null,
  original text not null,
  rewritten text not null check (length(rewritten) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists session_rewrites_session_idx on public.session_rewrites (session_id, seq);

alter table public.session_rewrites enable row level security;
drop policy if exists session_rewrites_read_own on public.session_rewrites;
create policy session_rewrites_read_own on public.session_rewrites for select to authenticated
  using (exists (select 1 from public.sessions s where s.id = session_id and s.user_id = auth.uid()));
