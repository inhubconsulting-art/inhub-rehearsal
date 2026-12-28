-- ===== 쉬운 설명 =====
-- 무엇: 음성 상담 녹음 저장(피치 분석용)에 필요한 DB 구조입니다(2026-12-28).
--   ① Storage 버킷 'recordings' : 녹음 파일 보관함(비공개). 브라우저는 서버가 만들어 준 '서명된 주소'로만 올리고,
--                                  관리자 다시 듣기·판도라 분석도 서버/서비스 키로만 읽습니다.
--   ② sessions.record_audio      : 이 상담을 녹음하는지 (상담을 만들 때 '녹음 스위치'를 보고 정함)
--   ③ sessions.recording         : 녹음 정보(시작 시각·파일 형식·평소 목소리 문장 녹음 여부)
--   ④ app_settings               : 관리 화면 설정(녹음 스위치: 관리자 테스트 / 연습하기 / 교육 차수)
-- 언제: 이 기능을 dev·main 에 반영하기 '전에' Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
-- 리뷰 포인트:
--  - 표·칸·버킷을 '추가'만 합니다. 이 SQL을 먼저 실행해도 지금 서비스는 그대로 돌아갑니다.
--  - 처음 값: 관리자 테스트만 녹음 켜짐. 연습하기·교육 차수는 꺼짐(동의 문구·개인정보 처리방침을 바꾼 뒤에만 켤 수 있음).
--  - 녹음 보관 기간·자동 삭제는 대표님 결정 뒤에 정합니다(지금은 관리자 테스트만 녹음).
-- =====================

-- ① 녹음 보관함 (비공개)
insert into storage.buckets (id, name, public)
values ('recordings', 'recordings', false)
on conflict (id) do nothing;

-- ② ③ 상담별 녹음 여부·정보
alter table public.sessions add column if not exists record_audio boolean not null default false;
alter table public.sessions add column if not exists recording jsonb;

-- ④ 관리 화면 설정
create table if not exists public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null
);
alter table public.app_settings enable row level security;
-- 읽기·쓰기 모두 서버(service_role)만. 정책을 만들지 않으면 일반 로그인 사용자는 볼 수 없습니다.

insert into public.app_settings (key, value)
values ('recording', '{"preview": true, "practice": false, "cohort": false}'::jsonb)
on conflict (key) do nothing;
