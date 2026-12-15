/**
 * ===== 쉬운 설명 =====
 * 무엇: '조립형' 시험 통화를 한 번 합니다. 세 업체 기능을 이어 붙입니다.
 *     ① 받아쓰기(OpenAI gpt-4o-mini-transcribe) → ② 두뇌(OpenAI gpt-5-mini, 실서비스 글자 대화와 같은 호출 방식)
 *     → ③ 목소리(ElevenLabs TTS). 두뇌가 첫 문장을 다 쓰는 즉시 목소리로 넘겨 기다리는 시간을 줄입니다.
 * 언제: run.ts 에서 --provider cascade 로 실행할 때 통화 한 번마다 부릅니다.
 * 리뷰 포인트: 시간은 [보내기] 순간부터 잽니다. 단계별로 '받아쓰기 끝', '첫 문장 완성', '첫 소리 도착'을 따로 기록합니다.
 *         ElevenLabs 단가는 유료 플랜 기준 추정값(1,000자당 $0.11, BENCH_ELEVEN_USD_PER_1K 로 바꿀 수 있음)입니다.
 *         무료 플랜으로 실행하면 실제 청구는 0원이에요.
 * =====================
 */
import OpenAI, { toFile } from "openai";
import { pcmSeconds, wavBuffer, type LearnerInput, type TurnResult } from "./common.ts";

/** 100만 토큰당 가격 (USD) */
const STT_PRICE = { audioIn: 3, textIn: 1.25, out: 5 }; // gpt-4o-mini-transcribe
/** 두뇌 모델별 가격 (2026-12-14 OpenAI 공식 발표 기준). 목록에 없는 모델은 gpt-5.4-mini 단가로 계산 */
const LLM_PRICES: Record<string, { in: number; cached: number; out: number }> = {
  "gpt-5.4-mini": { in: 0.75, cached: 0.075, out: 4.5 },
  "gpt-5-mini": { in: 0.25, cached: 0.025, out: 2 }, // 종료된 모델 (비교용)
};
/** ElevenLabs 1,000자당 가격 (USD, 추정). Creator 플랜($22/10만 크레딧) 기준.
 *  Flash 는 글자당 0.5 크레딧 → 약 $0.11, v3 는 글자당 1 크레딧 → 약 $0.22 */
const ELEVEN_USD_PER_1K: Record<string, number> = { eleven_flash_v2_5: 0.11, eleven_v3: 0.22 };

