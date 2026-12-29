"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 수강생 대화 화면 본체. 위쪽에 남은 시간·브리핑·종료 버튼, 가운데 말풍선, 아래쪽에 채팅 입력창 또는 음성 통화 조작부가
 *     있습니다.
 * 언제: 대화하는 동안 내내.
 * 리뷰 포인트: 실제 상담 프로그램처럼 아래쪽 조작줄에 [↪ 연결·이관]과 [대화 종료]를 양 끝에 둡니다(위쪽은 정보만).
 *         (2026-12-28) 오른쪽 정보 칸은 상담사가 끌어서 폭을 바꿀 수 있습니다(ResizableSidePanel, 이 브라우저에 기억).
 *         (2026-12-28) 녹음 스위치가 켜진 음성 상담은 위쪽에 '녹음 중'이 보이고, 끝날 때 마지막 녹음 조각까지 올린 뒤 넘어갑니다.
 *         고객이 연결을 받아들이면 대화 말풍선 사이에 '연결·이관' 제안 카드가 뜨고, 브리핑의 '연결할 수 있는 곳' 옆
 *         [연결] 버튼으로도 바로 열 수 있습니다.
 *         남은 1분 경고, 시간 종료 시 자동 종료, 대화가 끝나면 리포트로 이동(PRD L-25, L-30), 음성 실패 시
 *         '텍스트로 전환'(L-23)이 있는지 확인하세요.
 *         음성은 실시간 방식입니다: 연결되면 그냥 말하고, 말을 멈추면 고객이 답합니다. [음소거]로 내 마이크만 잠깐 끌 수
 *         있습니다. 서버 판단으로 대화가 끝나면(고객이 끊음 등) 이유 안내 카드를 3.5초 보여 준 뒤 리포트로 이동합니다.
 *         음성은 고객의 마지막 말(예: "끊겠습니다")이 아직 나오는 중이면 다 들릴 때까지(최대 12초 더) 기다렸다 이동합니다.
 *         말풍선·종료 소식은 실시간 알림으로 받고, 알림이 안 올 때를 대비해 5초마다 DB를 직접 확인합니다(안전망).
 *         (2026-12-29) 리더십(원온원 코칭) 시나리오는 화면 말이 리더·구성원·면담으로 바뀌고(roleTerms), 연결·이관 버튼이 없습니다.
 * =====================
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { roleTerms, type ConversationMode, type LearnerScenarioView, type RoleTerms } from "@inhub/shared";
import { browserClient } from "@/lib/supabase/client";
import { Button, ErrorText, Textarea } from "@/components/ui";
import { EmotionMeter } from "@/components/EmotionMeter";
import { BriefingCard } from "./BriefingCard";
import { ResizableSidePanel } from "./ResizableSidePanel";
import { HandoffDialog } from "./HandoffDialog";
import { useVoiceCall } from "./useVoiceCall";
import { useCallRecorder } from "./useCallRecorder";
import { uniqueTopic } from "@/lib/realtime";

export interface ChatLine {
  seq: number;
  role: "learner" | "customer";
  content: string;
}

