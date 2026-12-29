/**
 * ===== 쉬운 설명 =====
 * 무엇: GPT-Live 음성 통화 기록 담당 (2026-12-24 새로 만듦). 진행 중인 GPT-Live 통화에 상시 서버가 옆에서 붙어(사이드밴드)
 *     수강생·고객 말을 저장하고, 고객 감정을 판단하고, AI 고객에게 피드백 쪽지를 보내고, 끝낼 때가 되면 통화를 끊습니다.
 *     예전에는 이 일을 브라우저가 중간 다리로 했습니다(브라우저 → 웹 서버 voice-turn → 브라우저 → AI 고객).
 *     이제는 서버가 직접 하므로 고객 설정·피드백이 브라우저를 지나가지 않고, 창이 흔들려도 기록이 빠지지 않습니다.
 * 언제: 시나리오의 발화 모델이 GPT-Live 인 음성 대화 동안. (OpenAI 실시간은 sideband.ts, Gemini 는 지금처럼 브라우저 방식)
 * 리뷰 포인트: GPT-Live 사이드밴드로 할 수 있는 것만 씁니다 — 자막 받기, 쪽지 덧붙이기(session.instructions.append, 한 번에 500토큰),
 *         통화 끝내기(session.close). 지시문 교체·대답 시점 조절·맞장구 조절은 GPT-Live 가 지원하지 않아 없습니다.
 *         '말 한 마디 끝' 신호가 없어서 브라우저와 같은 기준(packages/shared/src/liveTurns.ts)으로 자막 조각을 모아 자릅니다.
 *         감정 판단·종료 규칙은 웹 서버 voice-turn 창구와 같은 공통 코드(flow.ts·prompt.ts)를 씁니다.
 *         처음 붙을 때 OpenAI 가 직전 3초치 신호를 다시 보내므로, 같은 번호(event_id)의 신호는 한 번만 처리합니다.
 * =====================
 */
import WebSocket from "ws";
import {
  buildLiveFeedbackParts,
  buildTurnNote,
  createTurnBuffer,
  decideTurnOutcome,
  holdEmotionAfterInterruption,
  interruptedDirectiveFor,
  isBackchannel,
  markInterruptions,
  rageStageFor,
  type CohortRow,
  type ScenarioContent,
  type SessionRow,
} from "@inhub/shared";
import { addUsage, appendMessage, classifyCustomerState, db, endSession, getMessages, loadScenarioContent } from "./clients";
import { env } from "./env";

/** GPT-Live 자막에는 '말 끝' 신호가 없어서, 고객 자막이 이만큼 안 오면 고객 말이 끝난 것으로 봄 (브라우저와 같은 값) */
const CUSTOMER_IDLE_MS = 1500;
/** 붙기(attach) 응답을 기다리는 최대 시간. 넘으면 실패로 보고 브라우저 방식으로 돌아감 */
const OPEN_TIMEOUT_MS = 6000;

class LiveSidebandSession {
  private ws: WebSocket | null = null;
  private ended = false;
  private writeChain: Promise<unknown> = Promise.resolve();
  private emotion: number;
  private learnerTurns: number;
  private learnerTurnsSinceWrapUp = 0;
  private resolvedAt: string | null;
  private handoffStatus: "pending" | "done" | null;
  private timeLimitTimer: NodeJS.Timeout | null = null;
  private endTimer: NodeJS.Timeout | null = null;
  /** 이미 처리한 신호 번호 (붙을 때 다시 오는 3초치 신호 걸러내기) */
  private seen = new Set<string>();
  /** 끼어들기 상태: pending = 고객 말 도중에 수강생이 끼어듦(수강생 말 확정 전), learnerDone = 그 수강생 말이 저장됨 */
  private interrupt: "none" | "pending" | "learnerDone" = "none";
  /** 끼어든 수강생 말의 DB 순번 (감정 판단 글에 표시) */
  private interruptedSeqs = new Set<number>();
  /** 지난번에 보낸 피드백 글 (같으면 다시 안 보냄). null = 아직 안 보냄(처음 지시문에 감정 안내가 이미 들어 있음) */
  private lastFeedback: string | null = null;
  private readonly buf = createTurnBuffer(
    {
      onFinal: (role, text) => this.onFinal(role, text),
      onInterrupted: () => {
        if (this.interrupt !== "none") return;
        this.interrupt = "pending";
        // AI 고객에게 바로 알림 → 다음 답변 첫마디에서 말이 끊긴 것에 반응 (브라우저 방식과 같음)
        this.append(interruptedDirectiveFor(this.content.domain));
      },
    },
    CUSTOMER_IDLE_MS,
  );

