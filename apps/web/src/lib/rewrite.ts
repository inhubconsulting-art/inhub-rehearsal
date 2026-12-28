/**
 * ===== 쉬운 설명 =====
 * 무엇: '내 멘트 고쳐 보기' 단계의 도우미(2026-12-28).
 *   - markRewriteRequired: 연습하기·관리자 테스트 상담을 만들 때 '고쳐 보기 필요' 표시
 *   - getRewrites: 이 상담에서 고친 말 목록
 *   - needsRewrite: 지금 리포트 대신 고쳐 보기 화면으로 보내야 하는지
 * 언제: 상담 시작 API, 리포트 화면, 고쳐 보기 화면.
 * 리뷰 포인트: DB 업데이트(SQL 실행) 전이면 표시·조회가 조용히 실패하고 '고쳐 보기 필요 없음'으로 봅니다 → 지금처럼 바로 리포트.
 *   예전 상담(표시 없음)과 상담사 말이 0줄인 상담도 바로 리포트로 갑니다.
 * =====================
 */
import "server-only";
import type { MessageRow, SessionRewriteRow, SessionRow } from "@inhub/shared";
import { adminClient } from "@/lib/supabase/admin";

export async function markRewriteRequired(sessionId: string): Promise<void> {
  await adminClient().from("sessions").update({ rewrite_required: true }).eq("id", sessionId);
}

export async function getRewrites(sessionId: string): Promise<SessionRewriteRow[]> {
  const { data, error } = await adminClient().from("session_rewrites").select("*").eq("session_id", sessionId).order("seq");
  if (error) return [];
  return (data ?? []) as SessionRewriteRow[];
}

/** 고쳐 보기 화면으로 보내야 하면 true (본인 상담일 때만 부르세요) */
export async function needsRewrite(session: SessionRow, messages?: MessageRow[]): Promise<boolean> {
  if (!session.rewrite_required || session.status === "active") return false;
  if (messages && !messages.some((m) => m.role === "learner")) return false;
  const { count, error } = await adminClient()
    .from("session_rewrites")
    .select("id", { count: "exact", head: true })
    .eq("session_id", session.id);
  if (error) return false;
  return (count ?? 0) === 0;
}
