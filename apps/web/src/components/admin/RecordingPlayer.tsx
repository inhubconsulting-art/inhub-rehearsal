"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: (관리자만) 녹음 다시 듣기(2026-12-28). 상담원 목소리·고객 목소리·평소 목소리 3문장을 따로 들을 수 있습니다.
 *   [녹음 불러오기]를 누르면 보관함에서 10초 조각들을 받아 하나로 이어 붙여 재생합니다.
 * 언제: 녹음이 켜진 상담의 리포트 화면(관리자가 볼 때만).
 * 리뷰 포인트: 피치 분석 기준값을 맞출 때 사람이 직접 들어 보는 용도입니다. 수강생에게는 보이지 않습니다.
 * =====================
 */
import { useEffect, useState } from "react";
import { Button, Card, CardTitle } from "@/components/ui";

type Kind = "learner" | "customer" | "baseline";
const LABEL: Record<Kind, string> = { learner: "상담원 목소리", customer: "고객 목소리", baseline: "평소 목소리 3문장" };

export function RecordingPlayer({ sessionId }: { sessionId: string }) {
  const [urls, setUrls] = useState<Partial<Record<Kind, string[]>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => () => {
      for (const list of Object.values(urls ?? {})) list?.forEach((u) => URL.revokeObjectURL(u));
    },
    [urls],
  );

  async function load() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/sessions/${sessionId}/recording`);
      const j = (await res.json()) as Record<Kind, string[]> & { error?: string };
      if (!res.ok) throw new Error(j.error ?? "녹음을 불러오지 못했습니다.");
      const out: Partial<Record<Kind, string[]>> = {};
      for (const kind of ["learner", "customer"] as const) {
        if (!j[kind]?.length) continue;
        // 쉬운 설명: 10초 조각을 순서대로 이어 붙이면 하나의 녹음 파일이 됨
        const parts = await Promise.all(j[kind].map((u) => fetch(u).then((r) => r.blob())));
        out[kind] = [URL.createObjectURL(new Blob(parts, { type: parts[0]?.type || "audio/webm" }))];
      }
      if (j.baseline?.length) {
        const parts = await Promise.all(j.baseline.map((u) => fetch(u).then((r) => r.blob())));
        out.baseline = parts.map((p) => URL.createObjectURL(p));
      }
      if (!out.learner && !out.customer && !out.baseline) throw new Error("이 상담에는 저장된 녹음이 없어요.");
      setUrls(out);
    } catch (e) {
      setError(e instanceof Error ? e.message : "녹음을 불러오지 못했습니다.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="no-print">
      <CardTitle
        right={
          !urls && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void load()}>
              {busy ? "불러오는 중…" : "녹음 불러오기"}
            </Button>
          )
        }
      >
        녹음 다시 듣기 <span className="text-xs font-normal text-slate-500">· 관리자만 보여요</span>
      </CardTitle>
      {error && <p className="text-sm text-rose-600">{error}</p>}
      {urls && (
        <div className="space-y-3">
          {(["learner", "customer", "baseline"] as const).map((k) =>
            urls[k] ? (
              <div key={k} className="space-y-1">
                <p className="text-sm font-medium text-slate-700">{LABEL[k]}</p>
                {urls[k]!.map((u, i) => (
                  <audio key={u} controls preload="metadata" src={u} className="w-full" aria-label={`${LABEL[k]} ${i + 1}`} />
                ))}
              </div>
            ) : null,
          )}
        </div>
      )}
    </Card>
  );
}
