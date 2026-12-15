/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 시험 도구의 공통 도구 모음입니다. 음성 파일 읽기·저장, 결과 형식, 결과 표(결과.md) 만들기.
 * 언제: run.ts 와 업체별 연결 파일(openai.ts 등)이 함께 씁니다.
 * 리뷰 포인트: 환율(BENCH_USD_KRW, 기본 1,450원)은 대략값입니다. 결과 표의 '원' 금액은 참고용이에요.
 * =====================
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 저장소 맨 위 폴더 */
export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** 시험 도구 폴더 (scripts/voice-bench) */
export const BENCH_DIR = resolve(REPO, "scripts/voice-bench");

/** 1달러 = 몇 원 (참고용 대략값, .env 의 BENCH_USD_KRW 로 바꿀 수 있음) */
export const USD_KRW = Number(process.env.BENCH_USD_KRW) || 1450;

/** 상담사 한 턴: 대사 글자 + 녹음(16비트, 1채널 PCM) */
export interface LearnerInput {
  text: string;
  /** 24kHz PCM (OpenAI 용) */
  pcm24k: Buffer;
  /** 16kHz PCM (Gemini 용). 같은 대사를 16kHz 로 변환한 것 */
  pcm16k: Buffer;
}

/** 한 턴의 측정 결과 */
export interface TurnResult {
  turn: number;
  learnerText: string;
  /** AI 고객이 실제로 한 말(글자) */
  customerText: string;
  /** [보내기] → AI 고객 첫 소리 도착까지 (ms) */
  firstAudioMs: number | null;
  /** [보내기] → AI 고객 말이 다 만들어질 때까지 (ms) */
  doneMs: number | null;
  /** AI 고객 답 음성 길이 (초) */
  replyAudioSec: number;
  /** AI 고객 답 음성 (24kHz PCM). 파일로 저장한 뒤 결과 JSON 에서는 뺌 */
  replyPcm?: Buffer;
  /** 업체가 알려 준 사용량 (토큰 등) */
  usage: Record<string, number>;
  /** 이 턴의 추정 비용 (USD). 단가를 모르면 null */
  costUsd: number | null;
  /** 조립형만: 단계별 시간 (ms, [보내기] 기준). sttMs 받아쓰기 끝, firstSentenceMs 첫 문장 완성, llmDoneMs 두뇌 답 끝, firstAudioMs 첫 소리 */
  stages?: Record<string, number | null>;
  /** 조립형만: 받아쓰기가 알아들은 상담사 말 */
  heardText?: string;
}

/** 통화 한 번의 결과 */
export interface RunResult {
  provider: string;
  /** basic(지시문 한 줄) / persona(실서비스 지시문) */
  variant: string;
  model: string;
  run: number;
  turns: TurnResult[];
  /** 통화 중 추가로 든 비용 (예: 상담사 말 받아쓰기). 턴에 나눠 넣기 어려운 것 */
  extraCostUsd: number;
  extraUsage: Record<string, number>;
  error?: string;
}

// ---------- 음성 파일 ----------

/** WAV 파일에서 PCM 소리 부분만 꺼낸다 (16비트 1채널만 지원) */
export function readWavPcm(path: string): { pcm: Buffer; rate: number } {
  const buf = readFileSync(path);
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error(`WAV 파일이 아닙니다: ${path}`);
  let pos = 12;
  let rate = 0;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === "fmt ") {
      const channels = buf.readUInt16LE(pos + 10);
      rate = buf.readUInt32LE(pos + 12);
      const bits = buf.readUInt16LE(pos + 22);
      if (channels !== 1 || bits !== 16) throw new Error(`1채널 16비트 WAV 만 지원합니다: ${path}`);
    } else if (id === "data") {
      return { pcm: buf.subarray(pos + 8, pos + 8 + size), rate };
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error(`WAV 에 소리 데이터가 없습니다: ${path}`);
}

/** PCM(16비트 1채널)을 WAV 파일로 저장 */
export function writeWav(path: string, pcm: Buffer, rate: number): void {
  writeFileSync(path, wavBuffer(pcm, rate));
}

