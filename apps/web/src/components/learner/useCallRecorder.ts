"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 상담 녹음기(2026-12-28). 상담원 목소리와 AI 고객 목소리를 '따로' 녹음해서 10초마다 조각으로 보관함에 올립니다.
 *   창이 갑자기 닫혀도 그때까지 올린 조각은 남습니다. 통화가 끝나면 마지막 조각까지 올린 뒤 다음 화면으로 넘어갑니다.
 * 언제: 녹음 스위치가 켜진 음성 상담(지금은 관리자 테스트만). 세 연결 방식(OpenAI, GPT-Live, Gemini) 모두 같은 방식입니다.
 * 리뷰 포인트:
 *  - 녹음은 판도라의 피치 분석(음성과 전달력 채점)과 관리자 다시 듣기에만 씁니다.
 *  - 녹음 시작 시각을 함께 남겨서, 판도라가 대화 줄과 녹음 시간을 맞출 수 있게 합니다.
 *  - 통화가 중간에 다시 연결되면 녹음은 처음 연결분만 남습니다(다시 연결은 드물어서 단순하게 둠).
 * =====================
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { pickRecordingFormat, uploadRecordingPiece } from "@/lib/recordingClient";

const SLICE_MS = 10_000;

export function useCallRecorder(sessionId: string, enabled: boolean) {
  const [recording, setRecording] = useState(false);
  const recRef = useRef<{ learner: MediaRecorder; customer: MediaRecorder } | null>(null);
  /** 올리는 중인 조각들 (끝날 때 다 올라갈 때까지 기다림) */
  const pendingRef = useRef<Set<Promise<unknown>>>(new Set());
  const stoppedRef = useRef(false);

  const attach = useCallback(
    (streams: { mic: MediaStream; remote: MediaStream }) => {
      if (!enabled || recRef.current || stoppedRef.current) return;
      const format = pickRecordingFormat();
      if (!format) return console.warn("[녹음] 이 브라우저는 녹음을 지원하지 않습니다.");
      const startedAt = Date.now();
      const make = (kind: "learner" | "customer", stream: MediaStream) => {
        const r = new MediaRecorder(new MediaStream(stream.getAudioTracks()), { mimeType: format.mimeType, audioBitsPerSecond: 32_000 });
        let index = 0;
        r.ondataavailable = (e) => {
          if (!e.data || e.data.size === 0) return;
          index += 1;
          const p = uploadRecordingPiece({ sessionId, kind, index, blob: e.data, format, startedAt: index === 1 ? startedAt : undefined });
          pendingRef.current.add(p);
          void p.finally(() => pendingRef.current.delete(p));
        };
        r.start(SLICE_MS);
        return r;
      };
      try {
        recRef.current = { learner: make("learner", streams.mic), customer: make("customer", streams.remote) };
        setRecording(true);
      } catch (e) {
        console.warn("[녹음] 시작하지 못함", e);
      }
    },
    [enabled, sessionId],
  );

  /** 녹음을 멈추고 마지막 조각까지 올림 (최대 6초 기다림) */
  const stop = useCallback(async () => {
    stoppedRef.current = true;
    const rec = recRef.current;
    recRef.current = null;
    setRecording(false);
    if (rec) {
      const stopped = (r: MediaRecorder) =>
        new Promise<void>((resolve) => {
          if (r.state === "inactive") return resolve();
          r.addEventListener("stop", () => resolve(), { once: true });
          try {
            r.stop();
          } catch {
            resolve();
          }
        });
      await Promise.race([Promise.all([stopped(rec.learner), stopped(rec.customer)]), new Promise((r) => setTimeout(r, 1500))]);
    }
    await Promise.race([Promise.allSettled([...pendingRef.current]), new Promise((r) => setTimeout(r, 6000))]);
  }, []);

  // 화면을 떠날 때 녹음기 정리 (마지막 조각은 keepalive 로 최대한 올림)
  useEffect(
    () => () => {
      const rec = recRef.current;
      recRef.current = null;
      for (const r of rec ? [rec.learner, rec.customer] : []) {
        try {
          if (r.state !== "inactive") r.stop();
        } catch {}
      }
    },
    [],
  );

  return { attach, stop, recording };
}