export function Conversation(props: {
  sessionId: string;
  mode: ConversationMode;
  allowText: boolean;
  view: LearnerScenarioView;
  initialMessages: ChatLine[];
  startedAt: string;
  timeLimitSec: number;
  initialEmotion: number;
  /** 이 상담을 녹음하는지 (녹음 스위치, 2026-12-28) */
  recordAudio?: boolean;
}) {
  const { sessionId, view } = props;
  // 쉬운 설명: 화면 말(상담원·고객·통화 / 리더·구성원·면담). 리더십이면 연결·이관이 없습니다.
  const T = roleTerms(view.domain);
  const lead = view.domain === "leadership";
  const router = useRouter();
  const [mode, setMode] = useState<ConversationMode>(props.mode);
  const [lines, setLines] = useState<ChatLine[]>(props.initialMessages);
  const [emotion, setEmotion] = useState<number>(props.initialEmotion);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);
  const [showBriefing, setShowBriefing] = useState(true);
  const [showHandoff, setShowHandoff] = useState(false);
  /** 브리핑의 [연결]로 열면 그 대상을 미리 선택 */
  const [handoffTarget, setHandoffTarget] = useState<string | undefined>(undefined);
  const handoffTargets = view.briefing.handoffTargets ?? [];
  const openHandoff = (target?: string) => {
    setHandoffTarget(target);
    setShowHandoff(true);
  };
  // 쉬운 설명: 고객이 연결을 받아들이고 기다리는 중이면 안내 띠를 띄웁니다.
  const [handoffPending, setHandoffPending] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement>(null);
  const endedRef = useRef(false);
  // 쉬운 설명: 서버 판단으로 대화가 끝났을 때(고객이 끊음, 용건 해결 등) 이유를 보여 주는 안내. 잠시 뒤 리포트로 이동합니다.
  const [endNotice, setEndNotice] = useState<string | null>(null);
  /** 지금 AI 고객 목소리가 나오는 중인지 (음성 종료 때 마지막 말이 끝날 때까지 기다리는 데 씀) */
  const customerSpeakingRef = useRef(false);

  const addLine = useCallback((l: ChatLine) => {
    setLines((prev) => (prev.some((p) => p.seq === l.seq) ? prev : [...prev, l].sort((a, b) => a.seq - b.seq)));
  }, []);

  // 쉬운 설명: 녹음이 켜진 상담이면 녹음기 (상담원·고객 목소리 따로, 10초마다 올림)
  const recorder = useCallRecorder(sessionId, Boolean(props.recordAudio) && props.mode === "voice");
  const stopRecorder = recorder.stop;

  const goReport = useCallback(() => {
    if (endedRef.current) return;
    endedRef.current = true;
    // 녹음 중이면 마지막 조각까지 올린 뒤 넘어감 (최대 몇 초)
    void stopRecorder().finally(() => router.replace(`/learn/report/${sessionId}`));
  }, [router, sessionId, stopRecorder]);

  /** 종료 이유를 안내하고 3.5초 뒤 리포트로 이동 (한 번만) */
  const noticeShownRef = useRef(false);
  /** 수강생 쪽에서 종료를 요청하는 중 (종료 버튼·시간 종료) */
  const selfEndingRef = useRef(false);
  const showEndNotice = useCallback(
    (reason: string | null | undefined, lastEmotion: number | null | undefined) => {
      if (endedRef.current || noticeShownRef.current) return;
      // 수강생이 직접 끝낸 경우(종료 버튼, 연결·이관)는 안내 없이 바로 리포트로 갑니다.
      if (selfEndingRef.current || reason === "learner_ended" || reason === "transferred") {
        goReport();
        return;
      }
      noticeShownRef.current = true;
      setEnding(true);
      setEndNotice(endNoticeText(reason, lastEmotion, view.domain));
      // 쉬운 설명: 3.5초 안내 뒤, 음성 고객이 아직 말하는 중이면 그 말이 끝날 때까지(최대 12초 더) 기다렸다 리포트로 갑니다.
      const giveUpAt = Date.now() + 3500 + 12000;
      const tryGo = () => (customerSpeakingRef.current && Date.now() < giveUpAt ? setTimeout(tryGo, 300) : goReport());
      setTimeout(tryGo, 3500);
    },
    [goReport],
  );

  // 실시간: 세션 종료 감지 + (음성) 서버가 저장한 발화 수신
  useEffect(() => {
    // 쉬운 설명: 서버에서 대화가 끝났다는 알림이 오면 리포트로 이동하고, 음성 대화의 확정된 발화를 받아 화면에 추가합니다.
    const supabase = browserClient();
    const ch = supabase
      .channel(uniqueTopic(`session:${sessionId}`))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "sessions", filter: `id=eq.${sessionId}` }, (p) => {
        const row = p.new as {
          status: string;
          current_emotion: number | null;
          end_reason?: string | null;
          mode: ConversationMode;
          handoff?: { status?: string } | null;
        };
        if (row.current_emotion != null) setEmotion(row.current_emotion);
        if (row.handoff?.status === "pending") setHandoffPending(true);
        // 쉬운 설명: 수강생이 직접 끝낸 게 아니면(고객이 끊음 등) 이유를 보여 준 뒤 리포트로 이동합니다.
        if (row.status !== "active") showEndNotice(row.end_reason, row.current_emotion);
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `session_id=eq.${sessionId}` }, (p) => {
        const m = p.new as ChatLine;
        addLine({ seq: m.seq, role: m.role, content: m.content });
      })
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [sessionId, addLine, showEndNotice]);

  // 안전망: 실시간 알림이 안 와도 5초마다 DB를 직접 확인
  useEffect(() => {
    // 쉬운 설명: 실시간 알림 연결이 처음에 실패하면 말풍선이 안 쌓이고, 대화가 끝나도 리포트로 넘어가지 않습니다(12/21 발견).
    //   그래서 5초마다 DB를 한 번씩 직접 확인해, 놓친 말풍선을 채우고 대화가 끝났으면 종료 안내를 띄웁니다.
    //   알림이 잘 오고 있으면 이미 받은 말은 다시 추가되지 않으므로 화면에 차이가 없습니다.
    const supabase = browserClient();
    let stopped = false;
    const check = async () => {
      if (stopped || endedRef.current) return;
      const [{ data: s }, { data: msgs }] = await Promise.all([
        supabase.from("sessions").select("status, current_emotion, end_reason, handoff").eq("id", sessionId).maybeSingle(),
        supabase.from("messages").select("seq, role, content").eq("session_id", sessionId).order("seq"),
      ]);
      if (stopped) return;
      for (const m of (msgs ?? []) as ChatLine[]) addLine({ seq: m.seq, role: m.role, content: m.content });
      const row = s as { status: string; current_emotion: number | null; end_reason?: string | null; handoff?: { status?: string } | null } | null;
      if (!row) return;
      if (row.current_emotion != null) setEmotion(row.current_emotion);
      if (row.handoff?.status === "pending") setHandoffPending(true);
      if (row.status !== "active") showEndNotice(row.end_reason, row.current_emotion);
    };
    const t = setInterval(() => void check().catch(() => {}), 5000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [sessionId, addLine, showEndNotice]);

  // 타이머
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // 쉬운 설명: 남은 시간(초) 계산. 0이 되면 아래에서 자동으로 대화를 종료합니다.
  const remaining = Math.max(0, Math.floor((new Date(props.startedAt).getTime() + props.timeLimitSec * 1000 - now) / 1000));

  const end = useCallback(
    async (reason: "learner_ended" | "time_limit" | "error") => {
      if (ending) return;
      selfEndingRef.current = true;
      setEnding(true);
      await fetch(`/api/sessions/${sessionId}/end`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      }).catch(() => {});
      goReport();
    },
    [ending, goReport, sessionId],
  );

  useEffect(() => {
    // 쉬운 설명: 시간이 다 되면 자동 종료 (PRD L-25)
    if (remaining === 0) void end("time_limit");
  }, [remaining, end]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [lines, streaming, handoffPending]);

  // ───── 텍스트 모드 ─────
  // 쉬운 설명: 텍스트 모드: 메시지를 보내고, AI 답변이 글자 단위로 도착하는 대로 말풍선에 보여줍니다.
  async function sendText(e?: React.FormEvent) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || streaming !== null) return;
    setDraft("");
    setError(null);
    const tempSeq = (lines.at(-1)?.seq ?? 0) + 0.5; // 서버 seq 가 오기 전 임시 표시
    setLines((prev) => [...prev, { seq: tempSeq, role: "learner", content: text }]);
    setStreaming("");
    try {
      const res = await fetch(`/api/sessions/${sessionId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error ?? "전송에 실패했습니다.");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let acc = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.t === "delta") {
            acc += msg.v;
            setStreaming(acc);
          } else if (msg.t === "done") {
            // 서버 순번으로 확정 (수강생 발화는 고객 발화 바로 앞 순번)
            setLines((prev) => prev.filter((l) => Number.isInteger(l.seq)));
            addLine({ seq: msg.seq - 1, role: "learner", content: text });
            addLine({ seq: msg.seq, role: "customer", content: acc.trim() || "…" });
            setStreaming(null);
          } else if (msg.t === "state") {
            setEmotion(msg.emotion);
            if (msg.handoffPending) setHandoffPending(true);
            // 쉬운 설명: 대화가 끝났으면 이유를 안내하고, 마지막 말을 읽을 시간을 둔 뒤 리포트로 이동합니다.
            if (msg.ended) showEndNotice(msg.endReason, msg.emotion);
          } else if (msg.t === "error") {
            setError(msg.message);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "전송에 실패했습니다.");
    } finally {
      setStreaming(null);
      // 임시 줄 제거 (실시간 구독으로 실제 발화가 들어옴)
      setLines((prev) => prev.filter((l) => Number.isInteger(l.seq)));
    }
  }

  // ───── 음성 모드 ─────
  const voice = useVoiceCall(sessionId, mode === "voice", { onAudio: recorder.attach, domain: view.domain });
  useEffect(() => {
    customerSpeakingRef.current = voice.customerSpeaking;
  }, [voice.customerSpeaking]);

  // 쉬운 설명: 말하는 동안 보이던 '임시 말풍선'이 말이 끝나면 지워지는데, 서버에 저장된 '확정 말풍선'은 조금 뒤에
  //   들어옵니다. 그 사이 말풍선이 사라졌다 생기는 깜빡임을 없애려고, 확정 말풍선이 들어올 때까지(최대 6초)
  //   마지막 임시 말풍선을 그대로 붙잡아 둡니다.
  const heldCustomer = useHeldBubble(voice.liveCustomer, lines.filter((l) => l.role === "customer").length);
  const heldLearner = useHeldBubble(voice.liveLearner, lines.filter((l) => l.role === "learner").length);
  const showCustomerBubble = voice.liveCustomer || heldCustomer;
  const showLearnerBubble = voice.liveLearner || heldLearner;

  // 쉬운 설명: 음성 연결이 안 될 때 텍스트 대화로 바꿉니다 (PRD L-23).
  async function switchToText() {
    voice.disconnect();
    const res = await fetch(`/api/sessions/${sessionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "text" }),
    });
    if (res.ok) setMode("text");
    else setError((await res.json()).error);
  }

  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");
  const visibleLines = useMemo(() => lines, [lines]);

  return (
    <div className="flex h-screen flex-col">
      <header className="flex items-center gap-4 border-b border-slate-200 bg-white px-4 py-3">
        <div className="min-w-0">
          <div className="truncate font-semibold">{view.title}</div>
          <div className="text-xs text-slate-500">
            {T.ai} {view.persona.name} · {mode === "voice" ? `음성 ${T.call}` : "텍스트 채팅"}
          </div>
        </div>
        {recorder.recording && (
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700" title="관리자 테스트 녹음 (피치 분석용)">
            <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" aria-hidden />
            녹음 중
          </span>
        )}
        <div className={`${recorder.recording ? "" : "ml-auto "}font-mono text-lg tabular-nums ${remaining <= 60 ? "text-rose-600" : "text-slate-700"}`}>
          {mm}:{ss}
        </div>
        <Button variant="secondary" size="sm" onClick={() => setShowBriefing((v) => !v)}>
          {showBriefing ? "브리핑 닫기" : "브리핑 보기"}
        </Button>
      </header>
      {showHandoff && (
        <HandoffDialog
          sessionId={sessionId}
          targets={handoffTargets}
          initialTarget={handoffTarget}
          onClose={() => setShowHandoff(false)}
          onDone={() => {
            setEnding(true);
            goReport();
          }}
        />
      )}
      {/* 쉬운 설명: 남은 시간 1분 경고 띠 */}
      {remaining <= 60 && remaining > 0 && (
        <div className="bg-rose-50 px-4 py-1.5 text-center text-sm text-rose-700">1분 뒤 대화가 자동으로 종료됩니다.</div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-6">
            {visibleLines.length === 0 && streaming === null && (
              <p className="mx-auto max-w-md rounded-lg bg-slate-100 px-4 py-3 text-center text-sm text-slate-600">
                {lead
                  ? mode === "voice"
                    ? "면담이 연결되면 먼저 말을 걸어 주세요. 말을 멈추면 구성원이 답합니다. 예) \"○○ 님, 잠깐 이야기 나눌 수 있을까요?\""
                    : "구성원이 들어왔습니다. 먼저 말을 걸어 주세요."
                  : mode === "voice"
                  ? "통화가 연결되면 먼저 인사해 주세요. 말을 멈추면 고객이 답합니다. 예) \"안녕하세요, 상담원 OOO입니다.\""
                  : "고객이 채팅에 들어왔습니다. 먼저 인사해 주세요."}
              </p>
            )}
            {visibleLines.map((l) => (
              <Bubble key={l.seq} role={l.role} text={l.content} />
            ))}
            {streaming !== null && <Bubble role="customer" text={streaming || "…"} pending />}
            {mode === "voice" && showCustomerBubble && <Bubble role="customer" text={showCustomerBubble} pending />}
            {mode === "voice" && showLearnerBubble && <Bubble role="learner" text={showLearnerBubble} pending />}
            {/* 쉬운 설명: 고객이 연결을 받아들이면 대화 흐름 안에 '연결·이관' 제안 카드를 띄웁니다. */}
            {/* 쉬운 설명: 대화가 끝난 이유 안내 카드 (고객이 끊음, 용건 해결, 시간 초과 등) */}
            {endNotice && (
              <div
                role="status"
                className="mx-auto flex max-w-md flex-col items-center gap-2 rounded-xl border border-slate-300 bg-slate-50 px-4 py-3 text-center text-sm text-slate-800"
              >
                <span className="font-medium">{endNotice}</span>
                <span className="text-xs text-slate-500">잠시 후 리포트로 이동합니다.</span>
                <Button size="sm" variant="secondary" onClick={goReport}>
                  바로 리포트 보기
                </Button>
              </div>
            )}
            {handoffPending && !ending && (
              <div className="mx-auto flex max-w-md flex-wrap items-center justify-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <span>💡 고객이 연결을 받아들였어요. 인계 메모를 남기고 연결을 마치세요.</span>
                <Button size="sm" onClick={() => openHandoff()}>
                  ↪ 연결·이관
                </Button>
              </div>
            )}
          </div>

          <div className="border-t border-slate-200 bg-white p-4">
            <ErrorText>{error ?? voice.error}</ErrorText>
            {mode === "text" ? (
              <form onSubmit={sendText} className="mt-2 flex gap-2">
                <Textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void sendText();
                    }
                  }}
                  placeholder="고객에게 보낼 메시지 (Enter 전송, Shift+Enter 줄바꿈)"
                  className="min-h-12 flex-1 resize-none"
                  disabled={ending}
                />
                <Button type="submit" disabled={streaming !== null || !draft.trim() || ending}>
                  보내기
                </Button>
              </form>
            ) : (
              <VoiceControls voice={voice} allowText={props.allowText} onSwitchToText={switchToText} disabled={ending} terms={T} />
            )}
            {/* 쉬운 설명: 조작줄. 실제 상담 프로그램처럼 호전환(연결·이관)과 종료를 양 끝에 떨어뜨려 둡니다. */}
            <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
              {lead ? (
                <span />
              ) : (
              <Button
                variant="secondary"
                size="sm"
                disabled={ending}
                onClick={() => openHandoff()}
                title="고객을 다른 담당자·부서로 넘길 때 (인계 메모 작성 후 실습 종료)"
              >
                ↪ 연결·이관{handoffTargets.length > 0 && <span className="ml-1 text-xs text-slate-500">({handoffTargets.length})</span>}
              </Button>
              )}
              <Button
                variant="danger"
                size="sm"
                disabled={ending}
                onClick={() => {
                  if (confirm("대화를 종료하고 리포트를 받을까요?")) void end("learner_ended");
                }}
              >
                ■ 대화 종료
              </Button>
            </div>
          </div>
        </div>

        {showBriefing && (
          <ResizableSidePanel>
            {view.showEmotionToLearner && <EmotionMeter level={emotion} domain={view.domain} />}
            <BriefingCard view={view} compact onHandoff={ending || lead ? undefined : openHandoff} />
          </ResizableSidePanel>
        )}
      </div>
    </div>
  );
}

