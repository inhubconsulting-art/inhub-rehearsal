/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 목록(상태, 버전, 수정일). (2026-12-28) 분야(CS/리더십) → 고객사 → 부서 → 시나리오 순서로 들어갑니다.
 * 언제: 관리자 메뉴 '관리 → 시나리오'.
 * 리뷰 포인트:
 *  - '개인 연습' 스위치를 켜고 '게시됨'이면 수강생 '연습하기'에 보입니다.
 *  - 단계 안에서 '새 시나리오'를 누르면 그 분야·고객사·부서가 미리 선택된 채 편집 화면이 열립니다.
 *  - 마지막 단계 표의 '테스트'는 편집 화면에 들어가지 않고 바로 텍스트 상담을 시작합니다.
 *  - '전체 보기'는 예전처럼 모든 시나리오를 한 표로 보여 줍니다.
 * =====================
 */
import Link from "next/link";
import { DIFFICULTY_LABELS, INDUSTRY_LABELS, SCENARIO_CATEGORY_LABELS, SCENARIO_TYPE_LABELS, type ScenarioRow } from "@inhub/shared";
import { requirePageUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { AppShell } from "@/components/AppShell";
import { PracticeToggle } from "@/components/admin/PracticeToggle";
import { ScenarioTestButton } from "@/components/admin/ScenarioTestButton";
import { TreeCards, TreeCrumbs } from "@/components/ScenarioTreeNav";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { buildTree, loadTaxonomy, readTreeSel, treeParams, type Taxonomy, type TreeSel } from "@/lib/scenarioTree";

const STATUS = {
  draft: { label: "초안", tone: "amber" },
  published: { label: "공개", tone: "green" },
  archived: { label: "보관", tone: "slate" },
} as const;

type SP = { cat?: string; client?: string; dept?: string; all?: string };

const hrefWith = (path: string, sel: TreeSel, extra?: Record<string, string>) => {
  const p = new URLSearchParams({ ...treeParams(sel), ...extra }).toString();
  return p ? `${path}?${p}` : path;
};

export default async function ScenarioList({ searchParams }: { searchParams: Promise<SP> }) {
  const u = await requirePageUser(["admin"]);
  const sp = await searchParams;
  const [{ data }, tax] = await Promise.all([
    adminClient().from("scenarios").select("*").order("updated_at", { ascending: false }),
    loadTaxonomy(),
  ]);
  const rows = (data ?? []) as ScenarioRow[];
  const sel = readTreeSel(sp);
  // 쉬운 설명: DB 업데이트(SQL 실행) 전이면 단계 없이 예전처럼 한 표로
  const showAll = sp.all === "1" || !tax.ok;
  const tree = buildTree(rows, tax, sel, { rootLabel: "시나리오", hrefFor: (s) => hrefWith("/admin/scenarios", s), includeEmpty: true });

  return (
    <AppShell user={u} wide>
      <PageHeader
        title="시나리오"
        description="저장할 때마다 새 버전이 만들어지고, 이미 교육에 배정된 버전은 바뀌지 않습니다."
        actions={
          <>
            {tax.ok &&
              (showAll ? (
                <LinkButton href={hrefWith("/admin/scenarios", sel)} variant="secondary">
                  단계별 보기
                </LinkButton>
              ) : (
                <LinkButton href="/admin/scenarios?all=1" variant="secondary">
                  전체 보기
                </LinkButton>
              ))}
            {tax.ok && (
              <LinkButton href="/admin/clients" variant="secondary">
                고객사·부서 관리
              </LinkButton>
            )}
            <LinkButton href={showAll ? "/admin/scenarios/new" : hrefWith("/admin/scenarios/new", sel)}>새 시나리오</LinkButton>
          </>
        }
      />
      {!tax.ok && (
        <p className="mb-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
          분야·고객사·부서로 나눠 보려면 Supabase SQL Editor에서 20261228000000_scenario_taxonomy.sql 을 먼저 실행해 주세요.
        </p>
      )}

      {showAll ? (
        rows.length === 0 ? (
          <EmptyState title="시나리오가 없습니다." />
        ) : (
          <ScenarioTable rows={rows} tax={tax} showClass={tax.ok} />
        )
      ) : (
        <>
          <TreeCrumbs crumbs={tree.crumbs} />
          {tree.level !== "list" ? (
            <TreeCards title={tree.title} options={tree.options} level={tree.level} />
          ) : tree.rows.length === 0 ? (
            <EmptyState title="이 부서에는 아직 시나리오가 없어요.">
              오른쪽 위 &lsquo;새 시나리오&rsquo;를 누르면 이 분류가 미리 선택된 채로 만들 수 있어요.
            </EmptyState>
          ) : (
            <ScenarioTable rows={tree.rows} tax={tax} showClass={false} />
          )}
        </>
      )}
    </AppShell>
  );
}

function ScenarioTable({ rows, tax, showClass }: { rows: ScenarioRow[]; tax: Taxonomy; showClass: boolean }) {
  const clientName = (id?: string | null) => (id ? tax.clients.find((c) => c.id === id)?.name : null) ?? "미분류";
  const deptName = (id?: string | null) => (id ? tax.departments.find((d) => d.id === id)?.name : null) ?? "미분류";
  return (
    <Card className="overflow-x-auto p-0">
      <table className="w-full text-sm">
        <thead className="border-b border-slate-200 text-left text-slate-500">
          <tr>
            <th className="px-4 py-2 font-medium">제목</th>
            {showClass && <th className="px-4 py-2 font-medium">분류</th>}
            <th className="px-4 py-2 font-medium">업종</th>
            <th className="px-4 py-2 font-medium">유형</th>
            <th className="px-4 py-2 font-medium">난이도</th>
            <th className="px-4 py-2 font-medium">상태</th>
            <th className="px-4 py-2 font-medium" title="켜면 수강생 '연습하기'(개인 연습, 이용권 차감)에 보여요">
              개인 연습
            </th>
            <th className="px-4 py-2 text-right font-medium">버전</th>
            <th className="px-4 py-2 text-right font-medium">수정일</th>
            <th className="px-4 py-2 font-medium">
              <span className="sr-only">테스트</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
              <td className="px-4 py-2">
                <Link className="font-medium text-brand-600 hover:underline" href={`/admin/scenarios/${r.id}`}>
                  {r.title}
                </Link>
              </td>
              {showClass && (
                <td className="px-4 py-2 text-slate-600">
                  {SCENARIO_CATEGORY_LABELS[r.category === "leadership" ? "leadership" : "cs"]} › {clientName(r.client_id)}
                  {r.client_id ? ` › ${deptName(r.department_id)}` : ""}
                </td>
              )}
              <td className="px-4 py-2">{INDUSTRY_LABELS[r.industry as keyof typeof INDUSTRY_LABELS] ?? r.industry}</td>
              <td className="px-4 py-2">{SCENARIO_TYPE_LABELS[r.type as keyof typeof SCENARIO_TYPE_LABELS] ?? r.type}</td>
              <td className="px-4 py-2">{DIFFICULTY_LABELS[r.difficulty as keyof typeof DIFFICULTY_LABELS] ?? r.difficulty}</td>
              <td className="px-4 py-2">
                <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge>
              </td>
              <td className="px-4 py-2">
                <PracticeToggle scenarioId={r.id} initial={Boolean(r.practice_public)} published={r.status === "published"} />
              </td>
              <td className="px-4 py-2 text-right tabular-nums">v{r.current_version}</td>
              <td className="px-4 py-2 text-right text-slate-500">{fmtDate(r.updated_at)}</td>
              <td className="px-4 py-2 text-right">
                <ScenarioTestButton scenarioId={r.id} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
