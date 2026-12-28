"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객사·부서 관리 화면의 움직이는 부분. 왼쪽은 고객사 목록, 오른쪽은 고른 고객사의 부서 목록입니다.
 *   추가 · 이름 바꾸기 · 순서 올리기/내리기 · 숨기기/보이기 · 지우기(연결된 시나리오가 없을 때만)를 할 수 있습니다.
 * 언제: 관리자 → 관리 → 고객사·부서.
 * 리뷰 포인트: 숨긴 고객사·부서는 시나리오 편집 화면의 드롭다운에서 빠지지만, 이미 연결된 시나리오는 그대로 보입니다.
 * =====================
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import type { ClientRow, DepartmentRow } from "@inhub/shared";
import { useToast } from "@/components/Toast";
import { Button, Card, CardTitle, Input } from "@/components/ui";

type Counts = Record<string, number>;

async function call(path: string, method: string, body?: unknown): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const json = res ? ((await res.json().catch(() => ({}))) as Record<string, unknown>) : { error: "연결하지 못했습니다." };
  return { ok: Boolean(res?.ok), json };
}

export function ClientManager({
  clients,
  departments,
  clientCounts,
  deptCounts,
  initialClientId,
}: {
  clients: ClientRow[];
  departments: DepartmentRow[];
  /** 고객사별 연결된 시나리오 수 */
  clientCounts: Counts;
  /** 부서별 연결된 시나리오 수 */
  deptCounts: Counts;
  initialClientId?: string;
}) {
  const router = useRouter();
  const [toast, showToast] = useToast();
  const [selected, setSelected] = useState<string | undefined>(initialClientId ?? clients[0]?.id);
  const [busy, setBusy] = useState(false);
  const [newClient, setNewClient] = useState("");
  const [newDept, setNewDept] = useState("");
  const [editing, setEditing] = useState<{ kind: "client" | "dept"; id: string; name: string } | null>(null);

  const client = clients.find((c) => c.id === selected);
  const depts = departments.filter((d) => d.client_id === selected);

  async function run(path: string, method: string, body: unknown, success: string) {
    setBusy(true);
    const r = await call(path, method, body);
    setBusy(false);
    if (!r.ok) {
      showToast(String(r.json.error ?? "처리하지 못했습니다."), "error");
      return null;
    }
    showToast(success);
    router.refresh();
    return r.json;
  }

  async function addClient() {
    const name = newClient.trim();
    if (!name) return;
    const j = await run("/api/clients", "POST", { name }, `'${name}' 고객사를 추가했어요`);
    if (j) {
      setNewClient("");
      setSelected((j.client as ClientRow).id);
    }
  }
  async function addDept() {
    const name = newDept.trim();
    if (!name || !selected) return;
    if (await run("/api/departments", "POST", { clientId: selected, name }, `'${name}' 부서를 추가했어요`)) setNewDept("");
  }
  async function saveName() {
    if (!editing) return;
    const name = editing.name.trim();
    if (!name) return;
    const path = editing.kind === "client" ? `/api/clients/${editing.id}` : `/api/departments/${editing.id}`;
    if (await run(path, "PATCH", { name }, "이름을 바꿨어요")) setEditing(null);
  }
  async function move(kind: "client" | "dept", list: { id: string }[], index: number, dir: -1 | 1) {
    const j = index + dir;
    if (j < 0 || j >= list.length) return;
    const order = list.map((x) => x.id);
    [order[index], order[j]] = [order[j], order[index]];
    if (kind === "client") await run("/api/clients", "PUT", { order }, "순서를 바꿨어요");
    else await run("/api/departments", "PUT", { clientId: selected, order }, "순서를 바꿨어요");
  }
  async function toggleHidden(kind: "client" | "dept", id: string, hidden: boolean) {
    const path = kind === "client" ? `/api/clients/${id}` : `/api/departments/${id}`;
    await run(path, "PATCH", { hidden: !hidden }, hidden ? "다시 보이게 했어요" : "숨겼어요");
  }
  async function remove(kind: "client" | "dept", id: string, name: string) {
    const extra = kind === "client" ? "\n이 고객사의 부서도 함께 지워져요." : "";
    if (!window.confirm(`'${name}'을(를) 지울까요?${extra}`)) return;
    const path = kind === "client" ? `/api/clients/${id}` : `/api/departments/${id}`;
    if ((await run(path, "DELETE", undefined, "지웠어요")) && kind === "client" && id === selected) setSelected(undefined);
  }

  // 쉬운 설명: 줄 하나 그리기. 컴포넌트가 아니라 함수로 불러서, 이름 수정 칸에 입력할 때 커서가 빠지지 않게 함
  function renderRow({
    kind,
    item,
    index,
    list,
    count,
    sub,
    active,
    onSelect,
  }: {
    kind: "client" | "dept";
    item: ClientRow | DepartmentRow;
    index: number;
    list: { id: string }[];
    count: number;
    sub?: string;
    active?: boolean;
    onSelect?: () => void;
  }) {
    const isEditing = editing?.kind === kind && editing.id === item.id;
    return (
      <li
        key={item.id}
        className={clsx(
          "flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2",
          active ? "border-brand-400 bg-brand-50" : "border-slate-200 bg-white",
          item.hidden && "opacity-60",
        )}
      >
        {isEditing ? (
          <form
            className="flex flex-1 items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void saveName();
            }}
          >
            <Input
              id={`rename-${item.id}`}
              aria-label="새 이름"
              autoFocus
              value={editing.name}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              className="py-1"
            />
            <Button size="sm" type="submit" disabled={busy}>
              저장
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setEditing(null)}>
              취소
            </Button>
          </form>
        ) : (
          <>
            <button type="button" onClick={onSelect} className={clsx("flex min-w-0 flex-1 flex-col text-left", !onSelect && "cursor-default")}>
              <span className="font-medium text-slate-900">
                {item.name}
                {item.hidden && <span className="ml-2 text-xs font-normal text-slate-500">숨김</span>}
              </span>
              <span className="text-xs text-slate-500">
                {sub ? `${sub} · ` : ""}시나리오 {count}개
              </span>
            </button>
            <div className="flex items-center gap-0.5">
              <Button size="sm" variant="ghost" aria-label="위로" disabled={busy || index === 0} onClick={() => void move(kind, list, index, -1)}>
                ▲
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label="아래로"
                disabled={busy || index === list.length - 1}
                onClick={() => void move(kind, list, index, 1)}
              >
                ▼
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing({ kind, id: item.id, name: item.name })}>
                이름 수정
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void toggleHidden(kind, item.id, item.hidden)}>
                {item.hidden ? "보이기" : "숨기기"}
              </Button>
              {count === 0 && (
                <Button size="sm" variant="ghost" className="text-rose-600" disabled={busy} onClick={() => void remove(kind, item.id, item.name)}>
                  지우기
                </Button>
              )}
            </div>
          </>
        )}
      </li>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardTitle>고객사</CardTitle>
        <form
          className="mb-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void addClient();
          }}
        >
          <Input id="new-client" aria-label="새 고객사 이름" placeholder="새 고객사 이름 (예: ○○도시공사)" value={newClient} onChange={(e) => setNewClient(e.target.value)} />
          <Button type="submit" disabled={busy || !newClient.trim()}>
            추가
          </Button>
        </form>
        {clients.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">아직 고객사가 없어요. 위에서 추가해 주세요.</p>
        ) : (
          <ul className="space-y-2">
            {clients.map((c, i) => (
              renderRow({
                kind: "client",
                item: c,
                index: i,
                list: clients,
                count: clientCounts[c.id] ?? 0,
                sub: `부서 ${departments.filter((d) => d.client_id === c.id).length}개`,
                active: c.id === selected,
                onSelect: () => setSelected(c.id),
              })
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardTitle>{client ? `${client.name}의 부서` : "부서"}</CardTitle>
        {!client ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">왼쪽에서 고객사를 골라 주세요.</p>
        ) : (
          <>
            <form
              className="mb-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void addDept();
              }}
            >
              <Input id="new-dept" aria-label="새 부서 이름" placeholder="새 부서 이름 (예: 주차관리부)" value={newDept} onChange={(e) => setNewDept(e.target.value)} />
              <Button type="submit" disabled={busy || !newDept.trim()}>
                추가
              </Button>
            </form>
            {depts.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">아직 부서가 없어요. 위에서 추가해 주세요.</p>
            ) : (
              <ul className="space-y-2">
                {depts.map((d, i) => (
                  renderRow({ kind: "dept", item: d, index: i, list: depts, count: deptCounts[d.id] ?? 0 })
                ))}
              </ul>
            )}
          </>
        )}
      </Card>
      {toast}
    </div>
  );
}
