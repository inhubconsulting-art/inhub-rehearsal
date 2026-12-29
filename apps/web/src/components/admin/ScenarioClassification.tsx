"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 편집 화면의 '분야 · 고객사 · 부서' 드롭다운 세 개.
 *   고객사·부서는 손으로 적지 않고 '고객사·부서' 관리 목록에서 고릅니다. 맨 아래 '+ 새로 추가'로 바로 추가할 수도 있습니다.
 * 언제: 관리자 → 시나리오 만들기·편집.
 * 리뷰 포인트: 부서 드롭다운에는 고른 고객사의 부서만 나옵니다. 고객사를 바꾸면 부서는 비워집니다.
 *         숨긴 고객사·부서는 목록에서 빠지지만, 이 시나리오가 이미 쓰고 있으면 그대로 보입니다.
 * =====================
 */
import { useState } from "react";
import { SCENARIO_CATEGORIES, SCENARIO_CATEGORY_LABELS, type ClientRow, type DepartmentRow, type ScenarioCategory } from "@inhub/shared";
import { Button, Field, Input, Select } from "@/components/ui";

export interface ClassificationValue {
  category: ScenarioCategory;
  clientId: string | null;
  departmentId: string | null;
}

const ADD = "__add__";

export function ScenarioClassification({
  value,
  onChange,
  clients,
  departments,
  onAddClient,
  onAddDepartment,
}: {
  value: ClassificationValue;
  onChange: (v: ClassificationValue) => void;
  clients: ClientRow[];
  departments: DepartmentRow[];
  onAddClient: (c: ClientRow) => void;
  onAddDepartment: (d: DepartmentRow) => void;
}) {
  const [adding, setAdding] = useState<"client" | "dept" | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const clientOpts = clients.filter((c) => !c.hidden || c.id === value.clientId);
  const deptOpts = departments.filter((d) => d.client_id === value.clientId && (!d.hidden || d.id === value.departmentId));

  async function add() {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setError(null);
    const isClient = adding === "client";
    const res = await fetch(isClient ? "/api/clients" : "/api/departments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(isClient ? { name: n } : { clientId: value.clientId, name: n }),
    }).catch(() => null);
    const json = res ? ((await res.json().catch(() => ({}))) as { error?: string; client?: ClientRow; department?: DepartmentRow }) : {};
    setBusy(false);
    if (!res?.ok) return setError(json.error ?? "추가하지 못했습니다.");
    if (isClient && json.client) {
      onAddClient(json.client);
      onChange({ ...value, clientId: json.client.id, departmentId: null });
    } else if (json.department) {
      onAddDepartment(json.department);
      onChange({ ...value, departmentId: json.department.id });
    }
    setAdding(null);
    setName("");
  }

  return (
    <div className="space-y-2 md:col-span-2">
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="분야" hint={value.category === "leadership" ? "AI가 구성원(팀원) 역할로 원온원 코칭 면담을 해요. 채점은 판도라가 리더십 엑셀 평가표로 해요." : undefined}>
          <Select id="cls-category" value={value.category} onChange={(e) => onChange({ ...value, category: e.target.value as ScenarioCategory })}>
            {SCENARIO_CATEGORIES.map((x) => (
              <option key={x} value={x}>
                {SCENARIO_CATEGORY_LABELS[x]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="고객사">
          <Select
            id="cls-client"
            value={value.clientId ?? ""}
            onChange={(e) => {
              if (e.target.value === ADD) return setAdding("client");
              onChange({ ...value, clientId: e.target.value || null, departmentId: null });
            }}
          >
            <option value="">미분류</option>
            {clientOpts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.hidden ? " (숨김)" : ""}
              </option>
            ))}
            <option value={ADD}>+ 새 고객사 추가…</option>
          </Select>
        </Field>
        <Field label="부서" hint={!value.clientId ? "고객사를 먼저 골라 주세요." : undefined}>
          <Select
            id="cls-dept"
            value={value.departmentId ?? ""}
            disabled={!value.clientId}
            onChange={(e) => {
              if (e.target.value === ADD) return setAdding("dept");
              onChange({ ...value, departmentId: e.target.value || null });
            }}
          >
            <option value="">미분류</option>
            {deptOpts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
                {d.hidden ? " (숨김)" : ""}
              </option>
            ))}
            {value.clientId && <option value={ADD}>+ 새 부서 추가…</option>}
          </Select>
        </Field>
      </div>
      {adding && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-brand-200 bg-brand-50 p-3">
          <span className="text-sm font-medium text-slate-700">{adding === "client" ? "새 고객사" : "새 부서"}</span>
          <Input
            id="cls-new-name"
            aria-label={adding === "client" ? "새 고객사 이름" : "새 부서 이름"}
            autoFocus
            className="max-w-xs"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void add();
              }
            }}
          />
          <Button size="sm" type="button" disabled={busy || !name.trim()} onClick={() => void add()}>
            추가
          </Button>
          <Button
            size="sm"
            variant="ghost"
            type="button"
            onClick={() => {
              setAdding(null);
              setName("");
              setError(null);
            }}
          >
            취소
          </Button>
          {error && <span className="text-sm text-rose-700">{error}</span>}
          <span className="w-full text-xs text-slate-500">추가하면 관리 → 고객사·부서 목록에도 바로 생겨요.</span>
        </div>
      )}
    </div>
  );
}
