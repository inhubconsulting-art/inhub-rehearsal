"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 대화 방식(음성/텍스트) 선택, 마이크 점검, '고객 연결하기' 버튼.
 * 언제: 브리핑 화면 오른쪽.
 * 리뷰 포인트: 마이크 점검 안내 문구와 '먼저 인사해 주세요' 안내가 적절한지 확인하세요(PRD L-23).
 *         개인 연습(practice)일 때는 '시작 · 이용권 1회 차감'으로 바뀌고, 남은 이용권이 없으면 이용권 화면으로 안내합니다.
 *         (2026-12-28) 시작 버튼을 누르면 15초 동안 브리핑을 한 번 더 크게 보여 주고 자동으로 연결합니다. [바로 시작]으로 건너뛸 수 있고,
 *         [취소]로 돌아갈 수 있습니다. 상담(제한 시간)은 연결되는 순간 만들어지므로 읽는 15초는 상담 시간에서 빠지지 않습니다.
 *         관리자 테스트(preview)도 같은 화면을 씁니다(이용권 차감 없음).
 *         (2026-12-28) 녹음 스위치가 켜진 음성 상담은 마이크 점검 대신 '평소 목소리 3문장 읽기'(BaselineReader)를 해야 시작할 수 있고,
 *         연결 직후 그 3문장 녹음을 보관함에 올립니다(판도라 피치 분석의 기준점).
 * =====================
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ConversationMode, LearnerScenarioView } from "@inhub/shared";
import { Button, ErrorText } from "@/components/ui";
import { BriefingCard } from "@/components/learner/BriefingCard";
import { BaselineReader, type BaselineResult } from "@/components/learner/BaselineReader";
import { uploadRecordingPiece } from "@/lib/recordingClient";
import { speedMark, speedReport } from "@/lib/speedClient";

/** 시작 전 브리핑을 다시 보여 주는 시간(초) */
const READ_SECONDS = 15;

