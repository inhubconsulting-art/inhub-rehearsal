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
 *     (2026-12-24) AI 고객 피드백을 두 종류로 나눠 보냅니다.
 *       ① 계속 유지되는 상태(감정 단계·마무리): 쌓지 않고 '처음 지시문 + 최신 상태'로 통화 지시문을 통째로 새로 씀(session.update).
 *       ② 이번 대답에만 해당하는 것(끊기 전 경고·끊는 말·상담원의 잘한 행동): 대답 직전에 짧은 쪽지로 보냄(가까운 지시를 더 잘 따름).
 *     대화 내용은 그대로 남습니다. 판단 AI가 상담원의 잘한 행동(사과+해결책, 공감)을 잡으면 그 점을 인정하라는 안내가 ②에 들어갑니다.
 *     '끊는 말' 안내를 보낸 뒤에는 고객이 실제로 끊는 말을 했을 때만 통화를 끝냅니다(flow.ts).
 *     말 끊김 쪽지는 '그 한 번'만 쓰고 다음 고객 대답이 끝나면 대화 기록에서 지웁니다(쌓이면 매번 따지던 문제).
 *     0.7초 미만·4자 이하로 겹친 소리(맞장구·잡음)는 끼어들기로 보지 않고, 재생 중인지는 OpenAI 실제 재생 신호로 판단합니다.
 *     (2026-12-24) OpenAI 자동 대답·자동 멈춤을 껐습니다. 상담원 말이 끝나면 여기서 '대답하세요'(response.create)를 보내고,
 *     고객 말 도중의 0.7초 미만 맞장구에는 대답하지 않습니다(고객은 하던 말을 계속). 고객 목소리를 멈추는 건 브라우저가 합니다.
 *     시나리오가 '판단 후 대답'(voice.replyTiming=afterJudge, 시험 기능)이면 상담원 말이 끝나자마자 먼저 판단하고,
 *     피드백을 고친 뒤 AI 고객에게 대답하라고 신호(response.create)를 보냅니다. 판단이 3초 넘게 걸리면 기다리지 않고 대답시킵니다.
 * 리뷰 포인트: 음성 대화의 규칙(제한 시간 + 15초 여유, 고객이 끝낼 때 마지막 말이 다 들릴 만큼 기다렸다 끊기,
 *         10분간 아무 말 없으면 '중단'으로 정리)이 운영 기준과 맞는지 확인하세요.
 * =====================
 */