/** PCM(16비트 1채널)을 WAV 파일 내용(메모리)으로 만들기 */
export function wavBuffer(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // 1채널
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** PCM 길이(초) */
export const pcmSeconds = (pcm: Buffer, rate: number) => pcm.length / 2 / rate;

// ---------- 결과 표 ----------

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const fmtMs = (v: number) => (Number.isFinite(v) ? `${(v / 1000).toFixed(2)}초` : "-");
const fmtUsd = (v: number) => (Number.isFinite(v) ? `$${v.toFixed(4)}` : "-");
const fmtKrw = (v: number) => (Number.isFinite(v) ? `${Math.round(v * USD_KRW).toLocaleString("ko-KR")}원` : "-");

export const runCostUsd = (r: RunResult): number | null =>
  r.turns.some((t) => t.costUsd == null) ? null : r.turns.reduce((s, t) => s + (t.costUsd ?? 0), 0) + r.extraCostUsd;

const VARIANT_LABEL: Record<string, string> = {
  basic: "1-A 기본(지시문 한 줄)",
  persona: "1-B 페르소나(실서비스 지시문)",
};

/** 결과.md 내용 만들기 */
export function buildReport(results: RunResult[], meta: { startedAt: string; scenarioTitle: string; lines: string[] }): string {
  const out: string[] = [];
  out.push(`# 음성 AI 고객 시험 결과`, "");
  out.push(`- 실행 시각: ${meta.startedAt}`);
  out.push(`- 시나리오: ${meta.scenarioTitle}`);
  out.push(`- 환율(참고용): 1달러 = ${USD_KRW.toLocaleString("ko-KR")}원`);
  out.push(`- '첫 소리' = 상담사가 [보내기]를 누른 순간 → AI 고객 첫 소리가 도착한 순간`, "");

  out.push(`## 요약`, "");
  out.push(`| 업체 · 모델 | 방식 | 통화 수 | 첫 소리 평균 | 첫 소리 최대 | 통화 1회 비용 평균 | 실패 |`);
  out.push(`|---|---|---|---|---|---|---|`);
  const groups = new Map<string, RunResult[]>();
  for (const r of results) {
    const k = `${r.provider}|${r.model}|${r.variant}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const rs of groups.values()) {
    const ok = rs.filter((r) => !r.error);
    const firsts = ok.flatMap((r) => r.turns.map((t) => t.firstAudioMs).filter((v): v is number => v != null));
    const costs = ok.map(runCostUsd).filter((v): v is number => v != null);
    const c = avg(costs);
    out.push(
      `| ${rs[0].provider} · ${rs[0].model} | ${VARIANT_LABEL[rs[0].variant] ?? rs[0].variant} | ${ok.length} | ${fmtMs(avg(firsts))} | ${fmtMs(firsts.length ? Math.max(...firsts) : NaN)} | ${fmtUsd(c)} (${fmtKrw(c)}) | ${rs.length - ok.length} |`,
    );
  }
  out.push("");

  out.push(`## 턴별 첫 소리 평균`, "");
  out.push(`| 업체 · 방식 | ${meta.lines.map((_, i) => `${i + 1}턴`).join(" | ")} |`);
  out.push(`|---|${meta.lines.map(() => "---").join("|")}|`);
  for (const rs of groups.values()) {
    const ok = rs.filter((r) => !r.error);
    const cells = meta.lines.map((_, i) =>
      fmtMs(avg(ok.map((r) => r.turns[i]?.firstAudioMs).filter((v): v is number => v != null))),
    );
    out.push(`| ${rs[0].provider} · ${VARIANT_LABEL[rs[0].variant] ?? rs[0].variant} | ${cells.join(" | ")} |`);
  }
  out.push("");

  // 조립형: 단계별 평균
  if (results.some((r) => r.turns.some((t) => t.stages))) {
    out.push(`## 조립형 단계별 평균 ([보내기] 기준 누적 시간)`, "");
    out.push(`| 방식 | ① 받아쓰기 끝 | ② 첫 문장 완성 | ③ 첫 소리 도착 | 두뇌 답 끝 |`);
    out.push(`|---|---|---|---|---|`);
    for (const rs of groups.values()) {
      const ts = rs.filter((r) => !r.error).flatMap((r) => r.turns).filter((t) => t.stages);
      if (!ts.length) continue;
      const a = (k: string) => fmtMs(avg(ts.map((t) => t.stages![k]).filter((v): v is number => v != null)));
      out.push(`| ${VARIANT_LABEL[rs[0].variant] ?? rs[0].variant} | ${a("sttMs")} | ${a("firstSentenceMs")} | ${a("firstAudioMs")} | ${a("llmDoneMs")} |`);
    }
    out.push("");
  }

  out.push(`## 통화별 자세히`, "");
  for (const r of results) {
    const c = runCostUsd(r);
    out.push(`### ${r.provider} · ${VARIANT_LABEL[r.variant] ?? r.variant} · ${r.run}회차 (비용 ${fmtUsd(c ?? NaN)} / ${fmtKrw(c ?? NaN)})`, "");
    if (r.error) out.push(`> ⚠️ 실패: ${r.error}`, "");
    out.push(`| 턴 | 상담사 | AI 고객 | 첫 소리 | 다 만들어짐 | 답 길이 |`);
    out.push(`|---|---|---|---|---|---|`);
    for (const t of r.turns) {
      out.push(
        `| ${t.turn} | ${t.learnerText} | ${t.customerText.replace(/\n/g, " ") || "(없음)"} | ${fmtMs(t.firstAudioMs ?? NaN)} | ${fmtMs(t.doneMs ?? NaN)} | ${t.replyAudioSec.toFixed(1)}초 |`,
      );
    }
    out.push("");
  }
  return out.join("\n");
}
