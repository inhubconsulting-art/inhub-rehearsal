-- ===== 쉬운 설명 =====
-- 무엇: 시나리오를 '분야(CS/리더십) → 고객사 → 부서'로 나눠 보여 주기 위한 DB 구조입니다.
--   ① clients      : 고객사 목록 (이름·순서·숨김)
--   ② departments  : 고객사별 부서 목록 (이름·순서·숨김)
--   ③ scenarios 에 칸 3개 추가: category(분야, 기본 CS), client_id(고객사), department_id(부서). 비어 있으면 '미분류'.
-- 언제: 이 기능을 dev·main 에 반영하기 '전에' Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
-- 리뷰 포인트:
--  - 표·칸을 '추가'만 합니다. 기존 칸은 그대로라서, 이 SQL을 먼저 실행해도 지금 서비스는 그대로 돌아갑니다.
--  - 시나리오가 연결된 고객사·부서는 지울 수 없게(on delete restrict) 했습니다. 안 쓰면 '숨기기'를 씁니다.
--  - 읽기는 로그인한 사람 누구나(연습하기 화면에서 고객사·부서 이름을 보여 줘야 해서), 쓰기는 서버(관리자 화면)만 합니다.
-- =====================

-- ① 고객사
create table if not exists public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) between 1 and 50),
  sort int not null default 0,
  hidden boolean not null default false,
  created_at timestamptz not null default now()
);

-- ② 부서 (고객사마다)
create table if not exists public.departments (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 50),
  sort int not null default 0,
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  unique (client_id, name)
);
create index if not exists departments_client_idx on public.departments (client_id, sort);

-- ③ 시나리오 분류 칸
alter table public.scenarios add column if not exists category text not null default 'cs';
alter table public.scenarios add column if not exists client_id uuid references public.clients (id) on delete restrict;
alter table public.scenarios add column if not exists department_id uuid references public.departments (id) on delete restrict;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'scenarios_category_check') then
    alter table public.scenarios add constraint scenarios_category_check check (category in ('cs', 'leadership'));
  end if;
end $$;
create index if not exists scenarios_tree_idx on public.scenarios (category, client_id, department_id);

-- 읽기 권한 (쓰기는 서버의 service_role 만)
alter table public.clients enable row level security;
alter table public.departments enable row level security;
drop policy if exists clients_read on public.clients;
create policy clients_read on public.clients for select to authenticated using (true);
drop policy if exists departments_read on public.departments;
create policy departments_read on public.departments for select to authenticated using (true);
