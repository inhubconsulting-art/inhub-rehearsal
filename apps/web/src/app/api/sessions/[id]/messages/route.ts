/**
 * ===== 쉬운 설명 =====
 * 무엇: 텍스트 대화 한 턴을 처리하는 서버 창구. 수강생 메시지 저장 → AI 고객 답변을 글자 단위로 흘려보냄 → 답변 저장 →
 *     고객 감정·종료 판단 → 필요하면 대화 종료.
 * 언제: 텍스트 모드에서 수강생이 메시지를 보낼 때마다.
 * 리뷰 포인트: 흐름을 위에서 아래로 따라 읽어 보세요. 종료 규칙은 packages/shared/src/flow.ts 한 곳에 있습니다
 *         (고객 마무리 인사, 상담원 마무리 인사, 용건 해결 후 마무리 신호·자동 종료, 연결 대기, 턴 수 초과).
 *         마무리 신호가 시작된 뒤에는 AI 고객 지시문 끝에 '이제 인사하고 끝내세요'를 붙입니다.
 *         매 턴 지시문 끝에 '지금 고객 감정'도 붙여, 감정 점수에 따라 AI 고객의 말투와 행동이 달라지게 합니다.
 *         '매우 화남'이 이어지면 끊기 전에 경고 한 번 → 그래도 그대로면 끊는 말을 하고 종료합니다(flow.ts rageStageFor).
 * =====================
 */
import { z } from "zod";
import { buildCustomerInstructions, buildTurnDirectives, decideTurnOutcome, rageStageFor, type TranscriptLine } from "@inhub/shared";
import { adminClient } from "@/lib/supabase/admin";
import { apiError, audit, HttpError, requireApiUser } from "@/lib/auth";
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
import { classifyCustomerState, openai, reasoningOpt } from "@/lib/openai";
import { serverEnv } from "@/lib/env";

export const maxDuration = 60;

const Body = z.object({ content: z.string().trim().min(1).max(2000) });

