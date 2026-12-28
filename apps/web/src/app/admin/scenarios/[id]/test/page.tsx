/**
 * ===== 쉬운 설명 =====
 * 무엇: 관리자 테스트 브리핑 화면(2026-12-28). 수강생이 보는 브리핑 화면과 똑같이 구성했습니다.
 *   왼쪽 브리핑(상황·고객·응대 목표·사실·정책), 오른쪽 대화 방식·마이크 점검·시작 → 15초 브리핑 다시 보기 → 통화 연결.
 * 언제: 관리자 → 시나리오 목록의 [테스트], 시나리오 편집 화면 아래쪽 '테스트 (텍스트/음성)'.
 * 리뷰 포인트: 저장된 현재 버전으로 테스트합니다(고친 뒤에는 먼저 저장). 이용권은 차감되지 않습니다.
 * =====================
 */
import { notFound } from "next/navigation";
import { toLearnerView, type ConversationMode } from "@inhub/shared";
import { requirePageUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { loadScenarioContent } from "@/lib/domain";
import { AppShell } from "@/components/AppShell";
import { Card, LinkButton, PageHeader } from "@/components/ui";
import { BriefingCard } from "@/components/learner/BriefingCard";
import { StartScenario } from "@/components/learner/StartScenario";
import { getRecordingSettings } from "@/lib/recording";

export default async function AdminTestBriefing({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const u = await requirePageUser(["admin"]);
  const { data } = await adminClient().from("scenarios").select("current_version").eq("id", id).maybeSingle();
  if (!data) notFound();
  const version = (data as { current_version: number }).current_version;
  const [content, rec] = await Promise.all([loadScenarioContent(id, version), getRecordingSettings()]);
  const view = toLearnerView(content);
  const initialMode: ConversationMode | undefined = sp.mode === "text" || sp.mode === "voice" ? sp.mode : undefined;

  return (
    <AppShell user={u}>
      <PageHeader
        title={view.title}
        description={`관리자 테스트 · v${version} · 제한 시간 ${Math.round(view.timeLimitSec / 60)}분 · 최대 ${view.maxTurns}턴 · 이용권 차감 없음`}
        actions={
          <LinkButton href={`/admin/scenarios/${id}`} variant="secondary">
            편집 화면으로
          </LinkButton>
        }
      />
      <div className="grid gap-6 md:grid-cols-[1fr_320px]">
        <Card>
          <BriefingCard view={view} />
        </Card>
        <Card className="h-fit">
          <StartScenario scenarioId={id} allowedModes={["text", "voice"]} channel={view.channel} running preview view={view} initialMode={initialMode} recordVoice={rec.ok && rec.preview} learnerName={u.profile.name} />
        </Card>
      </div>
    </AppShell>
  );
}