function Bubble({ role, text, pending }: { role: "learner" | "customer"; text: string; pending?: boolean }) {
  const mine = role === "learner";
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[75%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
          mine ? "rounded-br-sm bg-brand-500 text-white" : "rounded-bl-sm border border-slate-200 bg-white"
        } ${pending ? "opacity-70" : ""}`}
      >
        {text}
      </div>
    </div>
  );
}

/** 서버가 대화를 끝낸 이유를 수강생에게 보여 줄 문구 */
// 쉬운 설명: 종료 사유별 안내 문구입니다. '고객이 끊음'은 마지막 감정이 '매우 화남'(4)이면 화가 나서 끊은 것으로 안내합니다.
function endNoticeText(reason: string | null | undefined, lastEmotion: number | null | undefined, domain?: string): string {
  // 쉬운 설명: 리더십 면담은 리더가 마무리하면 끝납니다(구성원이 먼저 끊지 않음).
  if (domain === "leadership" && reason === "resolved") return "리더가 면담을 마무리해 면담이 끝났습니다.";
  switch (reason) {
    case "customer_left":
      return (lastEmotion ?? 0) >= 4
        ? "고객의 화가 극에 달해 고객이 대화를 끊었습니다."
        : "고객이 대화를 끝냈습니다.";
    case "resolved":
      return "고객의 용건이 해결되어 대화가 끝났습니다.";
    case "time_limit":
      return "제한 시간이 끝나 대화가 종료되었습니다.";
    case "turn_limit":
      return "대화 횟수 한도에 도달해 대화가 종료되었습니다.";
    case "abandoned":
      return "오랫동안 응답이 없어 대화가 종료되었습니다.";
    case "error":
      return "오류로 대화가 종료되었습니다.";
    default:
      return "대화가 종료되었습니다.";
  }
}

function VoiceControls({
  voice,
  allowText,
  onSwitchToText,
  disabled,
  terms: T,
}: {
  voice: ReturnType<typeof useVoiceCall>;
  allowText: boolean;
  onSwitchToText: () => void;
  disabled: boolean;
  /** 화면 말 (고객·통화 / 구성원·면담) */
  terms: RoleTerms;
}) {
  const connected = voice.state === "connected";
  // 쉬운 설명: 지금 통화 상태 문구. 음소거 중이면 그 사실을 가장 먼저 알려 줍니다.
  const label: Record<string, string> = {
    idle: "연결 전",
    connecting: "연결 중…",
    connected: voice.muted
      ? `음소거 중 · ${T.ai}이 내 말을 듣지 못해요`
      : voice.customerSpeaking
        ? `${T.ai}이 말하는 중`
        : voice.learnerSpeaking
          ? "듣고 있어요"
          : `${T.call} 중 · 말씀하시면 ${T.ai}이 답합니다`,
    failed: "연결 실패",
    closed: `${T.call} 종료`,
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <div className="flex items-center gap-2">
        <span
          className={`h-3 w-3 rounded-full ${
            !connected
              ? "bg-slate-300"
              : voice.muted
                ? "bg-amber-500"
                : voice.customerSpeaking
                  ? "animate-pulse bg-brand-500"
                  : voice.learnerSpeaking
                    ? "animate-pulse bg-rose-500"
                    : "bg-emerald-500"
          }`}
        />
        <span className="text-sm font-medium">{label[voice.state]}</span>
      </div>
      {voice.state === "idle" || voice.state === "failed" || voice.state === "closed" ? (
        <Button onClick={voice.connect} disabled={disabled}>
          {voice.state === "idle" ? `${T.call} 연결` : "다시 연결"}
        </Button>
      ) : (
        // 쉬운 설명: [음소거]를 누르면 내 마이크만 꺼집니다. 옆 사람과 이야기하거나 설명할 때 씁니다.
        <Button variant="secondary" onClick={voice.toggleMute} disabled={!connected || disabled} aria-pressed={voice.muted}>
          {voice.muted ? "🔇 음소거 해제" : "🎙 음소거"}
        </Button>
      )}
      {allowText && (voice.state === "failed" || voice.error) && (
        <Button variant="ghost" onClick={onSwitchToText}>
          텍스트로 전환
        </Button>
      )}
    </div>
  );
}

/**
 * 임시 말풍선 붙잡아 두기.
 * 쉬운 설명: live(지금 받아 적는 글)가 비워지는 순간 마지막 글을 기억해 두고, 같은 사람의 확정 말풍선 수(confirmedCount)가
 *   늘어나면(= 서버에 저장된 말이 들어오면) 놓아줍니다. 6초가 지나도 안 들어오면 그냥 놓아줍니다.
 */
function useHeldBubble(live: string, confirmedCount: number): string {
  const [held, setHeld] = useState("");
  const prevLive = useRef(live);
  const countAtHold = useRef(confirmedCount);
  /** 임시 말풍선이 처음 생긴 때의 확정 말풍선 수 */
  const countAtStart = useRef(confirmedCount);
  useEffect(() => {
    if (!prevLive.current && live) countAtStart.current = confirmedCount;
    // 확정 말풍선이 이미 먼저 들어왔으면 붙잡지 않음 (같은 말이 두 번 보이지 않게)
    if (prevLive.current && !live && confirmedCount === countAtStart.current) {
      setHeld(prevLive.current);
      countAtHold.current = confirmedCount;
    }
    if (live) setHeld("");
    prevLive.current = live;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);
  useEffect(() => {
    if (held && confirmedCount > countAtHold.current) setHeld("");
  }, [confirmedCount, held]);
  useEffect(() => {
    if (!held) return;
    const t = setTimeout(() => setHeld(""), 6000);
    return () => clearTimeout(t);
  }, [held]);
  return held;
}
