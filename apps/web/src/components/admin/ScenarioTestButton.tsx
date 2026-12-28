"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 목록 줄마다 있는 '테스트' 버튼. 편집 화면에 들어가지 않고 바로 텍스트 상담(관리자 미리보기)을 시작합니다.
 * 언제: 관리자 → 시나리오 목록의 마지막 단계(표).
 * 리뷰 포인트: 편집 화면 아래쪽 '테스트 (텍스트)'와 같은 서버 창구(/api/scenarios/[id]/preview)를 씁니다. 이용권은 차감되지 않습니다.
 * =====================
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui";

export function ScenarioTestButton({ scenarioId }: { scenarioId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [toast, showToast] = useToast();
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const res = await fetch(`/api/scenarios/${scenarioId}/preview`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: "text" }),
          }).catch(() => null);
          const json = res ? ((await res.json().catch(() => ({}))) as { sessionId?: string; error?: string }) : {};
          if (!res?.ok || !json.sessionId) {
            setBusy(false);
            return showToast(json.error ?? "테스트를 시작하지 못했습니다.", "error");
          }
          router.push(`/learn/session/${json.sessionId}`);
        }}
      >
        {busy ? "여는 중…" : "테스트"}
      </Button>
      {toast}
    </>
  );
}
