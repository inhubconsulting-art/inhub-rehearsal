/**
 * ===== 쉬운 설명 =====
 * 무엇: 새 발화 모델 두 가지(OpenAI GPT-Live, Google Gemini Live)로 음성 통화를 여는 서버 쪽 기능.
 *     - GPT-Live: 브라우저의 연결 요청서(SDP)를 OpenAI /v1/live/sessions 에 전달하고 답장(SDP)을 돌려줍니다.
 *     - Gemini Live: AI 고객 지시문·목소리를 미리 넣어 잠근 '1회용 임시 열쇠(토큰)'를 만들어 브라우저에 줍니다.
 *       브라우저는 이 열쇠로 Google 에 직접 연결합니다. 진짜 API 키와 고객 속마음 지시문은 브라우저로 나가지 않습니다.
 * 언제: 시나리오의 발화 모델이 GPT-Live 또는 Gemini Live 일 때, 음성 대화 화면에 들어오거나 '다시 연결'할 때.
 * 리뷰 포인트: 기존 OpenAI 실시간 방식(api/sessions/[id]/voice/route.ts 아래쪽)은 이 파일을 쓰지 않습니다.
 *         두 모델은 상시 서버(worker)가 옆에서 기록하지 않으므로, 브라우저가 확정된 말을
 *         api/sessions/[id]/voice-turn 으로 보내 저장·감정 판단을 합니다.
 * =====================
 */
import { createHash } from "node:crypto";
import {
  buildCustomerInstructions,
  buildEmotionDirective,
  voicesForModel,
  type ScenarioContent,
  type WaitForLearner,
} from "@inhub/shared";
import { getMessages } from "@/lib/domain";
import type { SessionRow } from "@inhub/shared";
import { serverEnv } from "@/lib/env";
import { HttpError } from "@/lib/auth";

/** AI 고객 지시문 + 지금 감정 + (다시 연결이면) 지금까지의 대화 */
export async function buildLiveInstructions(session: SessionRow, content: ScenarioContent): Promise<string> {
  let instructions =
    buildCustomerInstructions(content, "voice") +
    `\n\n${buildEmotionDirective(session.current_emotion ?? content.persona.initialEmotion, { voice: true })}`;
  // 쉬운 설명: 이미 주고받은 말이 있으면 다시 연결된 것이므로, 지금까지의 대화를 알려 이어서 말하게 합니다.
  const prev = await getMessages(session.id);
  if (prev.length) {
    const transcript = prev.map((m) => `${m.role === "learner" ? "상담원" : "고객(당신)"}: ${m.content}`).join("\n");
    instructions += `\n\n# 통화가 잠시 끊겼다가 다시 연결되었습니다\n지금까지의 대화:\n${transcript}\n\n다시 연결된 것을 짧게 언급하고 대화를 이어가세요. 처음 용건을 다시 말하지 마세요.`;
  }
  return instructions;
}

/** 시나리오 목소리가 이 모델에서 못 쓰는 것이면 모델의 첫 번째 목소리 */
function voiceFor(content: ScenarioContent): string {
  const voices = voicesForModel(content.voice.model);
  return voices.includes(content.voice.voice) ? content.voice.voice : voices[0];
}

const EAGERNESS: Record<WaitForLearner, "low" | "medium" | "high"> = { patient: "low", normal: "medium", quick: "high" };

/** GPT-Live 통화 열기: 브라우저 SDP → OpenAI → SDP 답장 */
export async function openGptLiveCall(opts: {
  offer: string;
  model: string;
  instructions: string;
  content: ScenarioContent;
  userId: string;
}): Promise<string> {
  const r = await fetch("https://api.openai.com/v1/live/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${serverEnv.openaiKey}`,
      "Content-Type": "application/json",
      "OpenAI-Safety-Identifier": createHash("sha256").update(opts.userId).digest("hex"),
    },
    body: JSON.stringify({
      session: {
        model: opts.model,
        instructions: opts.instructions,
        audio: { output: { voice: voiceFor(opts.content) } },
        // 쉬운 설명: 수강생이 말을 멈췄을 때 얼마나 빨리 대답할지 (시나리오의 '기다려 주는 정도')
        speech_eagerness: EAGERNESS[opts.content.voice.waitForLearner ?? "patient"],
      },
      transport: { type: "webrtc", sdp: opts.offer },
    }),
  });
  const text = await r.text();
  if (!r.ok) {
    console.error("gpt-live session failed", r.status, text);
    throw new HttpError(502, "GPT-Live 음성 연결에 실패했습니다. 잠시 후 다시 시도하거나 시나리오의 발화 모델을 OpenAI 실시간으로 바꿔 주세요.");
  }
  const j = JSON.parse(text) as { transport?: { sdp?: string } };
  if (!j.transport?.sdp) throw new HttpError(502, "GPT-Live 연결 응답이 올바르지 않습니다.");
  return j.transport.sdp;
}

/** Gemini 의 '말 끝 판단' 민감도 (시나리오의 '기다려 주는 정도') */
const GEMINI_VAD: Record<WaitForLearner, { endOfSpeechSensitivity: string; silenceDurationMs: number }> = {
  patient: { endOfSpeechSensitivity: "END_SENSITIVITY_LOW", silenceDurationMs: 1200 },
  normal: { endOfSpeechSensitivity: "END_SENSITIVITY_LOW", silenceDurationMs: 800 },
  quick: { endOfSpeechSensitivity: "END_SENSITIVITY_HIGH", silenceDurationMs: 500 },
};

/** Gemini Live 1회용 임시 열쇠 만들기. 지시문·목소리·자막 설정을 열쇠 안에 넣어 잠급니다. */
export async function createGeminiToken(opts: { model: string; instructions: string; content: ScenarioContent }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new HttpError(500, "서버에 GEMINI_API_KEY 가 설정되지 않았습니다. Vercel 환경변수에 추가해 주세요.");
  const setup = {
    model: `models/${opts.model}`,
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceFor(opts.content) } }, languageCode: "ko-KR" },
    },
    systemInstruction: { parts: [{ text: opts.instructions }] },
    realtimeInputConfig: { automaticActivityDetection: GEMINI_VAD[opts.content.voice.waitForLearner ?? "patient"] },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
  };
  const now = Date.now();
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/auth_tokens", {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({
      uses: 1,
      // 쉬운 설명: 열쇠는 1분 안에 연결을 시작해야 하고, 통화는 최대 30분까지 유지됩니다.
      newSessionExpireTime: new Date(now + 60_000).toISOString(),
      expireTime: new Date(now + 30 * 60_000).toISOString(),
      bidiGenerateContentSetup: setup,
    }),
  });
  const text = await r.text();
  if (!r.ok) {
    console.error("gemini token failed", r.status, text);
    throw new HttpError(502, "Gemini Live 연결 준비에 실패했습니다. 잠시 후 다시 시도해 주세요.");
  }
  const token = (JSON.parse(text) as { name?: string }).name;
  if (!token) throw new HttpError(502, "Gemini Live 연결 응답이 올바르지 않습니다.");
  return {
    token,
    model: `models/${opts.model}`,
    url: `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(token)}`,
  };
}
