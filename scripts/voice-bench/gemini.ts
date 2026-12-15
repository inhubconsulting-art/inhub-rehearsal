/**
 * ===== 쉬운 설명 =====
 * 무엇: Google Gemini Live 에 연결해 시험 통화를 한 번 합니다. OpenAI 시험과 같은 조건으로 맞췄습니다:
 *     자동 말 끝 감지를 끄고, 상담사 녹음을 보낸 뒤 '말 끝' 신호(activityEnd = [보내기])를 보낸 순간부터
 *     AI 고객 첫 소리까지 시간을 잽니다.
 * 언제: run.ts 에서 --provider gemini 로 실행할 때 통화 한 번마다 부릅니다.
 * 리뷰 포인트: 단가는 Google 공식 가격표(2026-12-14 확인, 유료 등급)입니다. 무료 등급으로 실행하면 실제 청구는 0원일 수 있어요.
 *         목소리는 OpenAI 의 marin 이 없어서 Gemini 여성 목소리(기본 Kore)를 씁니다.
 * =====================
 */
import WebSocket from "ws";
import { pcmSeconds, type LearnerInput, type TurnResult } from "./common.ts";

/** 100만 토큰당 가격 (USD). 4-live, 3.8-live, 3.1-flash-live-preview 는 같은 가격 */
const LIVE_PRICE = { textIn: 0.75, audioIn: 3, textOut: 4.5, audioOut: 12 };
const PRICES: Record<string, typeof LIVE_PRICE> = {
  "gemini-4-live": LIVE_PRICE,
  "gemini-3.8-live": LIVE_PRICE,
  "gemini-3.1-flash-live-preview": LIVE_PRICE,
};

const IN_RATE = 16000;
const OUT_RATE = 24000;
/** 녹음을 보낼 때 나누는 크기: 0.1초 */
const CHUNK_BYTES = (IN_RATE * 2) / 10;
const TURN_TIMEOUT_MS = 30_000;

export interface GeminiOptions {
  apiKey: string;
  model: string;
  voice: string;
  instructions: string;
  inputs: LearnerInput[];
}

interface TurnState {
  t0: number;
  firstAudioAt: number | null;
  audio: Buffer[];
  transcript: string;
  usage: Record<string, any> | null;
  resolve: () => void;
  reject: (e: Error) => void;
}

export async function runGeminiCall(opts: GeminiOptions): Promise<{ turns: TurnResult[]; extraUsage: Record<string, number>; extraCostUsd: number }> {
  const ws = new WebSocket(
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    { headers: { "x-goog-api-key": opts.apiKey } },
  );
  const send = (msg: Record<string, unknown>) => ws.send(JSON.stringify(msg));

  let current: TurnState | null = null;
  let setupDone: (() => void) | null = null;

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString()) as Record<string, any>;
    if (msg.setupComplete) {
      setupDone?.();
      setupDone = null;
    }
    if (msg.usageMetadata && current) current.usage = msg.usageMetadata;
    const sc = msg.serverContent;
    if (sc && current) {
      for (const part of sc.modelTurn?.parts ?? []) {
        const d = part.inlineData;
        if (d?.data && String(d.mimeType ?? "").startsWith("audio/")) {
          if (current.firstAudioAt == null) current.firstAudioAt = performance.now();
          current.audio.push(Buffer.from(d.data, "base64"));
        }
      }
      if (sc.outputTranscription?.text) current.transcript += sc.outputTranscription.text;
      if (sc.turnComplete) current.resolve();
    }
  });

  try {
    // 1) 연결하고 설정 보내기 (자동 말 끝 감지 끔 = 실서비스의 '녹음 후 보내기'와 같은 조건)
    await new Promise<void>((resolve, reject) => {
      ws.once("error", reject);
      ws.once("close", (code, reason) => reject(new Error(`연결이 닫힘 (${code}) ${reason.toString()}`)));
      ws.once("open", () => {
        setupDone = resolve;
        send({
          setup: {
            model: `models/${opts.model}`,
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: opts.voice } } },
            },
            systemInstruction: { parts: [{ text: opts.instructions }] },
            realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
        });
      });
      setTimeout(() => reject(new Error("연결 설정이 15초 안에 끝나지 않았습니다.")), 15_000);
    });
    ws.removeAllListeners("close");
    ws.on("close", (code, reason) => current?.reject(new Error(`통화 중 연결이 닫힘 (${code}) ${reason.toString()}`)));

    // 2) 턴마다: 말 시작 → 녹음 보내기 → 말 끝([보내기]) → AI 고객 답 기다리기
    const turns: TurnResult[] = [];
    for (const [i, input] of opts.inputs.entries()) {
      send({ realtimeInput: { activityStart: {} } });
      for (let p = 0; p < input.pcm16k.length; p += CHUNK_BYTES) {
        send({
          realtimeInput: {
            audio: { data: input.pcm16k.subarray(p, p + CHUNK_BYTES).toString("base64"), mimeType: `audio/pcm;rate=${IN_RATE}` },
          },
        });
      }
      await new Promise<void>((resolve, reject) => {
        current = { t0: performance.now(), firstAudioAt: null, audio: [], transcript: "", usage: null, resolve, reject };
        send({ realtimeInput: { activityEnd: {} } });
        setTimeout(() => reject(new Error(`${i + 1}턴 답이 ${TURN_TIMEOUT_MS / 1000}초 안에 끝나지 않았습니다.`)), TURN_TIMEOUT_MS);
      });
      const st = current!;
      const doneAt = performance.now();
      // 사용량이 turnComplete 뒤에 따로 올 수 있어 잠깐 기다림
      for (let w = 0; !st.usage && w < 20; w++) await new Promise((r) => setTimeout(r, 50));
      const pcm = Buffer.concat(st.audio);
      const u = toUsage(st.usage);
      turns.push({
        turn: i + 1,
        learnerText: input.text,
        customerText: st.transcript.trim(),
        firstAudioMs: st.firstAudioAt == null ? null : Math.round(st.firstAudioAt - st.t0),
        doneMs: Math.round(doneAt - st.t0),
        replyAudioSec: pcmSeconds(pcm, OUT_RATE),
        replyPcm: pcm,
        usage: u,
        costUsd: turnCost(opts.model, u),
      });
      current = null;
    }
    return { turns, extraUsage: {}, extraCostUsd: 0 };
  } finally {
    ws.removeAllListeners("close");
    ws.close();
  }
}

/** Gemini 사용량(usageMetadata)을 글자·소리 토큰으로 나눔. 원래 숫자도 raw_ 로 남김 */
function toUsage(u: Record<string, any> | null): Record<string, number> {
  if (!u) return {};
  const by = (list: any[] | undefined, modality: string) =>
    (list ?? []).filter((d) => d.modality === modality).reduce((s, d) => s + (d.tokenCount ?? 0), 0);
  return {
    text_in: by(u.promptTokensDetails, "TEXT"),
    audio_in: by(u.promptTokensDetails, "AUDIO"),
    text_out: by(u.responseTokensDetails, "TEXT"),
    audio_out: by(u.responseTokensDetails, "AUDIO"),
    raw_prompt: u.promptTokenCount ?? 0,
    raw_response: u.responseTokenCount ?? 0,
    raw_cached: u.cachedContentTokenCount ?? 0,
    raw_total: u.totalTokenCount ?? 0,
  };
}

function turnCost(model: string, u: Record<string, number>): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return (
    ((u.text_in ?? 0) * p.textIn + (u.audio_in ?? 0) * p.audioIn + (u.text_out ?? 0) * p.textOut + (u.audio_out ?? 0) * p.audioOut) /
    1_000_000
  );
}
