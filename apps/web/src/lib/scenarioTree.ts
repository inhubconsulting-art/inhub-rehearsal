/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 목록을 '분야(CS/리더십) → 고객사 → 부서 → 시나리오' 단계로 나누는 도우미입니다(2026-12-28).
 *   - loadTaxonomy: 고객사·부서 목록을 DB에서 읽음 (SQL 실행 전이면 ok=false 로 알려 줌)
 *   - readTreeSel: 주소의 ?cat=&client=&dept= 값을 읽음
 *   - buildTree: 지금 단계에서 보여 줄 카드(이름·시나리오 수) 또는 마지막 단계의 시나리오 목록을 만듦
 *   - saveClassification: 시나리오 저장 때 분야·고객사·부서를 함께 기록
 * 언제: 관리자 '시나리오' 화면, 수강생 '연습하기' 화면, 시나리오 저장 API.
 * 리뷰 포인트:
 *  - 고객사·부서를 고르지 않은 시나리오는 '미분류'로 묶입니다. 고객사가 미분류면 부서 단계는 건너뜁니다.
 *  - 관리자 화면은 시나리오가 아직 없는 고객사·부서도 카드로 보여 줍니다(거기서 '새 시나리오'를 만들 수 있게).
 *    연습하기 화면은 시나리오가 있는 것만 보여 줍니다.
 * =====================
 */
import { SCENARIO_CATEGORIES, SCENARIO_CATEGORY_LABELS, type ClientRow, type DepartmentRow, type ScenarioCategory } from "@inhub/shared";
import { adminClient } from "@/lib/supabase/admin";

/** '미분류'를 나타내는 주소 값 */
export const NONE = "none";

export interface Taxonomy {
  /** false 면 DB 업데이트(SQL 실행) 전 */
  ok: boolean;
  clients: ClientRow[];
  departments: DepartmentRow[];
}

export async function loadTaxonomy(): Promise<Taxonomy> {
  const db = adminClient();
  const [c, d] = await Promise.all([
    db.from("clients").select("*").order("sort").order("name"),
    db.from("departments").select("*").order("sort").order("name"),
  ]);
  if (c.error || d.error) return { ok: false, clients: [], departments: [] };
  return { ok: true, clients: (c.data ?? []) as ClientRow[], departments: (d.data ?? []) as DepartmentRow[] };
}

export interface TreeSel {
  cat?: ScenarioCategory;
  client?: string;
  dept?: string;
}

export function readTreeSel(sp: { cat?: string; client?: string; dept?: string }): TreeSel {
  const cat = SCENARIO_CATEGORIES.find((x) => x === sp.cat);
  if (!cat) return {};
  if (!sp.client) return { cat };
  // 쉬운 설명: 고객사가 미분류면 부서도 미분류로 바로 넘어감
  if (sp.client === NONE) return { cat, client: NONE, dept: NONE };
  return { cat, client: sp.client, dept: sp.dept || undefined };
}

/** 주소 값으로 바꾸기 (다른 거르기 값과 합칠 때 씀) */
export function treeParams(sel: TreeSel): Record<string, string> {
  const p: Record<string, string> = {};
  if (sel.cat) p.cat = sel.cat;
  if (sel.client) p.client = sel.client;
  if (sel.dept && sel.client !== NONE) p.dept = sel.dept;
  return p;
}

export interface TreeScenarioLike {
  category?: string | null;
  client_id?: string | null;
  department_id?: string | null;
}

const catOf = (r: TreeScenarioLike): ScenarioCategory => (r.category === "leadership" ? "leadership" : "cs");
const clientOf = (r: TreeScenarioLike) => r.client_id || NONE;
const deptOf = (r: TreeScenarioLike) => r.department_id || NONE;

export interface TreeOption {
  key: string;
  label: string;
  count: number;
  href: string;
  /** 숨긴 고객사·부서 (관리자 화면에서만 표시) */
  hidden?: boolean;
}
export interface Crumb {
  label: string;
  href: string;
}
export type TreeView<T> =
  | { level: "category" | "client" | "department"; title: string; options: TreeOption[]; crumbs: Crumb[] }
  | { level: "list"; rows: T[]; crumbs: Crumb[] };

/**
 * 지금 단계에서 보여 줄 것 만들기.
 * hrefFor: 단계 선택값 → 이동할 주소. includeEmpty: 시나리오가 없는 고객사·부서도 보여 줄지(관리자 화면).
 */