/**
 * 텍스트 대화 한 턴. 응답은 NDJSON 스트림:
 *  {"t":"delta","v":"..."}  고객 답변 조각
 *  {"t":"done","seq":n}     고객 발화 저장 완료
 *  {"t":"state","emotion":n,"ended":bool,"endReason":string|null,"handoffPending":bool}
 *  {"t":"error","message":"..."}
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser();
    const session = await getOwnSession(u, id);
    if (session.status !== "active") throw new HttpError(409, "이미 종료된 대화입니다.");
    if (session.mode !== "text") throw new HttpError(400, "텍스트 대화가 아닙니다.");

    const body = Body.safeParse(await req.json());
    if (!body.success) throw new HttpError(400, "메시지를 입력해 주세요.");

    const cohort = await getCohort(session.cohort_id);
    const content = await loadScenarioContent(session.scenario_id, session.scenario_version);
    const limit = effectiveTimeLimit(cohort, content);
    // 쉬운 설명: 제한 시간 + 30초 여유가 지났으면 더 이상 대화하지 않고 종료합니다.
    if (Date.now() - new Date(session.started_at).getTime() > (limit + 30) * 1000) {
      await endSession(session, "time_limit");
      throw new HttpError(409, "대화 시간이 끝났습니다.");
    }

    // 쉬운 설명: 1단계: 수강생 메시지를 저장합니다.
    const learnerMsg = await appendMessage(session.id, "learner", body.data.content);
    // 부적절 발화 기록 (차단하지 않음, PRD 8장 콘텐츠 안전)
    // 쉬운 설명: 부적절한 표현이 있으면 기록만 남깁니다 (대화를 막지는 않음).
    void openai()
      .moderations.create({ model: "omni-moderation-latest", input: body.data.content })
      .then((m) => {
        if (m.results?.[0]?.flagged) return audit(u.id, "moderation_flagged", session.id, { seq: learnerMsg.seq });
      })
      .catch(() => {});

    const history = await getMessages(session.id);
    const input = history.map((m) => ({
      role: m.role === "learner" ? ("user" as const) : ("assistant" as const),
      content: m.content,
    }));
    const learnerTurns = history.filter((m) => m.role === "learner").length;
    // 쉬운 설명: 이번 고객 답변의 분노 경고 단계 (매우 화남이 이어지면 경고 → 끊는 말). 고객 말마다 저장된 감정으로 계산합니다.
    const rage = rageStageFor(
      history.filter((m) => m.role === "customer").map((m) => m.emotion),
      learnerTurns,
      session.current_emotion ?? content.persona.initialEmotion,
      content.domain,
    );
    // 쉬운 설명: 지시문 끝에 '지금 고객 감정'(감정 점수별 말투·행동)을 붙이고,
    //   고객 용건이 이미 다 처리됐으면(마무리 신호 중) '이제 끝내세요'도 붙입니다.
    //   경고 단계면 '한 번 더 그러면 끊겠다', 마지막 단계면 '끊는 말' 안내도 함께 붙습니다.
    const instructions =
      buildCustomerInstructions(content, "text") +
      buildTurnDirectives({
        emotion: session.current_emotion ?? content.persona.initialEmotion,
        wrapUp: !!session.resolved_at,
        learnerTurns,
        rage,
        domain: content.domain,
      });
    const learnerTurnsSinceWrapUp = session.resolved_at
      ? history.filter((m) => m.role === "learner" && Date.parse(m.created_at) > Date.parse(session.resolved_at!)).length
      : 0;

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (o: unknown) => controller.enqueue(encoder.encode(JSON.stringify(o) + "\n"));
        try {
          let reply = "";
          const usage: Record<string, number> = {};
          // 쉬운 설명: 2단계: AI 고객 답변을 받아 글자가 생기는 대로 화면에 흘려보냅니다.
          const events = await openai().responses.create({
            model: serverEnv.chatModel,
            ...reasoningOpt(),
            instructions,
            input,
            stream: true,
          });
          for await (const ev of events) {
            if (ev.type === "response.output_text.delta") {
              reply += ev.delta;
              send({ t: "delta", v: ev.delta });
            } else if (ev.type === "response.completed") {
              usage.text_input_tokens = ev.response.usage?.input_tokens ?? 0;
              usage.text_output_tokens = ev.response.usage?.output_tokens ?? 0;
            }
          }
          reply = reply.trim() || "…";
          // 쉬운 설명: 3단계: 완성된 고객 답변을 저장합니다.
          const customerMsg = await appendMessage(session.id, "customer", reply);
          send({ t: "done", seq: customerMsg.seq });

          const lines: TranscriptLine[] = [...history, customerMsg].map((m) => ({
            seq: m.seq,
            role: m.role,
            content: m.content,
          }));
          // 쉬운 설명: 4단계: 고객 감정과 '대화를 끝내려 하는지'를 판단해 기록합니다.
          const { state, usage: cUsage } = await classifyCustomerState(
            content,
            lines,
            session.current_emotion ?? content.persona.initialEmotion,
          );
          await setCustomerEmotion(session.id, state.emotion);
          await addUsage(session.id, {
            text_input_tokens: (usage.text_input_tokens ?? 0) + (cUsage.text_input_tokens ?? 0),
            text_output_tokens: (usage.text_output_tokens ?? 0) + (cUsage.text_output_tokens ?? 0),
          });

          // 쉬운 설명: 5단계: 종료 규칙(flow.ts)으로 끝낼지·마무리 신호를 줄지·연결 대기로 둘지 정합니다.
          const outcome = decideTurnOutcome({
            state,
            resolvedAt: session.resolved_at,
            learnerTurnsSinceWrapUp,
            learnerTurns,
            maxTurns: content.maxTurns,
            handoffStatus: session.handoff?.status,
            rageStage: rage,
            customerText: reply,
            domain: content.domain,
          });
          // DB 칸이 아직 없으면(SQL 실행 전) 기록만 건너뛰고 대화는 계속합니다.
          if (outcome.startWrapUp) {
            await adminClient().from("sessions").update({ resolved_at: new Date().toISOString() }).eq("id", session.id).then(() => {}, () => {});
          }
          if (outcome.handoffPending) {
            await adminClient()
              .from("sessions")
              .update({ handoff: { status: "pending", at: new Date().toISOString() } })
              .eq("id", session.id)
              .then(() => {}, () => {});
          }
          if (outcome.endReason) await endSession(session, outcome.endReason);
          send({
            t: "state",
            emotion: state.emotion,
            ended: Boolean(outcome.endReason),
            endReason: outcome.endReason,
            handoffPending: outcome.handoffPending || session.handoff?.status === "pending",
          });
        } catch (err) {
          console.error(err);
          send({ t: "error", message: "AI 고객 응답 중 오류가 발생했습니다. 다시 보내 주세요." });
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (e) {
    return apiError(e);
  }
}
