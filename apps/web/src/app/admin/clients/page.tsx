/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객사·부서 관리 화면. 시나리오를 '분야 → 고객사 → 부서'로 나눌 때 쓰는 목록을 여기서 만들고 고칩니다.
 * 언제: 관리자 메뉴 '관리 → 고객사·부서'.
 * 리뷰 포인트: 시나리오 편집 화면에서는 여기 목록에서 고르기만 합니다(손으로 적지 않아 이름이 갈라지지 않음).
 *         이름을 바꾸면 연결된 시나리오 모두에 바로 반영됩니다.
 * =====================
 */
import { requirePageUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { AppShell } from "@/components/AppShell";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { ClientManager } from "@/components/admin/ClientManager";
import { loadTaxonomy } from "@/lib/scenarioTree";

export default async function ClientsPage({ searchParams }: { searchParams: Promise<{ client?: string }> }) {
  const u = await requirePageUser(["admin"]);
  const sp = await searchParams;
  const tax = await loadTaxonomy();

  // 쉬운 설명: 고객사·부서마다 연결된 시나리오 수 (지우기 버튼은 0개일 때만 보임)
  const clientCounts: Record<string, number> = {};
  const deptCounts: Record<string, number> = {};
  if (tax.ok) {
    const { data } = await adminClient().from("scenarios").select("client_id, department_id");
    for (const r of (data ?? []) as { client_id: string | null; department_id: string | null }[]) {
      if (r.client_id) clientCounts[r.client_id] = (clientCounts[r.client_id] ?? 0) + 1;
      if (r.department_id) deptCounts[r.department_id] = (deptCounts[r.department_id] ?? 0) + 1;
    }
  }

  return (
    <AppShell user={u} wide>
      <PageHeader
        title="고객사·부서"
        description="시나리오를 고객사·부서별로 나눠 보여 줄 때 쓰는 목록이에요. 시나리오 편집 화면에서는 여기 목록에서 고르기만 해요."
        actions={
          <LinkButton href="/admin/scenarios" variant="secondary">
            시나리오로
          </LinkButton>
        }
      />
      {!tax.ok ? (
        <EmptyState title="고객사·부서 표가 아직 없어요.">Supabase SQL Editor에서 20261228000000_scenario_taxonomy.sql 을 먼저 실행해 주세요.</EmptyState>
      ) : (
        <ClientManager
          clients={tax.clients}
          departments={tax.departments}
          clientCounts={clientCounts}
          deptCounts={deptCounts}
          initialClientId={tax.clients.some((c) => c.id === sp.client) ? sp.client : undefined}
        />
      )}
    </AppShell>
  );
}