import WebSocket from "ws";
import {
  BACKCHANNEL_MAX_MS,
  BEHAVIOR_LABELS,
  buildCustomerInstructions,
  buildLiveFeedbackParts,
  buildTurnNote,
  buildReconnectBlock,
  decideTurnOutcome,
  EVENT_TYPES,
  holdEmotionAfterInterruption,
  INTERRUPTED_DIRECTIVE,
  markInterruptions,
  rageStageFor,
  type BehaviorTag,
  type RageStage,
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

/** 판단 후 대답: 판단을 기다리는 최대 시간. 넘으면 판단 없이 대답시킵니다(고객이 멍하니 멈춰 있지 않게) */
const PRE_JUDGE_TIMEOUT_MS = 3000;
/** 이보다 짧게 겹친 소리(맞장구·잡음)는 끼어들기로 보지 않음. 브라우저가 고객 목소리를 멈추는 기준과 같은 값(scenario.ts) */
const MIN_INTERRUPT_MS = BACKCHANNEL_MAX_MS;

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
  /** 고객 목소리가 실제로 나오는 중인지 (OpenAI output_audio_buffer.started/stopped 신호). 신호를 한 번도 못 받았으면 위 추정을 씀 */
  private audioPlaying = false;
  private sawAudioSignal = false;
  /** 지금 대화 기록에 들어가 있는 말 끊김 쪽지 번호 (다음 고객 대답이 끝나면 지움 → 쌓이지 않음) */
  private interruptNoteId: string | null = null;
  /** 말 끊김 쪽지를 보고 만들어진 고객 대답 번호 (그 대답이 끝나면 쪽지를 지움) */
  private interruptNoteResponseId: string | null = null;
  private interruptNoteSeq = 0;
  /** 고객 말 도중에 시작된 수강생 말 (OpenAI item_id) */
  private interruptItems = new Set<string>();
  /** 고객 말 도중 짧게 낸 맞장구 소리(OpenAI 항목 번호). 고객이 여기에 대답하지 않게 함 */
  private backchannelItems = new Set<string>();
  /** 끼어든 수강생 말의 DB 순번 (감정 판단 글에 표시) */
  private interruptedSeqs = new Set<number>();
  private segmentsSaving: Promise<void> | null = null;
  /** 마무리 신호를 준 시각과 그 뒤 수강생 발화 수 */
  private resolvedAt: string | null;
  private learnerTurnsSinceWrapUp = 0;
  private handoffStatus: "pending" | "done" | null;
  /** 지금 통화 지시문의 피드백 부분 (같은 글이면 다시 보내지 않음). 처음 값은 웹앱이 통화를 열 때 넣은 감정 안내와 같음 */
  private lastFeedback: string;
  /** '판단 후 대답' 시험 기능을 쓰는 통화인지 (시나리오 voice.replyTiming) */
  private readonly afterJudge: boolean;
  /** 판단 후 대답: 상담원 말이 새로 확정될 때마다 1씩 올림. 판단이 끝났을 때 번호가 바뀌었으면(상담원이 또 말함) 그 판단은 버림 */
  private replyGen = 0;
  /** 판단 후 대답: 고객이 대답하기 전에 미리 판단한 감정 (그 대답을 저장할 때 이 감정으로 기록) */
  private preJudged: { emotion: number } | null = null;

  constructor(
    readonly session: SessionRow,
    readonly callId: string,
    readonly content: ScenarioContent,
    readonly timeLimitSec: number,
    initialLearnerTurns: number,
    /** 처음 지시문(고객 설정 + 재접속이면 지금까지의 대화). 피드백을 바꿀 때마다 이 뒤에 최신 피드백을 붙여 통째로 새로 씀 */
    readonly baseInstructions: string,
  ) {
    this.emotion = session.current_emotion ?? content.persona.initialEmotion;
    this.learnerTurns = initialLearnerTurns;
    this.resolvedAt = session.resolved_at ?? null;
    this.handoffStatus = session.handoff?.status ?? null;
    this.afterJudge = content.voice.replyTiming === "afterJudge";
    this.lastFeedback = buildLiveFeedbackParts({ emotion: this.emotion }).join("\n\n");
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
        //   목소리가 나오는 중인지는 OpenAI의 실제 재생 신호로 보고, 신호가 없을 때만 글자 수로 추정합니다(12/24: 추정이 길어 오판이 많았음).
        const playing = this.sawAudioSignal ? this.audioPlaying : Date.now() < this.customerPlayUntil;
        const interrupting = this.aiResponding || playing;
        if (typeof ev.audio_start_ms === "number") this.openSegment = { start_ms: ev.audio_start_ms, during_ai: interrupting };
        if (interrupting) {
          if (ev.item_id) this.interruptItems.add(ev.item_id);
          this.customerPlayUntil = 0;
          // AI 고객에게 바로 알림 → 다음 답변 첫마디에서 말이 끊긴 것에 반응 (짧은 맞장구면 무시하라고 안내에 있음)
          this.sendInterruptNote();
        }
        break;
      }
      case "input_audio_buffer.speech_stopped": {
        const seg = this.openSegment;
        if (seg && typeof ev.audio_end_ms === "number") {
          this.segments.push({ ...seg, end_ms: ev.audio_end_ms });
          // 쉬운 설명: 1초도 안 되는 소리(맞장구·잡음)였으면 끼어들기로 보지 않고 쪽지도 바로 지웁니다.
          if (seg.during_ai && ev.audio_end_ms - seg.start_ms < MIN_INTERRUPT_MS) {
            if (ev.item_id) {
              this.interruptItems.delete(ev.item_id);
              this.backchannelItems.add(ev.item_id);
            }
            this.deleteInterruptNote();
          }
        }
        this.openSegment = null;
        break;
      }
      case "response.created":
        this.aiResponding = true;
        this.responseStartedAt = Date.now();
        // 말 끊김 쪽지를 보고 만드는 대답이면 번호를 기억 → 이 대답이 끝나면 쪽지를 지움
        if (this.interruptNoteId && !this.interruptNoteResponseId) this.interruptNoteResponseId = ev.response?.id ?? null;
        break;

      // 쉬운 설명: 고객 목소리가 실제로 재생되기 시작/끝난 신호 (끼어들기 판단용)
      case "output_audio_buffer.started":
        this.sawAudioSignal = true;
        this.audioPlaying = true;
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.sawAudioSignal = true;
        this.audioPlaying = false;
        break;

      case "input_audio_buffer.committed":
        if (ev.item_id) this.pendingUserItems.add(ev.item_id);
        // 쉬운 설명: 자동 대답을 꺼 두었으므로(scenario.ts turnDetectionFor) 상담원 말이 끝나면 여기서 '대답하세요'를 보냅니다.
        //   고객 말 도중의 짧은 맞장구면 대답하지 않습니다(고객은 하던 말을 계속). '판단 후 대답'이면 글자로 바뀐 뒤 판단하고 대답합니다.
        if (!this.afterJudge && !(ev.item_id && this.backchannelItems.has(ev.item_id))) this.requestReply();
        break;

      // 쉬운 설명: 수강생 말이 글자로 바뀌면 저장합니다.
      case "conversation.item.input_audio_transcription.completed": {
        if (ev.item_id) this.pendingUserItems.delete(ev.item_id);
        const text = String(ev.transcript ?? "").trim();
        const backchannel = !!ev.item_id && this.backchannelItems.delete(ev.item_id);
        if (text && backchannel) {
          // 쉬운 설명: 고객 말 도중의 맞장구("네", "아~")는 기록만 하고, 상담원 차례로 세지 않고 대답·판단도 하지 않습니다.
          void this.enqueue(() => appendMessage(this.session.id, "learner", text));
        } else if (text) {
          this.learnerTurns += 1;
          if (this.resolvedAt) this.learnerTurnsSinceWrapUp += 1;
          let interrupted = !!ev.item_id && this.interruptItems.delete(ev.item_id);
          // 쉬운 설명: 끼어든 말이 "네", "음"처럼 4자 이하면 끼어들기로 보지 않고 쪽지도 지웁니다.
          if (interrupted && text.replace(/[\s.,!?~…]/g, "").length <= 4) {
            interrupted = false;
            this.deleteInterruptNote();
          }
          void this.enqueue(async () => {
            const row = await appendMessage(this.session.id, "learner", text);
            if (interrupted) this.interruptedSeqs.add(row.seq);
          });
          // 쉬운 설명: '판단 후 대답'이면 여기서 먼저 판단하고, 피드백을 고친 뒤 AI 고객에게 대답하라고 합니다.
          if (this.afterJudge) void this.judgeThenReply(++this.replyGen);
        } else if (this.afterJudge && !backchannel) {
          this.requestReply(); // 글자로 못 바꿨으면 판단 없이 바로 대답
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

      case "conversation.item.input_audio_transcription.failed": {
        if (ev.item_id) this.pendingUserItems.delete(ev.item_id);
        const backchannel = !!ev.item_id && this.backchannelItems.delete(ev.item_id);
        if (this.afterJudge && !backchannel) this.requestReply(); // 글자로 못 바꿨으면 판단 없이 바로 대답
        break;
      }

      // 쉬운 설명: AI 고객 말이 끝나면 그 글자를 저장합니다.
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done": {
        const text = String(ev.transcript ?? "").trim();
        // 쉬운 설명: 목소리는 글자가 다 만들어진 뒤에도 재생이 이어지므로, 대략 언제까지 들리는지 기억해 둡니다
        //   (끼어들기 판단용. 실제 재생 신호가 오면 그걸 우선 씀. 12/24: 글자당 0.18초 → 0.15초로 줄임)
        this.customerPlayUntil = this.responseStartedAt + text.length * 150;
        if (text) void this.onCustomerUtterance(text);
        break;
      }

      // 쉬운 설명: AI가 한 번 말할 때마다 사용량(비용 계산용)을 누적합니다.
      case "response.done": {
        this.aiResponding = false;
        // 쉬운 설명: 말 끊김 쪽지를 반영한 대답이 끝났으면 쪽지를 지웁니다(대화 기록에 쌓여 매번 따지는 문제 방지).
        if (this.interruptNoteResponseId && ev.response?.id === this.interruptNoteResponseId) this.deleteInterruptNote();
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
      // 쉬운 설명: '판단 후 대답'으로 이미 이 대답 전에 감정을 판단했다면(pre), 이번 판단은 종료·마무리 판단에만 씁니다.
      const pre = this.preJudged;
      this.preJudged = null;
      const t0 = Date.now();
      const { state, usage } = await classifyCustomerState(this.content, this.judgeLines(msgs), this.emotion);
      // 쉬운 설명: 바로 앞 수강생 말이 끼어든 말이면, 이번 턴에는 감정을 직전보다 내리지 않습니다(flow.ts).
      const lastLearner = msgs.filter((m) => m.role === "learner").at(-1);
      if (lastLearner && this.interruptedSeqs.has(lastLearner.seq)) {
        state.emotion = holdEmotionAfterInterruption(state.emotion, this.emotion, lastLearner.content);
      }
      // 고객은 미리 판단한 감정으로 대답했으므로 그 감정으로 기록합니다(다음 판단의 '직전 감정'도 이것)
      if (pre) state.emotion = pre.emotion;
      // 쉬운 설명: 분노 경고 단계. 방금 고객 말은 지난번에 보낸 단계(rageUsed)로 만들어졌고, 다음 고객 말에 줄 단계(rageNext)를 새로 계산합니다.
      //   '판단 후 대답'이면 다음 단계는 다음 상담원 말을 들은 뒤 미리 판단할 때 정하므로 여기서는 그대로 둡니다.
      const rageUsed = this.rageSent;
      if (!pre) {
        const earlier = msgs.filter((m) => m.role === "customer").map((m) => m.emotion).slice(0, -1); // 방금 말(감정 아직 없음) 제외
        this.rageSent = rageStageFor([...earlier, state.emotion], this.learnerTurns, this.content.persona.initialEmotion);
      }
      this.emotion = state.emotion;
      await db.rpc("set_customer_emotion", { p_session_id: this.session.id, p_emotion: state.emotion });
      await addUsage(this.session.id, usage);
      log(this.session.id, pre ? "judge(after reply)" : "judge", this.judgeSummary(state.emotion, pre ? [] : state.behaviors, state.reason, t0));

      // 쉬운 설명: 종료 규칙(flow.ts)으로 끝낼지·마무리 신호를 줄지·연결 대기로 둘지 정합니다.
      const outcome = decideTurnOutcome({
        state,
        resolvedAt: this.resolvedAt,
        learnerTurnsSinceWrapUp: this.learnerTurnsSinceWrapUp,
        learnerTurns: this.learnerTurns,
        maxTurns: this.content.maxTurns,
        handoffStatus: this.handoffStatus,
        rageStage: rageUsed,
        customerText: text,
      });
      if (outcome.startWrapUp) {
        this.resolvedAt = new Date().toISOString();
        await db.from("sessions").update({ resolved_at: this.resolvedAt }).eq("id", this.session.id).then(() => {}, () => {});
      }
      // 쉬운 설명: ① 계속 유지되는 상태(감정·마무리)가 달라졌으면 통화 지시문을 통째로 새로 씁니다.
      //   ② 바로 대답 방식이면 다음 대답에 쓸 쪽지(경고·끊는 말·잘한 행동)를 지금 보냅니다.
      //   (판단 후 대답 방식은 다음 상담원 말을 듣고 판단한 뒤, 대답 직전에 보냄)
      this.applyFeedback(this.emotion, this.rageSent);
      if (!pre && !outcome.endReason) this.sendTurnNote(this.rageSent, state.behaviors);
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

  /** 감정 판단용 대화 글: 끼어든 상담원 말 앞에 표시를 붙임 (DB 원문은 그대로) */
  private judgeLines(msgs: { seq: number; role: "learner" | "customer"; content: string }[]) {
    return markInterruptions(
      msgs.map((m) => ({ seq: m.seq, role: m.role, content: m.content })),
      this.interruptedSeqs,
    );
  }

  /** 시험 확인용 기록 (Railway 로그): 감정·잘한 행동·근거·판단에 걸린 시간 */
  private judgeSummary(emotion: number, behaviors: readonly BehaviorTag[], reason: string, t0: number) {
    const tags = behaviors.map((b) => BEHAVIOR_LABELS[b]).join(",") || "-";
    return `감정 ${emotion} · 잘한 행동 ${tags} · ${Date.now() - t0}ms · ${reason}`;
  }

  /**
   * 쉬운 설명: AI 고객 피드백을 '지금 상황 전체' 한 벌(마무리·잘한 행동·감정·경고 규칙)로 만들어,
   *   지난번과 달라졌으면 통화 지시문을 '처음 지시문 + 이 피드백'으로 통째로 새로 씁니다(session.update).
   *   대화 기록은 그대로 남고, 지난 피드백(예: '끊겠다고 경고하세요')은 남지 않습니다.
   */
  private applyFeedback(emotion: number, rage: RageStage): boolean {
    const text = buildLiveFeedbackParts({ emotion, rage, wrapUp: Boolean(this.resolvedAt) }).join("\n\n");
    if (text === this.lastFeedback) return false;
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    this.lastFeedback = text;
    ws.send(
      JSON.stringify({
        type: "session.update",
        session: { type: "realtime", instructions: `${this.baseInstructions}\n\n${text}` },
      }),
    );
    return true;
  }

  /** 쉬운 설명: 다음 대답 한 번에만 해당하는 쪽지(끊기 전 경고·끊는 말·상담원의 잘한 행동). 보낼 것이 없으면 아무것도 안 함 */
  private sendTurnNote(rage: RageStage, behaviors: readonly BehaviorTag[]) {
    const note = buildTurnNote({ rage, behaviors });
    if (note) this.sendSystem(note);
  }

  /** 통화 중인 AI 고객에게 '그 순간'의 안내(시스템 메시지)를 보냄 (말 끊김 안내, 대답 직전 쪽지). 고객 말로 읽히지 않고 다음 답변에만 반영됨 */
  private sendSystem(text: string, id?: string): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(
      JSON.stringify({
        type: "conversation.item.create",
        item: { ...(id ? { id } : {}), type: "message", role: "system", content: [{ type: "input_text", text }] },
      }),
    );
    return true;
  }

  /** 쉬운 설명: 말 끊김 쪽지 보내기. 번호를 붙여 보내서 나중에 지울 수 있게 합니다(남아 있던 쪽지는 먼저 지움). */
  private sendInterruptNote() {
    this.deleteInterruptNote();
    const id = `intr_${this.callId.slice(-8)}_${++this.interruptNoteSeq}`.slice(0, 32);
    if (this.sendSystem(INTERRUPTED_DIRECTIVE, id)) this.interruptNoteId = id;
  }

  /** 쉬운 설명: 말 끊김 쪽지를 대화 기록에서 지우기 (그 한 번만 쓰고 쌓이지 않게) */
  private deleteInterruptNote() {
    const id = this.interruptNoteId;
    this.interruptNoteId = null;
    this.interruptNoteResponseId = null;
    const ws = this.ws;
    if (!id || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "conversation.item.delete", item_id: id }));
  }

  /** AI 고객에게 '이제 대답하세요' 신호 (자동 대답을 꺼 두었으므로 모든 대답은 이 신호로 시작) */
  private requestReply() {
    const ws = this.ws;
    if (this.ended || !ws || ws.readyState !== WebSocket.OPEN) return;
    // 쉬운 설명: 상담원이 끼어들었는데 고객 대답이 아직 만들어지는 중이면, 그 대답을 먼저 멈추고 새로 대답하게 합니다
    //   (브라우저도 멈추라고 보내지만, 순서가 엇갈려 '이미 대답 중' 오류가 나지 않게 한 번 더).
    if (this.aiResponding) ws.send(JSON.stringify({ type: "response.cancel" }));
    ws.send(JSON.stringify({ type: "response.create" }));
  }

  /**
   * 쉬운 설명: '판단 후 대답' (시험 기능). 상담원 말이 글자로 확정되면
   *   ① 판단 AI가 그 말을 듣고 난 고객 감정·잘한 행동을 먼저 판단하고 ② 피드백(지시문)을 고친 뒤 ③ AI 고객에게 대답하라고 합니다.
   *   판단이 PRE_JUDGE_TIMEOUT_MS 넘게 걸리거나 실패하면 기다리지 않고 대답시킵니다(이때는 바로 대답 방식처럼 대답 뒤에 판단).
   *   판단하는 사이 상담원이 또 말하면(번호가 바뀜, 또는 지금 말하는 중) 이 판단은 버리고 다음 말에서 다시 합니다.
   */
  private async judgeThenReply(gen: number) {
    await this.writeChain.catch(() => {}); // 방금 상담원 말이 저장될 때까지
    if (gen !== this.replyGen || this.ended) return;
    const t0 = Date.now();
    const judged = this.preJudge().catch((e) => {
      log(this.session.id, "pre-judge failed", String(e));
      return null;
    });
    const result = await Promise.race([judged, sleep(PRE_JUDGE_TIMEOUT_MS).then(() => "timeout" as const)]);
    if (gen !== this.replyGen || this.ended) return;
    if (this.openSegment) return; // 상담원이 다시 말하는 중 → 그 말이 끝나면 다시 판단
    if (result && result !== "timeout") {
      this.preJudged = { emotion: result.emotion };
      this.rageSent = result.rage;
      this.applyFeedback(result.emotion, result.rage);
      this.sendTurnNote(result.rage, result.behaviors);
      log(this.session.id, "judge(before reply)", this.judgeSummary(result.emotion, result.behaviors, result.reason, t0));
    } else {
      log(this.session.id, "judge(before reply) skipped", result === "timeout" ? `${PRE_JUDGE_TIMEOUT_MS}ms 넘음` : "실패");
    }
    this.requestReply();
  }

  /** 판단 후 대답: 상담원의 마지막 말까지 보고 '고객이 곧 대답할 감정'·잘한 행동·경고 단계를 정함 */
  private async preJudge() {
    const msgs = await getMessages(this.session.id);
    const { state, usage } = await classifyCustomerState(this.content, this.judgeLines(msgs), this.emotion, { beforeReply: true });
    void addUsage(this.session.id, usage).catch(() => {});
    const lastLearner = msgs.filter((m) => m.role === "learner").at(-1);
    let emotion = state.emotion;
    if (lastLearner && this.interruptedSeqs.has(lastLearner.seq)) {
      emotion = holdEmotionAfterInterruption(emotion, this.emotion, lastLearner.content);
    }
    // 쉬운 설명: 경고 단계는 '지금까지 고객 감정들 + 곧 할 대답의 감정'으로 계산합니다(바로 대답 방식보다 한 턴 빨리 경고).
    const earlier = msgs.filter((m) => m.role === "customer").map((m) => m.emotion);
    const rage = rageStageFor([...earlier, emotion], this.learnerTurns, this.content.persona.initialEmotion);
    return { emotion, rage, behaviors: state.behaviors, reason: state.reason };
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
  const prev = await getMessages(session.id);
  const learnerTurns = prev.filter((m) => m.role === "learner").length;
  // 쉬운 설명: 웹앱(voice/route.ts)이 통화를 열 때 넣은 것과 같은 '처음 지시문'(감정 안내 빼고). 피드백을 바꿀 때마다 이 뒤에 최신 피드백을 붙입니다.
  const baseInstructions = buildCustomerInstructions(content, "voice") + buildReconnectBlock(prev);

  const sb = new SidebandSession(session, callId, content, cohort.time_limit_sec ?? content.timeLimitSec, learnerTurns, baseInstructions);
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
