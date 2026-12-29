/**
 * ===== 쉬운 설명 =====
 * 무엇: GPT-Live·Gemini Live 음성 통화에서 '확정된 말 한 마디'를 받아 저장하는 서버 창구.
 *     수강생 말이면 저장만 하고, 고객 말이면 저장 → 고객 감정 판단 → 종료 규칙(flow.ts) 판단까지 합니다.
 *     통화 중인 AI 고객에게 전할 피드백(진행 안내) '지금 상황 전체' 한 벌을 돌려줍니다(브라우저가 필요할 때 AI 고객에게 슬쩍 전달).
 *     판단 AI가 상담원의 잘한 행동(사과+해결책, 공감)을 잡으면 그 점을 인정하라는 안내도 들어갑니다(2026-12-24).
 * 언제: 새 발화 모델(GPT-Live·Gemini Live) 음성 대화 중, 한 사람의 말이 끝날 때마다.
 * 리뷰 포인트: 기존 OpenAI 실시간 방식은 상시 서버(worker, apps/worker/src/sideband.ts)가 같은 일을 합니다.
 *         이 창구는 그 일을 웹 서버에서 똑같이 하는 것입니다(감정 판단·종료 규칙은 같은 공통 코드 사용).
 *         OpenAI 실시간 통화에는 쓰지 않습니다(두 번 저장되지 않도록 막아 둠).
 *         '매우 화남'이 이어지면 다음 고객 말에 '경고 → 끊는 말' 안내를 보내고, 끊는 말 뒤에도 그대로면 종료합니다(flow.ts).
 *         브라우저가 '고객 말 도중에 수강생이 끼어든 뒤'라고 알려 주면(afterInterruption), 감정 판단 글에서 그 수강생 말 앞에
 *         '[상담원이 고객 말을 끊고 말함]' 표시를 붙입니다(DB 원문은 그대로).
 * =====================
 */
import { z } from "zod";
import {
  buildLiveFeedbackParts,
  buildTurnNote,
  decideTurnOutcome,
  holdEmotionAfterInterruption,
  markInterruptions,
  rageStageFor,
  speechProviderFor,
  type TranscriptLine,
} from "@inhub/shared";
import { adminClient } from "@/lib/supabase/admin";
import { apiError, HttpError, requireApiUser } from "@/lib/auth";
import {
  addUsage,
  appendMessage,
  effectiveTimeLimit,
  endSession,
  getCohort,
  getMessages,
  getOwnSession,
  loadScenarioContent,
  setCustomerEmotion,
} from "@/lib/domain";
import { classifyCustomerState } from "@/lib/openai";

export const maxDuration = 60;

