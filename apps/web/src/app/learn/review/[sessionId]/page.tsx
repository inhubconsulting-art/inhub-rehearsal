/**
 * ===== 쉬운 설명 =====
 * 무엇: '내 멘트 고쳐 보기' 화면의 입구(2026-12-28). 상담이 끝나고 리포트를 보기 전에, 내가 한 말을 더 긍정적으로 다시 써 봅니다.
 * 언제: 연습하기·관리자 테스트 상담이 끝난 직후 (리포트 화면이 이리로 보냄).
 * 리뷰 포인트: 그동안 판도라는 뒤에서 원래 말로 채점하고 있습니다. 이미 고쳤거나 고쳐 보기 대상이 아니면 리포트로 바로 보냅니다.
 * =====================
 */
import { redirect } from "next/navigation";
import { requirePageUser } from "@/lib/auth";
import { getMessages, getOwnSession, loadScenarioContent } from "@/lib/domain";
import { needsRewrite } from "@/lib/rewrite";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/ui";
import { RewriteForm } from "@/components/learner/RewriteForm";

export default async function ReviewPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const u = await requirePageUser();
  const session = await getOwnSession(u, sessionId).catch(() => null);
  if (!session) redirect("/learn");
  if (session.status === "active") redirect(`/learn/session/${sessionId}`);
  const messages = await getMessages(sessionId);
  if (!(await needsRewrite(session, messages))) redirect(`/learn/report/${sessionId}`);
  const content = await loadScenarioContent(session.scenario_id, session.scenario_version);

  return (
    <AppShell user={u}>
      <PageHeader
        title="내 멘트 고쳐 보기"
        description={`${content.title} · 리포트를 보기 전에, 다시 말한다면 어떻게 하고 싶은지 직접 고쳐 보세요. 1줄 이상 고치면 리포트를 볼 수 있어요.`}
      />
      <RewriteForm sessionId={sessionId} lines={messages.map((m) => ({ seq: m.seq, role: m.role, content: m.content }))} />
    </AppShell>
  );
}
