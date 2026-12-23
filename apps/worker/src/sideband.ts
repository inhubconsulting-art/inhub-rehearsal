/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 통화 기록 담당. 진행 중인 음성 통화에 옆에서 붙어 수강생·고객 발화를 순서대로 저장하고, 고객 감정을 판단하고,
 *     시간·턴 제한이나 고객의 대화 종료 시 통화를 끊습니다.
 * 언제: 음성 대화가 진행되는 동안.
 *     또 수강생이 말한 구간(시작·끝 시각, AI가 말하는 도중이었는지)을 숫자로만 모아 두었다가 통화가 끝나면 저장합니다
 *     (녹음은 저장하지 않음 → 말한 시간·말 속도·끼어들기 분석용).
 *     종료 규칙은 텍스트와 같은 packages/shared/src/flow.ts 를 씁니다. 고객 용건이 다 처리되면 통화 중인 AI 고객에게
 *     '이제 인사하고 끝내세요' 메시지를 보내고, 고객이 연결을 받아들이면 수강생 화면에 연결·이관 안내를 띄웁니다.
 *     고객 감정 단계가 바뀌면 AI 고객에게 '지금 감정'(단계별 말투·행동) 메시지를 보냅니다.
 *     '매우 화남'이 이어지면 다음 고객 말에 '경고 한 번 → 끊는 말' 안내를 보내고, 끊는 말 뒤에도 그대로면 종료합니다(flow.ts).
 *     수강생이 고객 목소리가 나오는 도중에 말을 시작하면 '끼어들기'로 보고, AI 고객에게 바로 알리고(불쾌함 반응)
 *     감정 판단 때 그 말 앞에 '[상담원이 고객 말을 끊고 말함]' 표시를 붙입니다(DB 원문은 그대로).
 * 리뷰 포인트: 음성 대화의 규칙(제한 시간 + 15초 여유, 고객이 끝낼 때 마지막 말이 다 들릴 만큼 기다렸다 끊기,
 *         10분간 아무 말 없으면 '중단'으로 정리)이 운영 기준과 맞는지 확인하세요.
 * =====================
 */
import WebSocket from "ws";
import {
  buildEmotionDirective,
  decideTurnOutcome,
  EVENT_TYPES,
  holdEmotionAfterInterruption,
  INTERRUPTED_DIRECTIVE,
  markInterruptions,
  rageStageFor,
  type RageStage,
  WRAP_UP_DIRECTIVE,
  type CohortRow,
  type ScenarioContent,
  type SessionRow,
  type VoiceSegment,
} from "@inhub/shared";
import {
  addUsage,
  appendMessage,
  classifyCustomerState,
  db,
  endSession,
  getMessages,
  hangupCall,
  loadScenarioContent,
} from "./clients";
import { env } from "./env";

/**
 * 음성 통화 사이드밴드.
 * 브라우저 ↔ OpenAI WebRTC 통화에 서버가 WebSocket 으로 함께 붙어서
 *  - 양쪽 발화 전사문을 순서대로 DB 에 저장하고
 *  - 고객 발화마다 감정·종료 의사를 판단하고
 *  - 시간/턴 제한, 고객의 대화 종료 시 통화를 끊고 평가 대기열에 넣는다.
 */