/** 기본 목소리 모델: 가장 빠른 flash. --tts eleven_v3 로 바꾸면 감정 태그([angry] 등)를 쓸 수 있음 */
export const ELEVEN_MODEL = "eleven_flash_v2_5";
const OUT_RATE = 24000;
const TURN_TIMEOUT_MS = 60_000;
/** 문장 끝(. ? ! … ~ 뒤에 띄어쓰기) 또는 줄바꿈 */
const SENTENCE_END = /^([\s\S]*?(?:[.?!…~]+["”'’)]*\s|\n))/;

export interface CascadeOptions {
  openaiKey: string;
  elevenKey: string;
  /** 두뇌를 Gemini 로 쓸 때만 필요 */
  geminiKey?: string;
  transcribeModel: string;
  llmModel: string;
  reasoning: string | null;
  /** ElevenLabs 목소리 ID */
  voice: string;
  /** ElevenLabs 목소리 모델 (eleven_flash_v2_5 / eleven_v3) */
  ttsModel: string;
  /** v3 감정 태그. 문장마다 앞에 붙임 (예: "[angry]"). 없으면 null */
  emotionTag: string | null;
  instructions: string;
  inputs: LearnerInput[];
}

export async function runCascadeCall(opts: CascadeOptions): Promise<{ turns: TurnResult[]; extraUsage: Record<string, number>; extraCostUsd: number }> {
  const client = new OpenAI({ apiKey: opts.openaiKey });
  const history: { role: "user" | "assistant"; content: string }[] = [];
  const turns: TurnResult[] = [];

  for (const [i, input] of opts.inputs.entries()) {
    const t0 = performance.now(); // [보내기] 순간
    const since = () => Math.round(performance.now() - t0);

    const work = (async (): Promise<TurnResult> => {
      // ① 받아쓰기
      const tr = (await client.audio.transcriptions.create({
        file: await toFile(wavBuffer(input.pcm24k, 24000), "learner.wav", { type: "audio/wav" }),
        model: opts.transcribeModel,
        language: "ko",
      })) as { text: string; usage?: any };
      const sttMs = since();
      const heard = tr.text.trim();
      history.push({ role: "user", content: heard });

      // ② 두뇌: 글자가 생기는 대로 받아 문장 단위로 자르기
      // ③ 목소리: 문장이 완성되면 차례로 ElevenLabs 에 보내기 (무료 플랜 동시 요청 제한 때문에 한 번에 하나씩)
      let firstSentenceMs: number | null = null;
      let firstAudioMs: number | null = null;
      const audio: Buffer[] = [];
      const sentences: string[] = [];
      let ttsChain: Promise<void> = Promise.resolve();
      const speak = (s: string) => {
        const text = opts.emotionTag ? `${opts.emotionTag} ${s}` : s;
        sentences.push(text);
        if (firstSentenceMs == null) firstSentenceMs = since();
        ttsChain = ttsChain.then(async () => {
          audio.push(
            await tts(opts.elevenKey, opts.voice, opts.ttsModel, text, () => {
              if (firstAudioMs == null) firstAudioMs = since();
            }),
          );
        });
      };

      let buf = "";
      let reply = "";
      const onDelta = (d: string) => {
        reply += d;
        buf += d;
        for (let m = buf.match(SENTENCE_END); m; m = buf.match(SENTENCE_END)) {
          buf = buf.slice(m[1].length);
          const s = m[1].trim();
          if (s) speak(s);
        }
      };
      // 두뇌: 모델 이름이 gemini- 로 시작하면 Gemini, 아니면 OpenAI
      const brainUsage = opts.llmModel.startsWith("gemini-")
        ? await geminiBrain(opts, history, onDelta)
        : await openaiBrain(client, opts, history, onDelta);
      const llmDoneMs = since();
      if (buf.trim()) speak(buf.trim());
      await ttsChain;
      const doneMs = since();
      reply = reply.trim();
      history.push({ role: "assistant", content: reply || "…" });

      const pcm = Buffer.concat(audio);
      const usage = {
        stt_audio_in: tr.usage?.input_token_details?.audio_tokens ?? 0,
        stt_text_in: tr.usage?.input_token_details?.text_tokens ?? 0,
        stt_out: tr.usage?.output_tokens ?? 0,
        ...brainUsage,
        tts_chars: sentences.join(" ").length,
      };
      // 두뇌 단가를 모르는 모델이면 비용은 비워 둠 (null)
      const LLM_PRICE = LLM_PRICES[opts.llmModel];
      const costUsd = !LLM_PRICE
        ? null
        : (usage.stt_audio_in * STT_PRICE.audioIn + usage.stt_text_in * STT_PRICE.textIn + usage.stt_out * STT_PRICE.out) / 1e6 +
          ((usage.llm_in - usage.llm_cached) * LLM_PRICE.in + usage.llm_cached * LLM_PRICE.cached + usage.llm_out * LLM_PRICE.out) / 1e6 +
          (usage.tts_chars / 1000) * (ELEVEN_USD_PER_1K[opts.ttsModel] ?? ELEVEN_USD_PER_1K.eleven_v3);

      return {
        turn: i + 1,
        learnerText: input.text,
        customerText: reply,
        firstAudioMs,
        doneMs,
        replyAudioSec: pcmSeconds(pcm, OUT_RATE),
        replyPcm: pcm,
        usage,
        costUsd,
        stages: { sttMs, firstSentenceMs, llmDoneMs, firstAudioMs },
        heardText: heard,
      };
    })();

    let to: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      to = setTimeout(() => reject(new Error(`${i + 1}턴 답이 ${TURN_TIMEOUT_MS / 1000}초 안에 끝나지 않았습니다.`)), TURN_TIMEOUT_MS);
    });
    try {
      turns.push(await Promise.race([work, timeout]));
    } finally {
      clearTimeout(to);
    }
  }
  return { turns, extraUsage: {}, extraCostUsd: 0 };
}

type History = { role: "user" | "assistant"; content: string }[];
/** 두뇌 사용량. llm_out 은 생각(reasoning) 토큰을 포함한 청구 기준 출력 토큰 */
type BrainUsage = { llm_in: number; llm_cached: number; llm_out: number; llm_reasoning: number };

/** OpenAI 두뇌 (실서비스 글자 대화와 같은 Responses API 스트리밍) */
async function openaiBrain(client: OpenAI, opts: CascadeOptions, history: History, onDelta: (d: string) => void): Promise<BrainUsage> {
  let u: any = null;
  const events = await client.responses.create({
    model: opts.llmModel,
    ...(opts.reasoning ? { reasoning: { effort: opts.reasoning as "minimal" | "low" | "medium" | "high" } } : {}),
    instructions: opts.instructions,
    input: history,
    stream: true,
  });
  for await (const ev of events) {
    if (ev.type === "response.output_text.delta") onDelta(ev.delta);
    else if (ev.type === "response.completed") u = ev.response.usage;
  }
  return {
    llm_in: u?.input_tokens ?? 0,
    llm_cached: u?.input_tokens_details?.cached_tokens ?? 0,
    llm_out: u?.output_tokens ?? 0,
    llm_reasoning: u?.output_tokens_details?.reasoning_tokens ?? 0,
  };
}

/** Gemini 두뇌 (streamGenerateContent, 글자가 생기는 대로 받기). --reasoning 은 Gemini 의 thinkingLevel 로 전달 */
async function geminiBrain(opts: CascadeOptions, history: History, onDelta: (d: string) => void): Promise<BrainUsage> {
  if (!opts.geminiKey) throw new Error(".env 에 GEMINI_API_KEY 가 없습니다.");
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${opts.llmModel}:streamGenerateContent?alt=sse`,
    {
      method: "POST",
      headers: { "x-goog-api-key": opts.geminiKey, "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: opts.instructions }] },
        contents: history.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
        ...(opts.reasoning ? { generationConfig: { thinkingConfig: { thinkingLevel: opts.reasoning } } } : {}),
      }),
    },
  );
  if (!res.ok || !res.body) throw new Error(`Gemini 오류 ${res.status}: ${(await res.text()).slice(0, 300)}`);
  let u: any = null;
  let pending = "";
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, nl).trim();
      pending = pending.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const j = JSON.parse(line.slice(5));
      for (const p of j.candidates?.[0]?.content?.parts ?? []) if (p.text && !p.thought) onDelta(p.text);
      if (j.usageMetadata) u = j.usageMetadata;
    }
  }
  const thoughts = u?.thoughtsTokenCount ?? 0;
  return {
    llm_in: u?.promptTokenCount ?? 0,
    llm_cached: u?.cachedContentTokenCount ?? 0,
    llm_out: (u?.candidatesTokenCount ?? 0) + thoughts,
    llm_reasoning: thoughts,
  };
}

/** ElevenLabs 로 한 문장을 목소리로 만들기 (스트리밍, 24kHz PCM). 첫 소리 조각이 오면 onFirst 호출 */
async function tts(key: string, voice: string, model: string, text: string, onFirst: () => void): Promise<Buffer> {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}/stream?output_format=pcm_24000`, {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({ text, model_id: model, language_code: "ko" }),
  });
  if (!res.ok || !res.body) throw new Error(`ElevenLabs 오류 ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const parts: Buffer[] = [];
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value?.length) {
      if (!parts.length) onFirst();
      parts.push(Buffer.from(value));
    }
  }
  return Buffer.concat(parts);
}
