/**
 * ===== 쉬운 설명 =====
 * 무엇: OpenAI Realtime 에 연결해 시험 통화를 한 번 합니다. 실서비스와 같은 모델·목소리·설정(자동 말 끝 감지 끔,
 *     '녹음 후 보내기')을 씁니다. 턴마다 상담사 녹음을 보내고 [보내기](commit) 순간부터 AI 고객 첫 소리까지 시간을 잽니다.
 * 언제: run.ts 가 통화 한 번마다 부릅니다.
 * 리뷰 포인트: 실서비스는 브라우저가 WebRTC 로 연결하고, 여기서는 노트북이 WebSocket 으로 연결합니다(모델·지시문·설정은 같음).
 *         비용 단가는 OpenAI 공개 가격(2026-12 확인, gpt-realtime-2.1-mini)이며 아래 PRICES 에 있습니다.
 * =====================
 */
import WebSocket from "ws";
import { pcmSeconds, type LearnerInput, type TurnResult } from "./common.ts";

/** 100만 토큰당 가격 (USD). 모델별. 없는 모델은 비용을 '-'로 표시 */
const PRICES: Record<string, { audioIn: number; audioCached: number; textIn: number; textCached: number; audioOut: number; textOut: number }> = {
  "gpt-realtime-2.1-mini": { audioIn: 10, audioCached: 0.3, textIn: 0.6, textCached: 0.06, audioOut: 20, textOut: 2.4 },
};
/** 상담사 말 받아쓰기(gpt-4o-mini-transcribe) 단가: 실서비스 cost.ts 와 같은 값 */
const TRANSCRIBE_PRICE = { audioIn: 3, textIn: 1.25, out: 5 };

const RATE = 24000;
/** 녹음을 보낼 때 나누는 크기: 0.1초 */
const CHUNK_BYTES = (RATE * 2) / 10;
/** 한 턴을 이 시간 안에 못 끝내면 실패로 봄 */
const TURN_TIMEOUT_MS = 30_000;

export interface OpenAIOptions {
  apiKey: string;
  model: string;
  transcribeModel: string;
  voice: string;
  instructions: string;
  inputs: LearnerInput[];
}

interface TurnState {
  t0: number;
  firstAudioAt: number | null;
  audio: Buffer[];
  transcript: string;
  resolve: (u: Record<string, unknown> | null) => void;
  reject: (e: Error) => void;
}