/** 대화 방식 선택 + 마이크 점검 (PRD L-23) + 시작 */
export function StartScenario({
  cohortId,
  scenarioId,
  allowedModes,
  channel,
  running,
  practice,
  view,
  preview,
  initialMode,
  recordVoice,
  learnerName,
}: {
  /** 개인 연습이면 비워 둠 */
  cohortId?: string;
  scenarioId: string;
  allowedModes: ConversationMode[];
  channel: "phone" | "chat";
  running: boolean;
  /** 개인 연습(이용권 차감)일 때: 남은 횟수 (DB 준비 전이면 null) */
  practice?: { balance: number | null };
  /** 시작 전 15초 동안 다시 보여 줄 브리핑 */
  view: LearnerScenarioView;
  /** 관리자 테스트(미리보기 상담, 이용권 차감 없음) */
  preview?: boolean;
  /** 처음 선택된 대화 방식 (관리자 테스트 버튼에서 넘어올 때) */
  initialMode?: ConversationMode;
  /** 음성 상담을 녹음하는지 (녹음 스위치). 켜져 있으면 평소 목소리 3문장 읽기가 필수 */
  recordVoice?: boolean;
  /** 평소 목소리 첫 문장에 넣을 내 이름 */
  learnerName?: string;
}) {
  const router = useRouter();
  const preferred: ConversationMode =
    initialMode && allowedModes.includes(initialMode)
      ? initialMode
      : channel === "phone" && allowedModes.includes("voice")
        ? "voice"
        : allowedModes[0];
  const [mode, setMode] = useState<ConversationMode>(preferred);
  /** 시작 전 브리핑 카운트다운 (null 이면 안 보임) */
  const [countdown, setCountdown] = useState<number | null>(null);
  /** 평소 목소리 3문장 녹음 (다 읽으면 채워짐) */
  const [baseline, setBaseline] = useState<BaselineResult | null>(null);
  const needBaseline = Boolean(recordVoice) && mode === "voice";
  const baselineMissing = needBaseline && !baseline;
  const [micOk, setMicOk] = useState<boolean | null>(null);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cleanup = useRef<() => void>(() => {});

  useEffect(() => () => cleanup.current(), []);

  async function testMic() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      let raf = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setLevel(Math.min(1, peak / 64));
        raf = requestAnimationFrame(tick);
      };
      tick();
      setMicOk(true);
      cleanup.current = () => {
        cancelAnimationFrame(raf);
        stream.getTracks().forEach((t) => t.stop());
        ctx.close();
      };
    } catch {
      setMicOk(false);
      setError("마이크를 사용할 수 없습니다. 브라우저 주소창의 마이크 권한을 허용하거나 텍스트 모드를 선택하세요.");
    }
  }

  // 쉬운 설명: 시작 버튼 → 브리핑 15초 → 자동 연결. 마이크 점검은 여기서 닫음(통화가 마이크를 새로 엶)
  function start() {
    setError(null);
    cleanup.current();
    setCountdown(READ_SECONDS);
  }

  useEffect(() => {
    if (countdown === null || busy) return;
    if (countdown <= 0) {
      void connect();
      return;
    }
    const t = setTimeout(() => setCountdown((c) => (c === null ? null : c - 1)), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countdown, busy]);

  async function connect() {
    if (busy) return;
    setBusy(true);
    setError(null);
    speedMark("연결하기(카운트다운 끝)"); // 쉬운 설명(12/31): 연결 → 실습 화면까지 걸린 시간 기록
    const t0 = Date.now();
    const url = preview ? `/api/scenarios/${scenarioId}/preview` : practice ? "/api/practice/sessions" : "/api/sessions";
    const body = preview ? { mode } : practice ? { scenarioId, mode } : { cohortId, scenarioId, mode };
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const json = res ? ((await res.json().catch(() => ({}))) as { sessionId?: string; error?: string }) : {};
    speedReport("연결하기: 상담 만들기(서버)", Date.now() - t0);
    if (!res?.ok || !json.sessionId) {
      setBusy(false);
      setCountdown(null);
      return setError(json.error ?? "연결하지 못했습니다. 다시 시도해 주세요.");
    }
    // 쉬운 설명: 평소 목소리 3문장을 이 상담의 녹음 보관함에 올린 뒤 통화로 넘어감 (최대 8초 기다림, 실패해도 진행)
    const t1 = Date.now();
    if (needBaseline && baseline) {
      const sid = json.sessionId;
      await Promise.race([
        Promise.allSettled(
          baseline.blobs.map((blob, i) => uploadRecordingPiece({ sessionId: sid, kind: "baseline", index: i + 1, blob, format: baseline.format })),
        ),
        new Promise((r) => setTimeout(r, 8000)),
      ]);
      speedReport("연결하기: 평소 목소리 3문장 올리기", Date.now() - t1);
    }
    router.push(`/learn/session/${json.sessionId}`);
  }

  return (
    <div className="space-y-4">
      <h3 className="font-semibold">대화 방식</h3>
      <div className="grid gap-2">
        {allowedModes.includes("voice") && (
          <ModeOption checked={mode === "voice"} onClick={() => setMode("voice")} title="음성 통화" desc="마이크로 말하고 AI 고객의 목소리로 듣습니다. 헤드셋을 권장합니다." />
        )}
        {allowedModes.includes("text") && (
          <ModeOption checked={mode === "text"} onClick={() => setMode("text")} title="텍스트 채팅" desc="채팅으로 응대합니다." />
        )}
      </div>

      {needBaseline && <BaselineReader name={learnerName ?? ""} onDone={setBaseline} />}

      {mode === "voice" && !needBaseline && (
        <div className="rounded-lg border border-slate-200 p-3 text-sm">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-medium">마이크 점검</span>
            <Button size="sm" variant="secondary" onClick={testMic}>
              {micOk ? "다시 점검" : "점검하기"}
            </Button>
          </div>
          {micOk && (
            <>
              <div className="h-2 overflow-hidden rounded bg-slate-100">
                <div className="h-full bg-emerald-500 transition-all" style={{ width: `${level * 100}%` }} />
              </div>
              <p className="mt-1 text-xs text-slate-500">말해 보세요. 막대가 움직이면 정상입니다.</p>
            </>
          )}
        </div>
      )}

      <ErrorText>{error}</ErrorText>
      {practice ? (
        <>
          <Button size="lg" className="w-full" onClick={start} disabled={busy || baselineMissing || practice.balance === 0 || practice.balance === null}>
            {busy ? "연결 중…" : practice.balance === null ? "개인 연습 준비 중" : practice.balance === 0 ? "남은 이용권이 없어요" : "시작 · 이용권 1회 차감"}
          </Button>
          <p className="text-xs text-slate-500">
            남은 이용권 <b className="text-slate-700">{practice.balance ?? "-"}회</b> · 중간에 끝내도 1회가 차감돼요.{" "}
            <Link href="/pass" className="text-brand-600 underline">
              이용권 보기
            </Link>
          </p>
        </>
      ) : (
        <Button size="lg" className="w-full" onClick={start} disabled={busy || !running || baselineMissing}>
          {!running ? "지금은 실습 시간이 아닙니다" : busy ? "연결 중…" : baselineMissing ? "마이크 점검 3문장을 먼저 읽어 주세요" : "고객 연결하기"}
        </Button>
      )}
      <p className="text-xs text-slate-500">연결되면 상담원인 여러분이 먼저 인사해 주세요.</p>

      {countdown !== null && (
        <div role="dialog" aria-modal="true" aria-labelledby="pre-call-title" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
              <div>
                <h2 id="pre-call-title" className="text-lg font-bold">
                  {view.title}
                </h2>
                <p className="text-sm text-slate-500">
                  {busy ? "연결하고 있어요…" : <>고객 정보를 읽어 보세요. <b className="text-brand-600 tabular-nums">{countdown}초</b> 뒤 자동으로 연결돼요.</>}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="ghost" disabled={busy} onClick={() => setCountdown(null)}>
                  취소
                </Button>
                <Button disabled={busy} onClick={() => void connect()}>
                  {busy ? "연결 중…" : "바로 시작"}
                </Button>
              </div>
            </div>
            <div className="h-1 bg-slate-100" aria-hidden>
              <div className="h-full bg-brand-500 transition-all duration-1000 ease-linear" style={{ width: `${((READ_SECONDS - (countdown ?? 0)) / READ_SECONDS) * 100}%` }} />
            </div>
            <div className="overflow-y-auto px-6 py-5">
              <BriefingCard view={view} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ModeOption({ checked, onClick, title, desc }: { checked: boolean; onClick: () => void; title: string; desc: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg border p-3 text-left ${checked ? "border-brand-500 bg-brand-50" : "border-slate-200 hover:bg-slate-50"}`}
    >
      <div className="font-medium">{title}</div>
      <div className="text-xs text-slate-500">{desc}</div>
    </button>
  );
}