  constructor(
    readonly session: SessionRow,
    readonly liveSessionId: string,
    readonly content: ScenarioContent,
    readonly timeLimitSec: number,
    initialLearnerTurns: number,
  ) {
    this.emotion = session.current_emotion ?? content.persona.initialEmotion;
    this.learnerTurns = initialLearnerTurns;
    this.resolvedAt = session.resolved_at ?? null;
    this.handoffStatus = session.handoff?.status ?? null;
  }

  /** 사이드밴드에 붙기. 연결이 열리면 끝나고, 실패하면 오류를 던짐(웹 서버는 그러면 브라우저 방식으로 진행) */
  start(): Promise<void> {
    const url = `wss://api.openai.com/v1/live/sessions/${encodeURIComponent(this.liveSessionId)}/attach`;
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${env.openaiKey}` } });
    this.ws = ws;
    ws.on("message", (raw: WebSocket.RawData) => this.onEvent(raw.toString()));
    ws.on("close", (code: number) => {
      log(this.session.id, "live sideband closed", code);
      this.buf.flushAll();
      this.dispose();
      registry.delete(this.session.id, this);
    });

    const elapsed = (Date.now() - new Date(this.session.started_at).getTime()) / 1000;
    // 쉬운 설명: 제한 시간 + 15초 여유가 지나면 통화를 끊고 대화를 종료합니다(OpenAI 실시간과 같음).
    const remain = Math.max(5, this.timeLimitSec - elapsed + 15);
    this.timeLimitTimer = setTimeout(() => void this.finish("time_limit"), remain * 1000);

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("live sideband open timeout"));
        ws.terminate();
      }, OPEN_TIMEOUT_MS);
      ws.once("open", () => {
        clearTimeout(timer);
        log(this.session.id, "live sideband connected");
        resolve();
      });
      ws.on("error", (e: Error) => {
        log(this.session.id, "live sideband error", e.message);
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  close() {
    this.dispose();
    this.ws?.close();
  }

  private dispose() {
    if (this.timeLimitTimer) clearTimeout(this.timeLimitTimer);
    if (this.endTimer) clearTimeout(this.endTimer);
  }

  /** DB 쓰기·판단은 도착 순서대로 하나씩 */
  private enqueue(task: () => Promise<unknown>) {
    this.writeChain = this.writeChain.then(task).catch((e) => log(this.session.id, "write failed", String(e)));
    return this.writeChain;
  }

  private onEvent(raw: string) {
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof ev.event_id === "string") {
      if (this.seen.has(ev.event_id)) return;
      this.seen.add(ev.event_id);
    }
    if (this.ended && ev.type !== "session.closed") return;
    switch (ev.type) {
      case "session.input_transcript.delta":
        this.buf.learnerDelta(String(ev.delta ?? ""));
        break;
      case "session.output_transcript.delta":
        this.buf.customerDelta(String(ev.delta ?? ""));
        break;
      case "session.closed":
        // 쉬운 설명: 통화가 끝났다는 신호. 사용량(통화 시간 등)이 같이 오므로 비용 확인용으로 로그에 남깁니다.
        log(this.session.id, "live session closed", ev.reason ?? "", JSON.stringify(ev.usage ?? {}));
        this.buf.flushAll();
        break;
      case "error":
        log(this.session.id, "live error", JSON.stringify(ev.error ?? ev));
        break;
    }
  }

  /** 통화 중인 AI 고객에게 쪽지 덧붙이기 (고객이 소리 내어 읽지 않음, 한 번에 500토큰까지) */
  private append(text: string) {
    const ws = this.ws;
    if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "session.instructions.append", content: text }));
  }

  /** 확정된 말 한 마디: 수강생 말이면 저장만, 고객 말이면 저장 → 감정 판단 → 종료 규칙 → 피드백 (웹 서버 voice-turn 과 같은 순서) */
  private onFinal(role: "learner" | "customer", text: string) {
    if (role === "learner") {
      const interrupted = this.interrupt === "pending";
      if (interrupted) this.interrupt = "learnerDone";
      this.learnerTurns += 1;
      if (this.resolvedAt) this.learnerTurnsSinceWrapUp += 1;
      void this.enqueue(async () => {
        const row = await appendMessage(this.session.id, "learner", text);
        // "네" 같은 맞장구로 끊긴 것은 끼어들기 표시를 하지 않음
        if (interrupted && !isBackchannel(text)) this.interruptedSeqs.add(row.seq);
      });
      return;
    }
    if (this.interrupt === "learnerDone") this.interrupt = "none";
    void this.enqueue(() => this.onCustomer(text));
  }

  private async onCustomer(text: string) {
    if (this.ended) return;
    const customerMsg = await appendMessage(this.session.id, "customer", text);
    const history = await getMessages(this.session.id);
    const lines = markInterruptions(
      history.map((m) => ({ seq: m.seq, role: m.role, content: m.content })),
      this.interruptedSeqs,
    );
    const prevEmotion = this.emotion;
    const { state, usage } = await classifyCustomerState(this.content, lines, prevEmotion);
    // 쉬운 설명: 바로 앞 수강생 말이 끼어든 말이면, 이번 턴에는 감정을 직전보다 내리지 않습니다(flow.ts).
    const lastLearner = history.filter((m) => m.role === "learner" && m.seq < customerMsg.seq).at(-1);
    if (lastLearner && this.interruptedSeqs.has(lastLearner.seq)) {
      state.emotion = holdEmotionAfterInterruption(state.emotion, prevEmotion, lastLearner.content);
    }
    this.emotion = state.emotion;
    await db.rpc("set_customer_emotion", { p_session_id: this.session.id, p_emotion: state.emotion });
    await addUsage(this.session.id, usage);

    // 쉬운 설명: 분노 경고 단계. 방금 고객 말을 만들 때 쓴 단계(종료 판단용)와, 다음 고객 말에 줄 단계(안내용).
    const earlier = history.filter((m) => m.role === "customer" && m.seq < customerMsg.seq).map((m) => m.emotion);
    const rageUsed = rageStageFor(earlier, this.learnerTurns, this.content.persona.initialEmotion, this.content.domain);
    const rageNext = rageStageFor([...earlier, state.emotion], this.learnerTurns, this.content.persona.initialEmotion, this.content.domain);
    const outcome = decideTurnOutcome({
      state,
      resolvedAt: this.resolvedAt,
      learnerTurnsSinceWrapUp: this.learnerTurnsSinceWrapUp,
      learnerTurns: this.learnerTurns,
      maxTurns: this.content.maxTurns,
      handoffStatus: this.handoffStatus,
      rageStage: rageUsed,
      customerText: text,
      domain: this.content.domain,
    });
    if (outcome.startWrapUp) {
      this.resolvedAt = new Date().toISOString();
      await db.from("sessions").update({ resolved_at: this.resolvedAt }).eq("id", this.session.id).then(() => {}, () => {});
    }
    log(this.session.id, "judge", `감정 ${state.emotion} · 잘한 행동 ${state.behaviors.join(",") || "-"} · ${state.reason}`);

    // 쉬운 설명: 피드백 두 종류 (prompt.ts). GPT-Live 는 지시문을 바꿀 수 없어 덧붙이므로 '갱신 머리말'을 붙입니다.
    //   계속 유지되는 상태(감정·마무리)는 지난번과 달라졌을 때만, 다음 대답 한 번용 쪽지(경고·끊는 말·잘한 행동)는 있으면 매번 맨 마지막에.
    if (!outcome.endReason) {
      const parts = buildLiveFeedbackParts({
        emotion: state.emotion,
        rage: rageNext,
        wrapUp: Boolean(this.resolvedAt),
        liveHeader: true,
        domain: this.content.domain,
      });
      const key = parts.join("\n\n");
      const shouldSend = state.emotion !== prevEmotion || rageNext !== "none" || outcome.startWrapUp;
      const changed = this.lastFeedback === null ? shouldSend : key !== this.lastFeedback;
      this.lastFeedback = key;
      if (changed) for (const p of parts) this.append(p);
      this.append(buildTurnNote({ rage: rageNext, behaviors: state.behaviors, domain: this.content.domain }));
    }
    if (outcome.handoffPending) {
      this.handoffStatus = "pending";
      await db
        .from("sessions")
        .update({ handoff: { status: "pending", at: new Date().toISOString() } })
        .eq("id", this.session.id)
        .then(() => {}, () => {});
    }
    if (outcome.endReason) this.scheduleFinish(outcome.endReason, text);
  }

  /** 고객의 마지막 말이 다 들린 뒤 끊기 (글자 수 × 약 0.18초 + 여유 2초, 최소 4초·최대 15초) */
  private scheduleFinish(reason: string, lastText: string) {
    if (this.endTimer) return;
    const wait = Math.min(15000, Math.max(4000, lastText.length * 180 + 2000));
    this.endTimer = setTimeout(() => void this.finish(reason), wait);
  }

  async finish(reason: string) {
    if (this.ended) return;
    this.ended = true;
    this.dispose();
    await this.writeChain.catch(() => {});
    try {
      await endSession(this.session.id, reason);
    } catch (e) {
      log(this.session.id, "end failed", String(e));
    }
    // 쉬운 설명: GPT-Live 통화 끝내기. 끝났다는 신호(session.closed)를 받은 뒤 연결을 닫습니다(최대 3초 기다림).
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "session.close" }));
      setTimeout(() => ws.close(), 3000);
    }
    log(this.session.id, "finished", reason);
  }
}

class Registry {
  private map = new Map<string, LiveSidebandSession>();
  set(id: string, s: LiveSidebandSession) {
    this.map.get(id)?.close();
    this.map.set(id, s);
  }
  delete(id: string, s: LiveSidebandSession) {
    if (this.map.get(id) === s) this.map.delete(id);
  }
  get size() {
    return this.map.size;
  }
}
const registry = new Registry();

export function activeLiveSidebands() {
  return registry.size;
}

/** 웹앱이 GPT-Live 통화를 연 직후 호출. 연결이 열려야 성공(실패하면 웹앱은 브라우저 방식으로 진행) */
export async function attachLiveSideband(sessionId: string, liveSessionId: string) {
  const { data: s } = await db.from("sessions").select("*").eq("id", sessionId).maybeSingle();
  if (!s) throw new Error("session not found");
  const session = s as SessionRow;
  if (session.status !== "active") throw new Error("session not active");

  const { data: c } = await db.from("cohorts").select("*").eq("id", session.cohort_id).single();
  const cohort = c as CohortRow;
  const content = await loadScenarioContent(session.scenario_id, session.scenario_version);
  const prev = await getMessages(session.id);
  const learnerTurns = prev.filter((m) => m.role === "learner").length;

  const sb = new LiveSidebandSession(session, liveSessionId, content, cohort.time_limit_sec ?? content.timeLimitSec, learnerTurns);
  registry.set(sessionId, sb);
  try {
    await sb.start();
  } catch (e) {
    registry.delete(sessionId, sb);
    sb.close();
    throw e;
  }
}

function log(sessionId: string, ...args: unknown[]) {
  console.log(`[live ${sessionId.slice(0, 8)}]`, ...args);
}