export async function runOpenAICall(opts: OpenAIOptions): Promise<{ turns: TurnResult[]; extraUsage: Record<string, number>; extraCostUsd: number }> {
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(opts.model)}`, {
    headers: { Authorization: `Bearer ${opts.apiKey}` },
  });
  const send = (ev: Record<string, unknown>) => ws.send(JSON.stringify(ev));

  let current: TurnState | null = null;
  let sessionReady: (() => void) | null = null;
  let fatal: ((e: Error) => void) | null = null;
  const transcribeUsage = { tr_audio_input_tokens: 0, tr_text_input_tokens: 0, tr_output_tokens: 0 };
  let transcriptsPending = 0;

  ws.on("message", (raw) => {
    const ev = JSON.parse(raw.toString()) as Record<string, any>;
    switch (ev.type) {
      case "session.updated":
        sessionReady?.();
        sessionReady = null;
        break;
      case "response.output_audio.delta":
      case "response.audio.delta":
        if (current) {
          if (current.firstAudioAt == null) current.firstAudioAt = performance.now();
          current.audio.push(Buffer.from(String(ev.delta), "base64"));
        }
        break;
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done":
        if (current) current.transcript = String(ev.transcript ?? "").trim();
        break;
      case "response.done": {
        const status = ev.response?.status;
        if (current && status && status !== "completed") {
          current.reject(new Error(`응답 실패(${status}): ${JSON.stringify(ev.response?.status_details ?? {})}`));
        } else current?.resolve(ev.response?.usage ?? null);
        break;
      }
      // 상담사 말 받아쓰기 사용량 (실서비스도 받아쓰기를 켜 두므로 비용에 포함)
      case "conversation.item.input_audio_transcription.completed": {
        transcriptsPending = Math.max(0, transcriptsPending - 1);
        const u = ev.usage;
        if (u && u.type !== "duration") {
          transcribeUsage.tr_audio_input_tokens += u.input_token_details?.audio_tokens ?? u.input_tokens ?? 0;
          transcribeUsage.tr_text_input_tokens += u.input_token_details?.text_tokens ?? 0;
          transcribeUsage.tr_output_tokens += u.output_tokens ?? 0;
        }
        break;
      }
      case "conversation.item.input_audio_transcription.failed":
        transcriptsPending = Math.max(0, transcriptsPending - 1);
        break;
      case "error": {
        const err = new Error(`OpenAI 오류: ${ev.error?.message ?? JSON.stringify(ev.error ?? ev)}`);
        if (current) current.reject(err);
        else fatal?.(err);
        break;
      }
    }
  });

  try {
    // 1) 연결하고 실서비스와 같은 통화 설정을 보냄
    await new Promise<void>((resolve, reject) => {
      fatal = reject;
      ws.once("error", reject);
      ws.once("close", (code, reason) => reject(new Error(`연결이 닫힘 (${code}) ${reason.toString()}`)));
      ws.once("open", () => {
        sessionReady = resolve;
        send({
          type: "session.update",
          session: {
            type: "realtime",
            instructions: opts.instructions,
            output_modalities: ["audio"],
            audio: {
              input: {
                format: { type: "audio/pcm", rate: RATE },
                transcription: { model: opts.transcribeModel, language: "ko" },
                turn_detection: null, // 실서비스와 같음: 자동 말 끝 감지 끔
              },
              output: { format: { type: "audio/pcm", rate: RATE }, voice: opts.voice },
            },
          },
        });
      });
      setTimeout(() => reject(new Error("연결 설정이 15초 안에 끝나지 않았습니다.")), 15_000);
    });
    ws.removeAllListeners("close");
    ws.on("close", (code, reason) => current?.reject(new Error(`통화 중 연결이 닫힘 (${code}) ${reason.toString()}`)));

    // 2) 턴마다: 녹음 보내기 → [보내기] → AI 고객 답 기다리기
    const turns: TurnResult[] = [];
    for (const [i, input] of opts.inputs.entries()) {
      for (let p = 0; p < input.pcm24k.length; p += CHUNK_BYTES) {
        send({ type: "input_audio_buffer.append", audio: input.pcm24k.subarray(p, p + CHUNK_BYTES).toString("base64") });
      }
      const usage = await new Promise<Record<string, any> | null>((resolve, reject) => {
        current = { t0: performance.now(), firstAudioAt: null, audio: [], transcript: "", resolve, reject };
        transcriptsPending += 1;
        // 실서비스의 [보내기]와 같은 두 신호
        send({ type: "input_audio_buffer.commit" });
        send({ type: "response.create" });
        setTimeout(() => reject(new Error(`${i + 1}턴 답이 ${TURN_TIMEOUT_MS / 1000}초 안에 끝나지 않았습니다.`)), TURN_TIMEOUT_MS);
      });
      const st = current!;
      const doneAt = performance.now();
      const pcm = Buffer.concat(st.audio);
      const u = toUsage(usage);
      turns.push({
        turn: i + 1,
        learnerText: input.text,
        customerText: st.transcript,
        firstAudioMs: st.firstAudioAt == null ? null : Math.round(st.firstAudioAt - st.t0),
        doneMs: Math.round(doneAt - st.t0),
        replyAudioSec: pcmSeconds(pcm, RATE),
        replyPcm: pcm,
        usage: u,
        costUsd: turnCost(opts.model, u),
      });
      current = null;
    }

    // 3) 받아쓰기 결과가 늦게 오면 최대 5초 기다림 (비용 계산용)
    for (let w = 0; transcriptsPending > 0 && w < 50; w++) await new Promise((r) => setTimeout(r, 100));
    const extraCostUsd =
      (transcribeUsage.tr_audio_input_tokens * TRANSCRIBE_PRICE.audioIn +
        transcribeUsage.tr_text_input_tokens * TRANSCRIBE_PRICE.textIn +
        transcribeUsage.tr_output_tokens * TRANSCRIBE_PRICE.out) /
      1_000_000;
    return { turns, extraUsage: transcribeUsage, extraCostUsd };
  } finally {
    ws.removeAllListeners("close");
    ws.close();
  }
}

/** OpenAI 사용량을 '캐시 안 된/된' 소리·글자 토큰으로 나눔 */
function toUsage(u: Record<string, any> | null): Record<string, number> {
  if (!u) return {};
  const inD = u.input_token_details ?? {};
  const cached = inD.cached_tokens_details ?? {};
  const audioCached = cached.audio_tokens ?? 0;
  const textCached = cached.text_tokens ?? 0;
  return {
    audio_in: (inD.audio_tokens ?? 0) - audioCached,
    audio_in_cached: audioCached,
    text_in: (inD.text_tokens ?? 0) - textCached,
    text_in_cached: textCached,
    audio_out: u.output_token_details?.audio_tokens ?? 0,
    text_out: u.output_token_details?.text_tokens ?? 0,
  };
}

function turnCost(model: string, u: Record<string, number>): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return (
    ((u.audio_in ?? 0) * p.audioIn +
      (u.audio_in_cached ?? 0) * p.audioCached +
      (u.text_in ?? 0) * p.textIn +
      (u.text_in_cached ?? 0) * p.textCached +
      (u.audio_out ?? 0) * p.audioOut +
      (u.text_out ?? 0) * p.textOut) /
    1_000_000
  );
}
