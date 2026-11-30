-- ===== 쉬운 설명 =====
-- 무엇: 고객 감정을 0~100 점수로도 저장할 칸을 추가합니다. 기존 0~4 단계 칸(current_emotion 등)은 그대로 두고 함께 채웁니다.
--      (점수 0~19 차분, 20~39 약간 불만, 40~59 불만, 60~79 화남, 80~100 매우 화남)
-- 언제: 0~100 감정 점수 기능을 배포하기 전에 Supabase SQL Editor 에서 한 번 실행합니다. 여러 번 실행해도 안전합니다.
-- 리뷰 포인트: 칸 추가와 함수 추가만 있습니다. 기존 데이터·기존 함수(set_customer_emotion)는 바꾸지 않으므로,
--         이 SQL 을 먼저 실행해도 지금 서비스는 그대로 동작합니다.
-- =====================

alter table public.sessions add column if not exists current_mood int;
alter table public.sessions add column if not exists peak_mood int;
alter table public.messages add column if not exists mood int;

-- 고객 감정 갱신 (점수 + 단계를 함께): 마지막 고객 발화에 기록 + 세션 현재/최고치
create or replace function public.set_customer_mood(p_session_id uuid, p_mood int, p_emotion int)
returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.messages set mood = p_mood, emotion = p_emotion
  where id = (
    select id from public.messages
    where session_id = p_session_id and role = 'customer'
    order by seq desc limit 1
  );
  update public.sessions set
    current_mood = p_mood,
    peak_mood = greatest(coalesce(peak_mood, 0), p_mood),
    current_emotion = p_emotion,
    peak_emotion = greatest(coalesce(peak_emotion, 0), p_emotion)
  where id = p_session_id;
end $$;

revoke execute on function public.set_customer_mood(uuid, int, int) from public, anon, authenticated;
grant execute on function public.set_customer_mood(uuid, int, int) to service_role;
