/**
 * ===== 쉬운 설명 =====
 * 무엇: 새 시나리오 화면의 입구. 빈 양식의 기본값(평가 항목 3개 등)이 여기 있습니다.
 * 언제: '새 시나리오' 버튼.
 * 리뷰 포인트: 새 시나리오의 기본 평가 항목이 적절한지 확인하세요.
 *         (2026-12-28) 시나리오 목록에서 'CS › 고객사 › 부서'까지 들어와 '새 시나리오'를 누르면 그 분류가 미리 선택됩니다.
 * =====================
 */
import type { ScenarioContent } from "@inhub/shared";
import { requirePageUser } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";
import { PageHeader } from "@/components/ui";
import { ScenarioEditor } from "@/components/admin/ScenarioEditor";
import { loadTaxonomy, NONE, readTreeSel } from "@/lib/scenarioTree";

const BLANK: ScenarioContent = {
  title: "",
  industry: "public",
  type: "complaint",
  difficulty: "medium",
  domain: "cs",
  channel: "phone",
  timeLimitSec: 600,
  maxTurns: 25,
  showEmotionToLearner: false,
  briefing: { summary: "", learnerGoal: "", customerProfile: "", facts: [], policies: [], handoffTargets: [] },
  persona: {
    name: "",
    ageGroup: "",
    personality: "",
    speechStyle: "",
    initialEmotion: 1,
    hiddenMotive: "",
    patience: 3,
    openingLine: "",
  },
  customerKnowledge: [],
  dynamics: { escalateWhen: [], calmWhen: [], resolveWhen: [], hangupWhen: [] },
  rubric: {
    items: [
      { id: "r1", competency: "greeting_procedure", title: "첫인사와 본인 확인", description: "", weight: 1 },
      { id: "r2", competency: "empathy", title: "공감", description: "", weight: 1 },
      { id: "r3", competency: "problem_solving", title: "해결책 제시", description: "", weight: 1 },
    ],
    requiredSteps: [],
    mustInform: [],
    handoffExpected: "",
  },
  modelAnswers: [],
  voice: { voice: "marin", toneInstruction: "", waitForLearner: "patient", model: "", replyTiming: "instant" },
};

// 쉬운 설명: 리더십 분야로 들어와 '새 시나리오'를 누르면 리더십용 빈 양식(원온원 코칭 유형, 평가 항목 없음 — 판도라 엑셀로 채점)으로 시작합니다.
const BLANK_LEADERSHIP: ScenarioContent = {
  ...BLANK,
  domain: "leadership",
  type: "coaching",
  briefing: { ...BLANK.briefing },
  persona: { ...BLANK.persona, initialEmotion: 2 },
  rubric: { ...BLANK.rubric, items: [] },
};

export default async function NewScenario({ searchParams }: { searchParams: Promise<{ cat?: string; client?: string; dept?: string }> }) {
  const u = await requirePageUser(["admin"]);
  const sel = readTreeSel(await searchParams);
  const taxonomy = await loadTaxonomy();
  // 쉬운 설명: 주소로 받은 고객사·부서가 실제 목록에 있을 때만 미리 선택 (부서는 그 고객사 소속일 때만)
  const clientId = taxonomy.clients.some((c) => c.id === sel.client) ? sel.client! : null;
  const departmentId =
    clientId && sel.dept !== NONE && taxonomy.departments.some((d) => d.id === sel.dept && d.client_id === clientId) ? sel.dept! : null;
  return (
    <AppShell user={u}>
      <PageHeader title="새 시나리오" />
      <ScenarioEditor initial={sel.cat === "leadership" ? BLANK_LEADERSHIP : BLANK} taxonomy={taxonomy} classification={{ category: sel.cat ?? "cs", clientId, departmentId }} />
    </AppShell>
  );
}
