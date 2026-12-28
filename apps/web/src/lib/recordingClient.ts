/**
 * ===== 쉬운 설명 =====
 * 무엇: 브라우저에서 녹음 파일을 보관함에 올리는 도우미(2026-12-28).
 *   서버(/api/sessions/[id]/recording)에서 '서명된 업로드 주소'를 받아, 파일을 보관함에 직접 올립니다(우리 서버를 거치지 않음).
 * 언제: 녹음이 켜진 음성 상담 — 통화 녹음 조각(10초마다), 시작 전 평소 목소리 3문장.
 * 리뷰 포인트: 올리기에 실패해도 상담은 그대로 진행됩니다(녹음 일부만 빠짐). 실패는 개발자 도구 Console 에만 남깁니다.
 * =====================
 */
import { browserClient } from "@/lib/supabase/client";

/** 이 브라우저가 녹음할 수 있는 형식 (크롬·엣지: webm/opus, 사파리: mp4) */
export function pickRecordingFormat(): { mimeType: string; ext: "webm" | "mp4" | "ogg" } | null {
  if (typeof MediaRecorder === "undefined") return null;
  const options: { mimeType: string; ext: "webm" | "mp4" | "ogg" }[] = [
    { mimeType: "audio/webm;codecs=opus", ext: "webm" },
    { mimeType: "audio/webm", ext: "webm" },
    { mimeType: "audio/mp4", ext: "mp4" },
    { mimeType: "audio/ogg;codecs=opus", ext: "ogg" },
  ];
  return options.find((o) => MediaRecorder.isTypeSupported(o.mimeType)) ?? null;
}

export async function uploadRecordingPiece(opts: {
  sessionId: string;
  kind: "learner" | "customer" | "baseline";
  index: number;
  blob: Blob;
  format: { mimeType: string; ext: "webm" | "mp4" | "ogg" };
  startedAt?: number;
}): Promise<boolean> {
  try {
    const res = await fetch(`/api/sessions/${opts.sessionId}/recording`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: opts.kind,
        index: opts.index,
        ext: opts.format.ext,
        mimeType: opts.format.mimeType,
        startedAt: opts.startedAt,
      }),
      keepalive: true,
    });
    if (!res.ok) {
      console.warn("[녹음] 업로드 주소를 받지 못함", await res.text().catch(() => ""));
      return false;
    }
    const { path, token } = (await res.json()) as { path: string; token: string };
    const { error } = await browserClient()
      .storage.from("recordings")
      .uploadToSignedUrl(path, token, opts.blob, { contentType: opts.format.mimeType.split(";")[0], upsert: true });
    if (error) {
      console.warn("[녹음] 올리기 실패", error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.warn("[녹음] 올리기 오류", e);
    return false;
  }
}