export function buildTree<T extends TreeScenarioLike>(
  rows: T[],
  tax: Taxonomy,
  sel: TreeSel,
  opts: { rootLabel: string; hrefFor: (sel: TreeSel) => string; includeEmpty: boolean },
): TreeView<T> {
  const clientName = (id: string) => (id === NONE ? "미분류" : tax.clients.find((c) => c.id === id)?.name ?? "알 수 없는 고객사");
  const deptName = (id: string) => (id === NONE ? "미분류" : tax.departments.find((d) => d.id === id)?.name ?? "알 수 없는 부서");

  const crumbs: Crumb[] = [{ label: opts.rootLabel, href: opts.hrefFor({}) }];
  if (sel.cat) crumbs.push({ label: SCENARIO_CATEGORY_LABELS[sel.cat], href: opts.hrefFor({ cat: sel.cat }) });
  if (sel.cat && sel.client) crumbs.push({ label: clientName(sel.client), href: opts.hrefFor({ cat: sel.cat, client: sel.client }) });
  if (sel.cat && sel.client && sel.dept && sel.client !== NONE) {
    crumbs.push({ label: deptName(sel.dept), href: opts.hrefFor(sel) });
  }

  // 1단계: 분야
  if (!sel.cat) {
    return {
      level: "category",
      title: "분야를 골라 주세요",
      crumbs,
      options: SCENARIO_CATEGORIES.map((cat) => ({
        key: cat,
        label: SCENARIO_CATEGORY_LABELS[cat],
        count: rows.filter((r) => catOf(r) === cat).length,
        href: opts.hrefFor({ cat }),
      })),
    };
  }
  const inCat = rows.filter((r) => catOf(r) === sel.cat);

  // 2단계: 고객사 (관리 화면의 순서대로, 미분류는 맨 뒤)
  if (!sel.client) {
    const options: TreeOption[] = [];
    for (const c of tax.clients) {
      const count = inCat.filter((r) => clientOf(r) === c.id).length;
      if (count === 0 && (!opts.includeEmpty || c.hidden)) continue;
      options.push({ key: c.id, label: c.name, count, href: opts.hrefFor({ cat: sel.cat, client: c.id }), hidden: c.hidden });
    }
    // 목록에 없는 고객사 id(지운 경우 등)와 미분류는 '미분류'로 모음
    const known = new Set(tax.clients.map((c) => c.id));
    const none = inCat.filter((r) => !known.has(clientOf(r))).length;
    if (none > 0) options.push({ key: NONE, label: "미분류", count: none, href: opts.hrefFor({ cat: sel.cat, client: NONE }) });
    return { level: "client", title: "고객사를 골라 주세요", crumbs, options };
  }
  const known = new Set(tax.clients.map((c) => c.id));
  const inClient = sel.client === NONE ? inCat.filter((r) => !known.has(clientOf(r))) : inCat.filter((r) => clientOf(r) === sel.client);

  // 3단계: 부서
  if (!sel.dept) {
    const options: TreeOption[] = [];
    const depts = tax.departments.filter((d) => d.client_id === sel.client);
    for (const d of depts) {
      const count = inClient.filter((r) => deptOf(r) === d.id).length;
      if (count === 0 && (!opts.includeEmpty || d.hidden)) continue;
      options.push({ key: d.id, label: d.name, count, href: opts.hrefFor({ ...sel, dept: d.id }), hidden: d.hidden });
    }
    const deptIds = new Set(depts.map((d) => d.id));
    const none = inClient.filter((r) => !deptIds.has(deptOf(r))).length;
    if (none > 0) options.push({ key: NONE, label: "부서 미분류", count: none, href: opts.hrefFor({ ...sel, dept: NONE }) });
    return { level: "department", title: "부서를 골라 주세요", crumbs, options };
  }

  // 4단계: 시나리오 목록
  if (sel.client === NONE) return { level: "list", rows: inClient, crumbs };
  const deptIds = new Set(tax.departments.filter((d) => d.client_id === sel.client).map((d) => d.id));
  const list = sel.dept === NONE ? inClient.filter((r) => !deptIds.has(deptOf(r))) : inClient.filter((r) => deptOf(r) === sel.dept);
  return { level: "list", rows: list, crumbs };
}

/** 시나리오 저장 API가 받는 분류 값 */
export interface Classification {
  category: ScenarioCategory;
  clientId: string | null;
  departmentId: string | null;
}

/**
 * 시나리오의 분야·고객사·부서를 기록합니다. 부서가 고른 고객사 소속인지 확인합니다.
 * 반환값: 문제 없으면 null, 저장하지 못했으면 화면에 보여 줄 안내 문장 (시나리오 내용 저장은 이미 끝난 상태).
 */
export async function saveClassification(scenarioId: string, cls: Classification): Promise<string | null> {
  const db = adminClient();
  let departmentId = cls.clientId ? cls.departmentId : null;
  if (departmentId) {
    const { data } = await db.from("departments").select("client_id").eq("id", departmentId).maybeSingle();
    if (!data || (data as { client_id: string }).client_id !== cls.clientId) departmentId = null;
  }
  const { error } = await db
    .from("scenarios")
    .update({ category: cls.category, client_id: cls.clientId, department_id: departmentId })
    .eq("id", scenarioId);
  if (error) return "분야·고객사·부서는 저장하지 못했어요. DB 업데이트(SQL 실행)가 필요해요.";
  return null;
}