class SidebandSession {
  private ws: WebSocket | null = null;
  private ended = false;
  private writeChain: Promise<unknown> = Promise.resolve();
  private pendingUserItems = new Set<string>();
  private learnerTurns = 0;
  private emotion: number;
  private timeLimitTimer: NodeJS.Timeout | null = null;
  private endTimer: NodeJS.Timeout | null = null;
  /** 수강생이 말한 구간 (오디오 시작 기준 밀리초) */
  private segments: VoiceSegment[] = [];
  private openSegment: { start_ms: number; during_ai: boolean } | null = null;
  /** 지금 AI 고객이 답을 만들고 있는 중인지 (끼어들기 판단용) */
  private aiResponding = false;
  /** AI 고객이 이번 답을 시작한 시각 (마지막 말이 다 재생될 때까지 기다리는 계산용) */
  private responseStartedAt = 0;
  /** 다음 고객 말을 만들 때 보낸 분노 경고 단계 (그 말을 판단할 때 종료 여부에 씀) */
  private rageSent: RageStage = "none";
  /** 고객 목소리가 대략 이 시각까지 재생됨 (끼어들기 판단용: 말 시작 시각 + 글자 수 × 0.18초) */
  private customerPlayUntil = 0;
  /** 고객 말 도중에 시작된 수강생 말 (OpenAI item_id) */
  private interruptItems = new Set<string>();
  /** 끼어든 수강생 말의 DB 순번 (감정 판단 글에 표시) */
  private interruptedSeqs = new Set<number>();
  private segmentsSaving: Promise<void> | null = null;
  /** 마무리 신호를 준 시각과 그 뒤 수강생 발화 수 */
  private resolvedAt: string | null;
  private learnerTurnsSinceWrapUp = 0;
  private handoffStatus: "pending" | "done" | null;

  constructor(
    readonly session: SessionRow,
    readonly callId: string,
    readonly content: ScenarioContent,
    readonly timeLimitSec: number,
    initialLearnerTurns: number,
  ) {
    this.emotion = session.current_emotion ?? content.persona.initialEmotion;
    this.learnerTurns = initialLearnerTurns;
    this.resolvedAt = session.resolved_at ?? null;
    this.handoffStatus = session.handoff?.status ?? null;
  }

