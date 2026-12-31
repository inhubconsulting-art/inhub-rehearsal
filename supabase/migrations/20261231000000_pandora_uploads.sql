-- ===== 쉬운 설명 =====
-- 무엇: 판도라 관리 페이지에서 '통화 녹음 파일'을 올려 채점하는 기능의 DB 구조입니다(2026-12-31).
--   ① pandora_uploads 표 : 올린 녹음 1개 = 1줄. 어느 고객사 평가표로 채점할지, 진행 상태(대기→전사 중→채점 중→완료/실패),
--                          가명처리한 대화 글, 채점 결과를 담습니다.
--   ② 녹음 파일 자체는 기존 'pandora' 보관함(비공개)의 uploads/<번호>/ 아래에 잠깐 두었다가,
--      글로 바꾸자마자 지웁니다(원본 음성은 남기지 않음, 2026-12-31 사용자 결정).
--      리포트 화면(HTML)은 uploads/<번호>/report.html 에 남깁니다(가명처리한 글만 들어감).
-- 언제: 녹음 올리기 기능을 쓰기 '전에' Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
--       테스트 DB 에 먼저 실행하고, 실서비스 DB 는 main 반영 PR 때 실행합니다.
--       이 SQL 보다 먼저 20261230000000_pandora_storage.sql 이 실행돼 있어야 합니다('pandora' 보관함).
-- 리뷰 포인트:
--  - 표를 '추가'만 합니다. 먼저 실행해도 웹·상시 서버·판도라 자동 채점은 그대로 돌아갑니다.
--  - 읽기·쓰기는 서비스 키(판도라·관리 페이지)만 합니다. 정책을 만들지 않아 일반 로그인 사용자는 볼 수 없습니다.
--  - 원본 녹음 글(가명처리 전)은 어디에도 저장하지 않습니다. transcript 칸은 가명처리한 글만 담습니다.
-- =====================

create table if not exists public.pandora_uploads (
  id uuid primary key default gen_random_uuid(),
  client_name text not null,                    -- 채점에 쓸 고객사 평가표 (pandora_rubrics 의 이름)
  title text not null,                          -- 목록에 보여 줄 이름 (보통 올린 파일 이름)
  audio_path text,                              -- pandora 보관함 안 녹음 경로. 글로 바꾸고 지우면 비움
  audio_seconds numeric,                        -- 녹음 길이(초)
  status text not null default 'queued'
    check (status in ('queued', 'transcribing', 'scoring', 'done', 'failed')),
  stt_provider text,                            -- 글로 바꾼 회사 (rtzr / clova)
  transcript jsonb,                             -- 가명처리한 대화 [{seq, role, content, speaker, start, end}]
  swapped boolean not null default false,       -- 상담원/고객을 사람이 바꿨는지
  rescore boolean not null default false,       -- 다시 채점해 달라는 표시 (상담원/고객 바꾸기 등)
  result jsonb,                                 -- 채점 결과 (웹 리포트와 같은 모양)
  total_score integer,
  grade text,
  report_path text,                             -- pandora 보관함 안 리포트 HTML 경로
  error text,                                   -- 실패 이유
  tries integer not null default 0,             -- 자동 채점 시도 횟수 (2번 실패하면 멈춤)
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.pandora_uploads enable row level security;

create index if not exists pandora_uploads_status_idx on public.pandora_uploads (status, created_at);
create index if not exists pandora_uploads_created_idx on public.pandora_uploads (created_at desc);