const Body = z.object({
  role: z.enum(["learner", "customer"]),
  content: z.string().trim().min(1).max(4000),
  /** (고객 말일 때) 바로 앞 수강생 말이 고객 말 도중에 끼어든 것인지 */
  afterInterruption: z.boolean().optional(),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser();
    const session = await getOwnSession(u, id);
    if (session.status !== "active") return Response.json({ ended: true });
    if (session.mode !== "voice") throw new HttpError(400, "음성 대화가 아닙니다.");
    const body = Body.safeParse(await req.json());
    if (!body.success) throw new HttpError(400, "잘못된 요청입니다.");

    const content = await loadScenarioContent(session.scenario_id, session.scenario_version);
    if (speechProviderFor(content.voice.model) === "openai") {
      throw new HttpError(400, "OpenAI 실시간 통화는 상시 서버가 기록합니다.");
    }

    const cohort = await getCohort(session.cohort_id);
    // 쉬운 설명: 제한 시간 + 30초 여유가 지났으면 저장하지 않고 대화를 끝냅니다.
    if (Date.now() - new Date(session.started_at).getTime() > (effectiveTimeLimit(cohort, content) + 30) * 1000) {
      await endSession(session, "time_limit");
      return Response.json({ ended: true });
    }

    // 쉬운 설명: 수강생 말은 저장만 합니다.
    if (body.data.role === "learner") {
      await appendMessage(session.id, "learner", body.data.content);
      return Response.json({ ended: false });
    }

    // 쉬운 설명: 고객 말: 저장 → 감정 판단 → 종료 규칙. (worker 의 onCustomerUtterance 와 같은 순서)
    const customerMsg = await appendMessage(session.id, "customer", body.data.content);
    const history = await getMessages(session.id);
    // 쉬운 설명: 끼어든 뒤의 고객 말이면, 그 앞 수강생 말에 '말을 끊고 말함' 표시를 붙여 감정 판단에 반영합니다.
    const interruptedSeq = body.data.afterInterruption
      ? history.filter((m) => m.role === "learner" && m.seq < customerMsg.seq).at(-1)?.seq
      : undefined;
    const lines: TranscriptLine[] = markInterruptions(
      history.map((m) => ({ seq: m.seq, role: m.role, content: m.content })),
      interruptedSeq != null ? [interruptedSeq] : [],
    );
    const prevEmotion = session.current_emotion ?? content.persona.initialEmotion;
    const { state, usage } = await classifyCustomerState(content, lines, prevEmotion);
    // 쉬운 설명: 바로 앞 수강생 말이 끼어든 말이면, 이번 턴에는 감정을 직전보다 내리지 않습니다(flow.ts).
    if (interruptedSeq != null) {
      state.emotion = holdEmotionAfterInterruption(state.emotion, prevEmotion, history.find((m) => m.seq === interruptedSeq)?.content);
    }
    await setCustomerEmotion(session.id, state.emotion);
    await addUsage(session.id, usage);

    const learnerTurns = history.filter((m) => m.role === "learner").length;
    // 쉬운 설명: 분노 경고 단계. 방금 고객 말을 만들 때 쓴 단계(종료 판단용)와, 다음 고객 말에 줄 단계(안내용).
    const earlier = history.filter((m) => m.role === "customer" && m.seq < customerMsg.seq).map((m) => m.emotion);
    const rageUsed = rageStageFor(earlier, learnerTurns, content.persona.initialEmotion, content.domain);
    const rageNext = rageStageFor([...earlier, state.emotion], learnerTurns, content.persona.initialEmotion, content.domain);

    const learnerTurnsSinceWrapUp = session.resolved_at
      ? history.filter((m) => m.role === "learner" && Date.parse(m.created_at) > Date.parse(session.resolved_at!)).length
      : 0;
    const outcome = decideTurnOutcome({
      state,
      resolvedAt: session.resolved_at,
      learnerTurnsSinceWrapUp,
      learnerTurns,
      maxTurns: content.maxTurns,
      handoffStatus: session.handoff?.status,
      rageStage: rageUsed,
      customerText: body.data.content,
      domain: content.domain,
    });
    if (outcome.startWrapUp) {
      await adminClient().from("sessions").update({ resolved_at: new Date().toISOString() }).eq("id", session.id).then(() => {}, () => {});
    }

    // 쉬운 설명: AI 고객 피드백 두 종류 (prompt.ts buildLiveFeedbackParts / buildTurnNote).
    //   feedback = 계속 유지되는 상태(마무리 단계·지금 감정). GPT-Live·Gemini 는 지시문을 바꿀 수 없어 덧붙이므로
    //     맨 앞에 '갱신 머리말'을 붙입니다(처음 고객 설정은 그대로 지키라고 명시).
    //     shouldSend: 감정이 바뀜·경고 단계·마무리 시작 중 하나면 true. 브라우저는 이것과 '지난번과 글이 달라졌는지'로 보낼지 정합니다.
    //   turnNote = 다음 대답 한 번에만 해당하는 쪽지(끊기 전 경고·끊는 말·상담원의 좋은 응대). 있으면 매번 보냅니다(가장 마지막에).
    const feedback = buildLiveFeedbackParts({
      emotion: state.emotion,
      rage: rageNext,
      wrapUp: Boolean(session.resolved_at) || outcome.startWrapUp,
      liveHeader: true,
      domain: content.domain,
    });
    const shouldSend = state.emotion !== prevEmotion || rageNext !== "none" || outcome.startWrapUp;
    const turnNote = outcome.endReason ? "" : buildTurnNote({ rage: rageNext, behaviors: state.behaviors, domain: content.domain });
    if (outcome.handoffPending) {
      await adminClient()
        .from("sessions")
        .update({ handoff: { status: "pending", at: new Date().toISOString() } })
        .eq("id", session.id)
        .then(() => {}, () => {});
    }
    // 쉬운 설명: 끝낼 때가 되면 바로 종료합니다. 화면이 종료 안내를 몇 초 보여 주는 동안 고객의 마지막 말이 마저 들립니다.
    if (outcome.endReason) await endSession(session, outcome.endReason);

    return Response.json({
      seq: customerMsg.seq,
      emotion: state.emotion,
      ended: Boolean(outcome.endReason),
      // GPT-Live 는 안내 한 번에 길이 제한(약 500토큰)이 있어 조각으로 나눠 순서대로 보냅니다.
      feedback,
      shouldSend,
      turnNote,
      // 쉬운 설명: 시험 확인용. 판단 AI가 잡은 잘한 행동과 근거를 브라우저 개발자 도구(Console)에 보여 줍니다.
      behaviors: state.behaviors,
      reason: state.reason,
    });
  } catch (e) {
    return apiError(e);
  }
}
