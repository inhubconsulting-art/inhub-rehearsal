"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 상담 시작 전 '평소 목소리 3문장 읽기'(2026-12-28). 마이크 점검을 겸합니다.
 *   1문장은 내 이름이 들어간 자기소개, 2문장은 일상 문장입니다. 문장마다 [읽기 시작] → 읽기 → [다 읽었어요].
 *   목소리가 1.5초 이상 들려야 통과이고, 3문장을 다 통과해야 상담을 시작할 수 있습니다.
 * 언제: 녹음 스위치가 켜진 음성 상담의 브리핑 화면(지금은 관리자 테스트만). 꺼진 상담은 지금처럼 마이크 점검만 합니다.
 * 리뷰 포인트: 판도라가 이 목소리를 '평소 높이(기준 0)'로 삼아 응대 중 목소리가 한 톤 높은지·단조로운지를 봅니다.
 *   그래서 응대 말투가 아니라 친구에게 말하듯 편하게 읽어 달라고 안내합니다. 통화와 같은 마이크 설정으로 녹음합니다.
 * =====================
 */
import { useCallback, useEffect, useRef, useState } from "react";
import clsx from "clsx";
import { pickRecordingFormat } from "@/lib/recordingClient";
import { Button } from "@/components/ui";

/** 문장마다 목소리가 이만큼(ms) 들려야 통과 */
const MIN_VOICED_MS = 1500;

export interface BaselineResult {
  blobs: Blob[];
  format: { mimeType: string; ext: "webm" | "mp4" | "ogg" };
}

type Status = "idle" | "recording" | "ok" | "retry";

export function BaselineReader({ name, onDone }: { name: string; onDone: (r: BaselineResult | null) => void }) {
  const sentences = [
    `안녕하세요, 저는 ${name || "상담원"}입니다.`,
    "오늘 점심은 뭐 먹을지 아직 고민 중이에요.",
    "주말에는 집에서 푹 쉬면서 영화를 봤어요.",
  ];
  const [status, setStatus] = useState<Status[]>(["idle", "idle", "idle"]);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const blobsRef = useRef<(Blob | null)[]>([null, null, null]);
  const micRef = useRef<{ stream: MediaStream; ctx: AudioContext; analyser: AnalyserNode } | null>(null);
  const activeRef = useRef<{ i: number; rec: MediaRecorder; chunks: Blob[]; voicedMs: number; timer: ReturnType<typeof setInterval> } | null>(null);
  const format = useRef(typeof window === "undefined" ? null : pickRecordingFormat());

  const closeMic = useCallback(() => {
    micRef.current?.stream.getTracks().forEach((t) => t.stop());
    void micRef.current?.ctx.close().catch(() => {});
    micRef.current = null;
  }, []);
  useEffect(() => () => {
    if (activeRef.current) clearInterval(activeRef.current.timer);
    closeMic();
  }, [closeMic]);

  const setOne = (i: number, s: Status) => setStatus((prev) => prev.map((x, j) => (j === i ? s : x)));

  async function begin(i: number) {
    setError(null);
    if (!format.current) return setError("이 브라우저는 녹음을 지원하지 않아요. 크롬이나 엣지에서 다시 열어 주세요.");
    if (activeRef.current) return;
    try {
      if (!micRef.current) {
        // 통화와 같은 마이크 설정 (메아리·잡음 제거, 자동 음량)
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const ctx = new AudioContext();
        void ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        micRef.current = { stream, ctx, analyser };
      }
    } catch {
      return setError("마이크를 사용할 수 없어요. 주소창의 마이크 권한을 허용해 주세요.");
    }
    const { stream, analyser } = micRef.current;
    const rec = new MediaRecorder(stream, { mimeType: format.current.mimeType, audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    // 쉬운 설명: 50ms마다 소리 크기를 재서, 조용할 때보다 확실히 크면 '목소리 들림'으로 셈
    const buf = new Float32Array(analyser.fftSize);
    let floor = 0.003;
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const lv = Math.sqrt(sum / buf.length);
      setLevel(Math.min(1, lv * 12));
      const voiced = lv > Math.max(0.01, floor * 3);
      if (voiced && activeRef.current) activeRef.current.voicedMs += 50;
      else floor = floor * 0.95 + lv * 0.05;
    }, 50);
    activeRef.current = { i, rec, chunks, voicedMs: 0, timer };
    rec.start();
    setOne(i, "recording");
  }

  function finish() {
    const a = activeRef.current;
    if (!a) return;
    activeRef.current = null;
    clearInterval(a.timer);
    setLevel(0);
    a.rec.onstop = () => {
      const ok = a.voicedMs >= MIN_VOICED_MS && a.chunks.length > 0;
      blobsRef.current[a.i] = ok ? new Blob(a.chunks, { type: format.current!.mimeType }) : null;
      setOne(a.i, ok ? "ok" : "retry");
      const all = blobsRef.current.every(Boolean);
      if (all) closeMic();
      onDone(all ? { blobs: blobsRef.current as Blob[], format: format.current! } : null);
    };
    a.rec.stop();
  }

  const doneCount = status.filter((s) => s === "ok").length;
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3 text-sm">
      <div className="flex items-center justify-between">
        <span className="font-medium">평소 목소리 3문장 읽기</span>
        <span className={clsx("text-xs", doneCount === 3 ? "text-emerald-600" : "text-slate-500")}>{doneCount}/3</span>
      </div>
      <p className="text-xs text-slate-500">
        응대 말투가 아니라 <b>친구에게 말하듯 편하게</b> 읽어 주세요. 평소 목소리와 응대 목소리를 비교하는 데 써요(마이크 점검도 함께 돼요).
      </p>
      <ol className="space-y-2">
        {sentences.map((text, i) => {
          const st = status[i];
          const canStart = !status.includes("recording") && (i === 0 || status[i - 1] === "ok");
          return (
            <li key={i} className={clsx("rounded-md border px-3 py-2", st === "ok" ? "border-emerald-300 bg-emerald-50" : st === "recording" ? "border-brand-400 bg-brand-50" : "border-slate-200")}>
              <p className="font-medium text-slate-900">
                {i + 1}. &ldquo;{text}&rdquo;
              </p>
              {st === "recording" && (
                <div className="mt-2 h-1.5 overflow-hidden rounded bg-slate-100" aria-hidden>
                  <div className="h-full bg-emerald-500 transition-all" style={{ width: `${level * 100}%` }} />
                </div>
              )}
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className={clsx("text-xs", st === "retry" ? "text-rose-600" : st === "ok" ? "text-emerald-700" : "text-slate-500")}>
                  {st === "ok" ? "✓ 됐어요" : st === "retry" ? "목소리가 잘 안 들렸어요. 조금 더 크게 다시 읽어 주세요." : st === "recording" ? "읽고 나서 '다 읽었어요'를 눌러 주세요" : ""}
                </span>
                {st === "recording" ? (
                  <Button size="sm" onClick={finish}>
                    다 읽었어요
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" disabled={!canStart && st !== "retry"} onClick={() => void begin(i)}>
                    {st === "ok" || st === "retry" ? "다시 읽기" : "읽기 시작"}
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {error && <p className="text-xs text-rose-600">{error}</p>}
    </div>
  );
}
