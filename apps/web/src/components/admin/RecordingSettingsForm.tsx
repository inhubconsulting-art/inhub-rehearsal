"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: '녹음·음성 분석' 스위치 3개(관리자 테스트 / 연습하기 / 교육 차수)(2026-12-28).
 * 언제: 관리 → 녹음·음성 분석.
 * 리뷰 포인트: 켜진 곳의 음성 상담은 ① 시작 전 평소 목소리 3문장 읽기가 필수가 되고 ② 상담원·고객 목소리를 따로 녹음합니다.
 *   수강생 쪽(연습하기·교육 차수)은 동의 문구·개인정보 처리방침을 바꾸기 전에는 잠겨 있습니다.
 * =====================
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/Toast";

type Key = "preview" | "practice" | "cohort";
const ROWS: { key: Key; title: string; desc: string; student: boolean }[] = [
  { key: "preview", title: "관리자 테스트", desc: "관리 → 시나리오의 [테스트]로 하는 음성 상담", student: false },
  { key: "practice", title: "연습하기", desc: "수강생 개인 연습 음성 상담", student: true },
  { key: "cohort", title: "교육 차수", desc: "입장 코드로 들어온 교육 실습 음성 상담", student: true },
];

export function RecordingSettingsForm({ initial, studentReady }: { initial: Record<Key, boolean>; studentReady: boolean }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [toast, showToast] = useToast();

  async function toggle(key: Key) {
    const next = { ...v, [key]: !v[key] };
    setBusy(true);
    const res = await fetch("/api/admin/recording-settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const msg = res ? ((await res.json().catch(() => ({}))) as { error?: string }).error : null;
      return showToast(msg ?? "저장하지 못했습니다.", "error");
    }
    setV(next);
    showToast(next[key] ? "녹음을 켰어요 (새로 시작하는 상담부터)" : "녹음을 껐어요");
    router.refresh();
  }

  return (
    <>
    <ul className="divide-y divide-slate-100">
      {ROWS.map((r) => {
        const locked = r.student && !studentReady;
        const on = v[r.key];
        return (
          <li key={r.key} className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div>
              <p className="font-medium text-slate-900">{r.title}</p>
              <p className="text-sm text-slate-500">{r.desc}</p>
              {locked && <p className="mt-1 text-xs text-amber-700">동의 문구·개인정보 처리방침을 바꾼 뒤에 켤 수 있어요 (대표님 확인 필요).</p>}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={on}
              aria-label={`${r.title} 녹음`}
              disabled={busy || locked}
              onClick={() => void toggle(r.key)}
              className={clsx("relative h-6 w-11 shrink-0 rounded-full transition-colors", on ? "bg-brand-500" : "bg-slate-300", (busy || locked) && "opacity-50")}
            >
              <span className={clsx("absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all", on ? "left-[22px]" : "left-0.5")} />
            </button>
          </li>
        );
      })}
    </ul>
    {toast}
    </>
  );
}
