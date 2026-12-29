/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 통화를 연결하는 서버 창구. 브라우저의 연결 요청을 OpenAI에 전달하고, 상시 서버에게 '이 통화를 옆에서
 *     기록하라'고 알립니다.
 * 언제: 음성 모드 대화 화면에 들어올 때, 또는 '다시 연결'을 누를 때.
 * 리뷰 포인트: 수강생이 머뭇거려도 AI가 바로 끼어들지 않도록, 시나리오의 '기다려 주는 정도'(voice.waitForLearner)를
 *         OpenAI 말 끝 판단 설정(semantic_vad)으로 넘깁니다. 기본은 '느긋하게'입니다.
 *         다시 연결할 때 지금까지의 대화를 AI 고객에게 알려줘서 처음부터 다시 시작하지 않게 하는 부분을 확인하세요.
 *         시나리오 발화 모델이 GPT-Live·Gemini Live 면 위쪽에서 갈라져 lib/liveVoice.ts 로 연결합니다.
 *         GPT-Live 는 상시 서버가 GPT-Live 사이드밴드로 붙고(2026-12-24), Gemini 는 붙이지 않습니다. 기존 OpenAI 실시간 연결 코드는 바뀌지 않았습니다.
 * =====================
 */
import { createHash } from "node:crypto";
import { buildCustomerInstructions, buildEmotionDirective, buildReconnectBlock, speechModelFor, speechProviderFor, turnDetectionFor } from "@inhub/shared";
import { apiError, HttpError, requireApiUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { getMessages, getOwnSession, hangupCall, loadScenarioContent } from "@/lib/domain";
import { serverEnv } from "@/lib/env";
import { attachGptLiveSideband, buildLiveInstructions, createGeminiToken, openGptLiveCall } from "@/lib/liveVoice";

export const maxDuration = 30;

/**
 * 쉬운 설명: 브라우저가 연결 전에 '이 시나리오는 어떤 방식으로 연결하나요?'를 묻는 창구.
 *   openai·gpt-live 는 방식 이름만 알려 주고, gemini 는 1회용 임시 열쇠까지 만들어 줍니다.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser();
    const session = await getOwnSession(u, id);
    if (session.status !== "active") throw new HttpError(409, "이미 종료된 대화입니다.");
    if (session.mode !== "voice") throw new HttpError(400, "음성 대화가 아닙니다.");
    const content = await loadScenarioContent(session.scenario_id, session.scenario_version);
    const provider = speechProviderFor(content.voice.model);
    if (provider !== "gemini") return Response.json({ provider });
    // 이전 OpenAI 실시간 통화가 남아 있으면 정리 (모델을 바꾼 뒤 다시 연결하는 경우)
    if (session.openai_call_id) {
      await hangupCall(session.openai_call_id).catch(() => {});
      await adminClient().from("sessions").update({ openai_call_id: null }).eq("id", session.id);
    }
    const instructions = await buildLiveInstructions(session, content);
    const gemini = await createGeminiToken({ model: content.voice.model, instructions, content });
    return Response.json({ provider, gemini });
  } catch (e) {
    return apiError(e);
  }
}

/**
 * 음성 통화 연결 (OpenAI Realtime "unified interface").
 * 브라우저의 SDP offer 를 받아 서버 API 키로 /v1/realtime/calls 에 전달하고 SDP answer 를 돌려준다.
 * 응답 Location 헤더의 call ID 로 상시 서버(worker)가 같은 통화에 사이드밴드로 붙어 전사·감정·종료를 처리한다.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser();
    const session = await getOwnSession(u, id);
    if (session.status !== "active") throw new HttpError(409, "이미 종료된 대화입니다.");
    if (session.mode !== "voice") throw new HttpError(400, "음성 대화가 아닙니다.");

    const offer = await req.text();
    if (!offer.startsWith("v=")) throw new HttpError(400, "잘못된 연결 요청입니다.");

    const content = await loadScenarioContent(session.scenario_id, session.scenario_version);

    // 쉬운 설명: 발화 모델이 GPT-Live 면 여기서 따로 연결하고 끝냅니다. (아래 OpenAI 실시간 방식은 그대로)
    //   (2026-12-24) 상시 서버가 GPT-Live 사이드밴드로 옆에 붙어 기록·감정 판단·피드백을 합니다.
    //   붙었는지는 응답 머리글 X-Inhub-Sideband 로 브라우저에 알려 주고, 못 붙었으면 브라우저가 voice-turn 창구로 처리합니다.
    const provider = speechProviderFor(content.voice.model);
    if (provider === "gemini") throw new HttpError(400, "Gemini Live 는 이 방식으로 연결하지 않습니다. 화면을 새로고침해 주세요.");
    if (provider === "gpt-live") {
      if (session.openai_call_id) {
        await hangupCall(session.openai_call_id).catch(() => {});
        await adminClient().from("sessions").update({ openai_call_id: null }).eq("id", session.id);
      }
      const liveInstructions = await buildLiveInstructions(session, content);
      const { sdp, liveSessionId } = await openGptLiveCall({ offer, model: content.voice.model, instructions: liveInstructions, content, userId: u.id });
      const sideband = await attachGptLiveSideband(session.id, liveSessionId);
      return new Response(sdp, { headers: { "Content-Type": "application/sdp", "X-Inhub-Sideband": sideband ? "1" : "0" } });
    }

    // 쉬운 설명: 통화를 시작(또는 재연결)할 때의 고객 감정을 지시문 끝에 붙입니다. 통화 중 감정이 바뀌면 worker 가 따로 알려 줍니다.
    let instructions =
      buildCustomerInstructions(content, "voice") +
      `\n\n${buildEmotionDirective(session.current_emotion ?? content.persona.initialEmotion, { voice: true, domain: content.domain })}`;

    // 재접속: 이전 통화를 정리하고 지금까지의 대화를 이어서 진행
    // 쉬운 설명: 다시 연결하는 경우: 이전 통화를 끊고, 지금까지의 대화를 AI 고객에게 알려 이어서 말하게 합니다.
    //   (worker 도 통화 중 지시문을 새로 쓸 때 같은 buildReconnectBlock 으로 이 부분을 다시 만듭니다)
    if (session.openai_call_id) {
      await hangupCall(session.openai_call_id).catch(() => {});
      instructions += buildReconnectBlock(await getMessages(session.id), content.domain);
    }

    // 쉬운 설명: 음성 통화 설정: 사용할 모델, AI 고객 지시문, 한국어 자막(전사), 목소리.
    const sessionConfig = {
      type: "realtime",
      // 쉬운 설명: 시나리오에서 고른 발화 모델. 고르지 않았거나 목록에 없는 값이면 서버 기본값(환경변수).
      model: speechModelFor(content.voice.model) ?? serverEnv.realtimeModel,
      instructions,
      audio: {
        input: {
          transcription: { model: serverEnv.transcribeModel, language: "ko" },
          // 쉬운 설명: 가까운 마이크(노트북·헤드셋)용 잡음 제거. 잡음이 말로 잡혀 '끼어들기'로 오판되던 문제를 줄입니다(12/24).
          noise_reduction: { type: "near_field" },
          // 쉬운 설명: 자동 '말 끝 감지'를 켭니다(실시간 대화). 수강생이 말을 멈추면 고객이 알아서 답하고,
          //   고객이 말하는 도중에 수강생이 말하면 고객이 말을 멈춥니다. 얼마나 기다렸다가 답할지는
          //   시나리오의 '수강생이 머뭇거릴 때' 설정(voice.waitForLearner)을 따릅니다.
          //   '판단 후 대답'(voice.replyTiming, 시험 기능)이면 자동 대답을 끄고 worker 가 판단 뒤 대답시킵니다.
          turn_detection: turnDetectionFor(content.voice.waitForLearner),
        },
        output: { voice: content.voice.voice },
      },
    };

    const fd = new FormData();
    fd.set("sdp", offer);
    fd.set("session", JSON.stringify(sessionConfig));

    // 쉬운 설명: OpenAI에 통화를 연결합니다. API 키는 서버에만 있고 브라우저로 나가지 않습니다.
    const r = await fetch("https://api.openai.com/v1/realtime/calls", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serverEnv.openaiKey}`,
        "OpenAI-Safety-Identifier": createHash("sha256").update(u.id).digest("hex"),
      },
      body: fd,
    });
    if (!r.ok) {
      console.error("realtime call failed", r.status, await r.text());
      throw new HttpError(502, "음성 연결에 실패했습니다. 잠시 후 다시 시도하거나 텍스트 모드를 이용해 주세요.");
    }
    const answer = await r.text();
    const callId = r.headers.get("Location")?.split("/").pop() ?? null;

    // 쉬운 설명: 통화 번호를 저장하고, 상시 서버에게 '이 통화를 옆에서 기록해 달라'고 요청합니다.
    if (callId) {
      await adminClient().from("sessions").update({ openai_call_id: callId }).eq("id", session.id);
      // 사이드밴드 연결 요청 (실패해도 통화는 진행되지만 기록이 남지 않으므로 로그를 남김)
      try {
        const w = await fetch(`${serverEnv.workerUrl}/sideband/attach`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-worker-secret": serverEnv.workerSecret },
          body: JSON.stringify({ sessionId: session.id, callId }),
        });
        if (!w.ok) console.error("worker attach failed", w.status, await w.text());
      } catch (e) {
        console.error("worker unreachable", e);
      }
    } else {
      console.error("realtime call id missing (Location header)");
    }

    return new Response(answer, { headers: { "Content-Type": "application/sdp" } });
  } catch (e) {
    return apiError(e);
  }
}
