"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: '내 멘트 고쳐 보기' 화면의 움직이는 부분(2026-12-28).
 *   대화 전체가 순서대로 나오고(고객 말은 흐리게), 내 말마다 '고쳐 쓰기'를 누르면 원래 말이 채워진 입력칸이 열립니다.
 *   원래 말과 다르게 고친 줄이 1개 이상이면 '리포트 보기'를 누를 수 있습니다.
 * 언제: 연습하기·관리자 테스트 상담이 끝난 직후.
 * 리뷰 포인트: 이 화면에서는 AI 제안이나 쿠션어 개수 같은 표시를 일부러 보여 주지 않습니다(스스로 생각해 보는 시간).
 *         비교는 리포트에서 판도라 제안과 합니다.
 * =====================
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/Toast";
import { speedMark } from "@/lib/speedClient";
import { Button, Card } from "@/components/ui";

interface Line {
  seq: number;
  role: "learner" | "customer";
  content: string;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

export function RewriteForm({ sessionId, lines }: { sessionId: string; lines: Line[] }) {
  const router = useRouter();
  const [toast, showToast] = useToast();
  /** 고쳐 쓰는 중인 줄: seq → 지금 입력한 문장 */
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);

  const original = new Map(lines.map((l) => [l.seq, l.content]));
  const changed = Object.entries(drafts).filter(([seq, text]) => norm(text) && norm(text) !== norm(original.get(Number(seq)) ?? ""));

  async function submit() {
    if (changed.length === 0) return;
    setBusy(true);
    speedMark("고쳐 보기 → 리포트 보기 버튼"); // 쉬운 설명(12/31): 리포트 화면까지 걸린 시간 기록
    const res = await fetch(`/api/sessions/${sessionId}/rewrites`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: changed.map(([seq, text]) => ({ seq: Number(seq), text })) }),
    }).catch(() => null);
    if (!res?.ok) {
      setBusy(false);
      const msg = res ? ((await res.json().catch(() => ({}))) as { error?: string }).error : null;
      return showToast(msg ?? "저장하지 못했습니다. 다시 눌러 주세요.", "error");
    }
    router.replace(`/learn/report/${sessionId}`);
  }

  return (
    <div className="space-y-4 pb-24">
      <Card className="space-y-3">
        {lines.map((l) => {
          if (l.role === "customer") {
            return (
              <div key={l.seq} className="grid grid-cols-[3.5rem_1fr] gap-3 text-sm text-slate-400">
                <span className="pt-0.5 text-xs">고객</span>
                <p className="whitespace-pre-wrap">{l.content}</p>
              </div>
            );
          }
          const editing = drafts[l.seq] !== undefined;
          const isChanged = editing && norm(drafts[l.seq]) !== "" && norm(drafts[l.seq]) !== norm(l.content);
          return (
            <div key={l.seq} className="grid grid-cols-[3.5rem_1fr] gap-3 text-sm">
              <span className="pt-0.5 text-xs font-semibold text-slate-600">나 #{l.seq}</span>
              {editing ? (
                <div className={clsx("space-y-2 rounded-lg border p-3", isChanged ? "border-brand-400 bg-brand-50" : "border-slate-300 bg-slate-50")}>
                  <p className="whitespace-pre-wrap text-slate-500 line-through decoration-slate-400">{l.content}</p>
                  <label htmlFor={`rw-${l.seq}`} className="sr-only">
                    #{l.seq} 고친 문장
                  </label>
                  <textarea
                    id={`rw-${l.seq}`}
                    autoFocus
                    rows={3}
                    maxLength={1000}
                    value={drafts[l.seq]}
                    onChange={(e) => setDrafts((p) => ({ ...p, [l.seq]: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-500">{isChanged ? "고친 줄이에요" : "원래 말과 같아요. 더 긍정적으로 바꿔 보세요."}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      type="button"
                      onClick={() =>
                        setDrafts((p) => {
                          const n = { ...p };
                          delete n[l.seq];
                          return n;
                        })
                      }
                    >
                      고치기 취소
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="flex-1 whitespace-pre-wrap text-slate-900">{l.content}</p>
                  <Button size="sm" variant="secondary" type="button" onClick={() => setDrafts((p) => ({ ...p, [l.seq]: l.content }))}>
                    고쳐 쓰기
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </Card>

      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-3">
          <span className="text-sm text-slate-600">
            고친 줄 <b className="text-slate-900">{changed.length}개</b>
            <span className="ml-2 text-slate-400">· 판도라는 지금 원래 말로 채점하고 있어요</span>
          </span>
          <Button className="ml-auto" disabled={busy || changed.length === 0} onClick={() => void submit()}>
            {busy ? "저장 중…" : changed.length === 0 ? "1줄 이상 고치면 리포트를 볼 수 있어요" : "리포트 보기"}
          </Button>
        </div>
      </div>
      {toast}
    </div>
  );
}