  start() {
    const url = `wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(this.callId)}`;
    const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${env.openaiKey}` } });
    this.ws = ws;
    ws.on("open", () => log(this.session.id, "sideband connected"));
    ws.on("message", (raw: WebSocket.RawData) => this.onEvent(raw.toString()));
    ws.on("error", (e: Error) => log(this.session.id, "sideband error", e.message));
    ws.on("close", (code: number) => {
      log(this.session.id, "sideband closed", code);
      this.dispose();
      registry.delete(this.session.id, this);
    });

    const elapsed = (Date.now() - new Date(this.session.started_at).getTime()) / 1000;
    // 쉬운 설명: 제한 시간 + 15초 여유가 지나면 통화를 끊고 대화를 종료합니다.
    const remain = Math.max(5, this.timeLimitSec - elapsed + 15);
    this.timeLimitTimer = setTimeout(() => void this.finish("time_limit"), remain * 1000);
  }

  close() {
    this.dispose();
    this.ws?.close();
  }

  private dispose() {
    if (this.timeLimitTimer) clearTimeout(this.timeLimitTimer);
    if (this.endTimer) clearTimeout(this.endTimer);
    void this.saveSegments();
  }

  /** 이번 연결 동안 모은 발화 구간을 한 줄로 저장 (한 번만, 두 번째 호출은 첫 저장이 끝나기를 기다림). 실패해도 통화에는 영향 없음 */
  private saveSegments() {
    this.segmentsSaving ??= this.writeSegments().catch((e) => log(this.session.id, "voice segments not saved", String(e)));
    return this.segmentsSaving;
  }

  private async writeSegments() {
    if (!this.segments.length) return;
    const { error } = await db.from("learner_events").insert({
      user_id: this.session.user_id,
      session_id: this.session.id,
      cohort_id: this.session.cohort_id,
      type: EVENT_TYPES.voice_segments,
      props: { call_id: this.callId, segments: this.segments },
    });
    if (error) log(this.session.id, "voice segments not saved", error.message);
  }

  /** DB 쓰기는 도착 순서대로 직렬 처리 */
  private enqueue(task: () => Promise<unknown>) {
    this.writeChain = this.writeChain.then(task).catch((e) => log(this.session.id, "write failed", String(e)));
    return this.writeChain;
  }

  private onEvent(raw: string) {
    if (this.ended) return;
    let ev: Record<string, any>;
    try {
      ev = JSON.parse(raw);
    } catch {
      return;
    }
    switch (ev.type) {
      // 쉬운 설명: 수강생이 말을 시작하고 끝낸 시각만 기록합니다 (말한 시간·끼어들기 분석용).
      case "input_audio_buffer.speech_started": {
        // 쉬운 설명: AI 고객이 답을 만드는 중이거나 목소리가 아직 나오는 중에 수강생이 말을 시작하면 '끼어들기'입니다.
        const interrupting = this.aiResponding || Date.now() < this.customerPlayUntil;
        if (typeof ev.audio_start_ms === "number") this.openSegment = { start_ms: ev.audio_start_ms, during_ai: interrupting };
        if (interrupting) {
          if (ev.item_id) this.interruptItems.add(ev.item_id);
          this.customerPlayUntil = 0;
          // AI 고객에게 바로 알림 → 다음 답변 첫마디에서 말이 끊긴 것에 반응 (짧은 맞장구면 무시하라고 안내에 있음)
          this.sendSystem(INTERRUPTED_DIRECTIVE);
        }
        break;
      }
      case "input_audio_buffer.speech_stopped":
        if (this.openSegment && typeof ev.audio_end_ms === "number") {
          this.segments.push({ ...this.openSegment, end_ms: ev.audio_end_ms });
        }
        this.openSegment = null;
        break;
      case "response.created":
        this.aiResponding = true;
        this.responseStartedAt = Date.now();
        break;

      case "input_audio_buffer.committed":
        if (ev.item_id) this.pendingUserItems.add(ev.item_id);
        break;

      // 쉬운 설명: 수강생 말이 글자로 바뀌면 저장합니다.
      case "conversation.item.input_audio_transcription.completed": {
        if (ev.item_id) this.pendingUserItems.delete(ev.item_id);
        const text = String(ev.transcript ?? "").trim();
        if (text) {
          this.learnerTurns += 1;
          if (this.resolvedAt) this.learnerTurnsSinceWrapUp += 1;
          const interrupted = !!ev.item_id && this.interruptItems.delete(ev.item_id);
          void this.enqueue(async () => {
            const row = await appendMessage(this.session.id, "learner", text);
            if (interrupted) this.interruptedSeqs.add(row.seq);
          });
        }
        // 쉬운 설명: 수강생 말을 글자로 바꾸는 데 든 사용량(전사 비용)도 누적합니다.
        // 토큰 단위로 오면 토큰 수를, 시간 단위로 오면 초를 기록합니다.
        const tu = ev.usage;
        if (tu) {
          const delta: Record<string, number> =
            tu.type === "duration"
              ? { tr_seconds: Number(tu.seconds) || 0 }
              : {
                  tr_audio_input_tokens: tu.input_token_details?.audio_tokens ?? tu.input_tokens ?? 0,
                  tr_text_input_tokens: tu.input_token_details?.text_tokens ?? 0,
                  tr_output_tokens: tu.output_tokens ?? 0,
                };
          void addUsage(this.session.id, delta).catch(() => {});
        }
        break;
      }

      case "conversation.item.input_audio_transcription.failed":
        if (ev.item_id) this.pendingUserItems.delete(ev.item_id);
        break;

      // 쉬운 설명: AI 고객 말이 끝나면 그 글자를 저장합니다.
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done": {
        const text = String(ev.transcript ?? "").trim();
        // 쉬운 설명: 목소리는 글자가 다 만들어진 뒤에도 재생이 이어지므로, 대략 언제까지 들리는지 기억해 둡니다(끼어들기 판단용).
        this.customerPlayUntil = this.responseStartedAt + text.length * 180;
        if (text) void this.onCustomerUtterance(text);
        break;
      }

      // 쉬운 설명: AI가 한 번 말할 때마다 사용량(비용 계산용)을 누적합니다.
      case "response.done": {
        this.aiResponding = false;
        const u = ev.response?.usage;
        if (u) {
          void addUsage(this.session.id, {
            rt_audio_input_tokens: (u.input_token_details?.audio_tokens ?? 0) - (u.input_token_details?.cached_tokens_details?.audio_tokens ?? 0),
            rt_cached_input_tokens: u.input_token_details?.cached_tokens ?? 0,
            rt_text_input_tokens: u.input_token_details?.text_tokens ?? 0,
            rt_audio_output_tokens: u.output_token_details?.audio_tokens ?? 0,
            rt_text_output_tokens: u.output_token_details?.text_tokens ?? 0,
          }).catch(() => {});
        }
        break;
      }

      case "error":
        log(this.session.id, "realtime error", JSON.stringify(ev.error ?? ev));
        break;
    }
  }

  /**
   * 고객 발화 저장. 수강생 발화 전사가 아직 끝나지 않았다면 최대 4초 기다려 순서를 맞춘다.
   * (음성 전사는 비동기라 고객 답변보다 늦게 도착할 수 있음)
   */
  private async onCustomerUtterance(text: string) {
    // 쉬운 설명: 수강생 말의 자막이 늦게 도착할 수 있어 최대 4초 기다려 발화 순서를 맞춥니다.
    const deadline = Date.now() + 4000;
    while (this.pendingUserItems.size > 0 && Date.now() < deadline) await sleep(100);
    this.pendingUserItems.clear();

    await this.enqueue(async () => {
      await appendMessage(this.session.id, "customer", text);
      const msgs = await getMessages(this.session.id);
      // 쉬운 설명: 감정 판단 글에는 끼어든 상담원 말 앞에 표시를 붙입니다 (DB 원문은 그대로)
      const lines = markInterruptions(
        msgs.map((m) => ({ seq: m.seq, role: m.role, content: m.content })),
        this.interruptedSeqs,
      );
      const { state, usage } = await classifyCustomerState(this.content, lines, this.emotion);
      // 쉬운 설명: 바로 앞 수강생 말이 끼어든 말이면, 이번 턴에는 감정을 직전보다 내리지 않습니다(flow.ts).
      const lastLearner = msgs.filter((m) => m.role === "learner").at(-1);
      if (lastLearner && this.interruptedSeqs.has(lastLearner.seq)) {
        state.emotion = holdEmotionAfterInterruption(state.emotion, this.emotion, lastLearner.content);
      }
      // 쉬운 설명: 분노 경고 단계. 방금 고객 말은 지난번에 보낸 단계(rageUsed)로 만들어졌고, 다음 고객 말에 줄 단계(rageNext)를 새로 계산합니다.
      const rageUsed = this.rageSent;
      const earlier = msgs.filter((m) => m.role === "customer").map((m) => m.emotion).slice(0, -1); // 방금 말(감정 아직 없음) 제외
      const rageNext = rageStageFor([...earlier, state.emotion], this.learnerTurns, this.content.persona.initialEmotion);
      // 쉬운 설명: 감정 단계가 바뀌었거나 경고·끊는 말 단계면 통화 중인 AI 고객에게 '지금 감정'(단계별 말투·행동·경고)을 알려 줍니다.
      if (state.emotion !== this.emotion || rageNext !== "none") {
        this.sendSystem(buildEmotionDirective(state.emotion, { voice: true, rage: rageNext }));
      }
      this.rageSent = rageNext;
      this.emotion = state.emotion;
      await db.rpc("set_customer_emotion", { p_session_id: this.session.id, p_emotion: state.emotion });
      await addUsage(this.session.id, usage);

      // 쉬운 설명: 종료 규칙(flow.ts)으로 끝낼지·마무리 신호를 줄지·연결 대기로 둘지 정합니다.
      const outcome = decideTurnOutcome({
        state,
        resolvedAt: this.resolvedAt,
        learnerTurnsSinceWrapUp: this.learnerTurnsSinceWrapUp,
        learnerTurns: this.learnerTurns,
        maxTurns: this.content.maxTurns,
        handoffStatus: this.handoffStatus,
        rageStage: rageUsed,
      });
      if (outcome.startWrapUp) {
        this.resolvedAt = new Date().toISOString();
        await db.from("sessions").update({ resolved_at: this.resolvedAt }).eq("id", this.session.id).then(() => {}, () => {});
        this.sendSystem(WRAP_UP_DIRECTIVE);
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
    });
  }

  /** 통화 중인 AI 고객에게 진행 안내(시스템 메시지)를 보냄. 고객 말로 읽히지 않고 다음 답변에만 반영됨 */
  private sendSystem(text: string) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: { type: "message", role: "system", content: [{ type: "input_text", text }] },
      }),
    );
  }

  /** 고객의 마지막 말이 다 재생되도록 잠시 기다렸다가 종료 */
  private scheduleFinish(reason: string, lastText = "") {
    if (this.endTimer) return;
    // 쉬운 설명: 고객의 마지막 말(예: "정말 무책임하시네요. 끊겠습니다.")이 다 들린 뒤 끊습니다.
    //   목소리는 글자가 다 만들어진 뒤에도 재생이 이어지므로, 말을 시작한 시각 + 글자 수 × 약 0.18초 + 여유 2초까지 기다립니다.
    //   (최소 5초, 최대 20초)
    const playEnd = this.responseStartedAt + lastText.length * 180 + 2000;
    const wait = Math.min(20000, Math.max(5000, playEnd - Date.now()));
    this.endTimer = setTimeout(() => void this.finish(reason), wait);
  }

  async finish(reason: string) {
    if (this.ended) return;
    this.ended = true;
    this.dispose();
    await this.writeChain.catch(() => {});
    // 평가·분석이 발화 구간을 쓸 수 있도록, 실습을 끝내기 전에 저장을 마칩니다.
    await this.saveSegments().catch(() => {});
    try {
      await endSession(this.session.id, reason);
    } catch (e) {
      log(this.session.id, "end failed", String(e));
    }
    await hangupCall(this.callId);
    this.ws?.close();
    log(this.session.id, "finished", reason);
  }
}

class Registry {
  private map = new Map<string, SidebandSession>();
  set(id: string, s: SidebandSession) {
    this.map.get(id)?.close();
    this.map.set(id, s);
  }
  delete(id: string, s: SidebandSession) {
    if (this.map.get(id) === s) this.map.delete(id);
  }
  get size() {
    return this.map.size;
  }
}
const registry = new Registry();

export function activeSidebands() {
  return registry.size;
}

/** 웹앱이 통화를 연결한 직후 호출 */
export async function attachSideband(sessionId: string, callId: string) {
  const { data: s } = await db.from("sessions").select("*").eq("id", sessionId).maybeSingle();
  if (!s) throw new Error("session not found");
  const session = s as SessionRow;
  if (session.status !== "active") throw new Error("session not active");
  if (session.openai_call_id !== callId) throw new Error("call id mismatch");

  const { data: c } = await db.from("cohorts").select("*").eq("id", session.cohort_id).single();
  const cohort = c as CohortRow;
  const content = await loadScenarioContent(session.scenario_id, session.scenario_version);
  const learnerTurns = (await getMessages(session.id)).filter((m) => m.role === "learner").length;

  const sb = new SidebandSession(session, callId, content, cohort.time_limit_sec ?? content.timeLimitSec, learnerTurns);
  registry.set(sessionId, sb);
  sb.start();
}

/**
 * 방치된 세션 정리: 브라우저를 닫고 떠난 경우 등.
 * 마지막 활동 후 10분이 지나면 종료하고 평가로 넘긴다.
 */
// 쉬운 설명: 브라우저를 닫고 떠난 대화 정리: 마지막 발화 후 10분이 지나면 '응답 없이 중단'으로 끝내고 평가합니다.
export async function sweepAbandoned() {
  const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data } = await db
    .from("sessions")
    .select("id, openai_call_id")
    .eq("status", "active")
    .lt("last_activity_at", cutoff)
    .limit(50);
  for (const s of (data ?? []) as { id: string; openai_call_id: string | null }[]) {
    if (await endSession(s.id, "abandoned").catch(() => false)) {
      if (s.openai_call_id) await hangupCall(s.openai_call_id);
      log(s.id, "abandoned session closed");
    }
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
function log(sessionId: string, ...args: unknown[]) {
  console.log(`[sideband ${sessionId.slice(0, 8)}]`, ...args);
}
