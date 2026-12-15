/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 시험 도구의 실행 시작점입니다. 시나리오(scenario.json)와 상담사 녹음으로 업체별 시험 통화를 하고,
 *     결과 표와 AI 고객 답 음성 파일을 voice-bench-results/날짜시각/ 폴더에 저장합니다.
 * 언제: 저장소 맨 위 폴더에서 `npm run voicebench` (옵션은 README.md 참고).
 * 리뷰 포인트: 방식 두 가지를 비교합니다.
 *   - basic  (1-A): 지시문 한 줄만. 모델 자체의 속도·비용·목소리를 보는 기준점
 *   - persona(1-B): 실서비스와 똑같은 AI 고객 지시문(buildCustomerInstructions + buildEmotionDirective)
 *   업체는 --provider 로 고릅니다(openai, gemini, cascade=조립형). 앱 코드·DB 는 건드리지 않습니다.
 * =====================
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildCustomerInstructions, buildEmotionDirective, ScenarioContentSchema } from "../../packages/shared/src/index.ts";
import { BENCH_DIR, buildReport, REPO, runCostUsd, writeWav, type RunResult } from "./common.ts";
import { loadInputs } from "./make-input.ts";
import { ELEVEN_MODEL, runCascadeCall } from "./cascade.ts";
import { runGeminiCall } from "./gemini.ts";
import { runOpenAICall } from "./openai.ts";

/** 조립형 기본 목소리: ElevenLabs 기본 제공 여성 목소리 Sarah (무료 플랜에서 API 로 쓸 수 있음) */
const ELEVEN_DEFAULT_VOICE = "EXAVITQu4vr4xnSDxMaL";

/** 1-A 기본 버전 지시문 (한 줄) */
const BASIC_INSTRUCTIONS = "당신은 전화로 상담원과 통화하는 고객입니다. 한국어로 짧게 대답하세요.";

function parseArgs(argv: string[]) {
  const a: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const k = argv[i].slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
      a[k] = v;
    }
  }
  return a;
}

/** 폴더 이름용 지금 시각 (한국 시간) */
function stamp(): { dir: string; label: string } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return { dir: `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}`, label: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} (한국 시간)` };
}

async function main() {
  const envPath = join(REPO, ".env");
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  const args = parseArgs(process.argv.slice(2));
  const provider = args.provider ?? "openai";
  const variants = (args.variant ?? "basic,persona").split(",");
  const repeat = Math.max(1, Number(args.repeat ?? 1) || 1);

  if (provider !== "openai" && provider !== "gemini" && provider !== "cascade")
    throw new Error(`아직 지원하지 않는 업체입니다: ${provider} (openai, gemini, cascade)`);
  const keyNames = provider === "gemini" ? ["GEMINI_API_KEY"] : provider === "cascade" ? ["OPENAI_API_KEY", "ELEVENLABS_API_KEY"] : ["OPENAI_API_KEY"];
  for (const k of keyNames) if (!process.env[k]) throw new Error(`.env 에 ${k} 가 없습니다.`);
  const apiKey = process.env[keyNames[0]]!;
  // 조립형의 --model 은 두뇌 모델. 기본 gpt-5.4-mini (실서비스 기본값 gpt-5-mini 는 2026-12 확인 결과 종료됨)
  const model =
    args.model ??
    (provider === "openai"
      ? (process.env.OPENAI_REALTIME_MODEL ?? "gpt-realtime-2.1-mini")
      : provider === "cascade"
        ? (process.env.OPENAI_CHAT_MODEL ?? "gpt-5.4-mini")
        : "gemini-4-live");
  const transcribeModel = process.env.OPENAI_TRANSCRIBE_MODEL ?? "gpt-4o-mini-transcribe";
  // 조립형 두뇌의 사고량: --reasoning minimal|low|medium|high (없으면 실서비스처럼 .env 의 OPENAI_REASONING_EFFORT, 그것도 없으면 생략)
  const reasoning = args.reasoning && args.reasoning !== "true" ? args.reasoning : (process.env.OPENAI_REASONING_EFFORT ?? null);
  // 조립형 목소리 모델: --tts eleven_v3 (기본 eleven_flash_v2_5)
  const ttsModel = args.tts && args.tts !== "true" ? args.tts : ELEVEN_MODEL;

  const scenario = ScenarioContentSchema.parse(JSON.parse(readFileSync(join(BENCH_DIR, "scenario.json"), "utf8")));
  // 이번 실행에서만 바꾸기 (scenario.json 원본은 그대로): --emotion 0~4 (시작 감정), --tone "목소리 톤 문장"
  const emotionOverride = args.emotion != null ? Math.min(4, Math.max(0, Math.round(Number(args.emotion)))) : null;
  if (args.emotion != null && !Number.isFinite(Number(args.emotion))) throw new Error("--emotion 은 0~4 숫자입니다.");
  if (emotionOverride != null) scenario.persona.initialEmotion = emotionOverride;
  if (args.tone && args.tone !== "true") scenario.voice.toneInstruction = args.tone;
  // 목소리: OpenAI 는 시나리오에 적힌 목소리(marin), Gemini 는 여성 목소리 Kore (--voice 로 바꿀 수 있음)
  //       조립형은 ElevenLabs 목소리 ID (기본 Sarah)
  const voice = args.voice ?? (provider === "openai" ? scenario.voice.voice : provider === "cascade" ? ELEVEN_DEFAULT_VOICE : "Kore");
  const personaInstructions =
    buildCustomerInstructions(scenario, "voice") + `\n\n${buildEmotionDirective(scenario.persona.initialEmotion)}`;
  const inputs = loadInputs();

  // 결과 폴더 이름: 날짜-업체(모델). 예) 20261214-openai, 20261214-gemini4live
  //   같은 날 같은 모델로 또 돌리면 덮어쓰지 않도록 -2, -3 을 붙입니다.
  const { dir, label } = stamp();
  const modelTag =
    provider === "openai"
      ? model === "gpt-realtime-2.1-mini"
        ? "openai"
        : `openai-${model.replace(/-/g, "")}`
      : provider === "cascade" ? `조립형-${model.replace(/-/g, "")}-elevenlabs` : model.replace(/-preview$/, "").replace(/-/g, "");
  // v3 감정 태그: --tag 로 직접 주거나, 없으면 시작 감정으로 자동 (3 → [frustrated], 4 → [angry], 그 밖 → 없음)
  const emotionTag =
    ttsModel === "eleven_v3"
      ? args.tag && args.tag !== "true"
        ? args.tag
        : ({ 3: "[frustrated]", 4: "[angry]" } as Record<number, string>)[scenario.persona.initialEmotion] ?? null
      : null;
  const ttsTag = ttsModel === ELEVEN_MODEL ? "" : `-${ttsModel.replace(/^eleven_/, "")}`;
  const base = `${dir.slice(0, 8)}-${modelTag}${provider === "cascade" ? ttsTag : ""}${reasoning && provider === "cascade" ? `-사고량${reasoning}` : ""}${emotionOverride != null ? `-감정${emotionOverride}` : ""}`;
  // 결과에 적을 모델 이름 (조립형은 세 단계 모델을 함께)
  const modelLabel =
    provider === "cascade"
      ? `${transcribeModel} → ${model}(사고량 ${reasoning ?? "기본"}) → ${ttsModel}${emotionTag ? ` 태그 ${emotionTag}` : ""}`
      : model;
  let outDir = join(REPO, "voice-bench-results", base);
  for (let n = 2; existsSync(outDir); n++) outDir = join(REPO, "voice-bench-results", `${base}-${n}`);
  mkdirSync(outDir, { recursive: true });

  console.log(`\n음성 시험 시작: ${provider} · ${modelLabel} · 목소리 ${voice} · 방식 ${variants.join(", ")} · 각 ${repeat}회`);
  const results: RunResult[] = [];
  const fileTag = provider === "cascade" ? "조립형" : `${provider}-${model}`;
  for (const variant of variants) {
    if (variant !== "basic" && variant !== "persona") throw new Error(`방식은 basic 또는 persona 입니다: ${variant}`);
    for (let run = 1; run <= repeat; run++) {
      process.stdout.write(`  ${variant} ${run}회차 ... `);
      const r: RunResult = { provider, variant, model: modelLabel, run, turns: [], extraCostUsd: 0, extraUsage: {} };
      try {
        const instructions = variant === "basic" ? BASIC_INSTRUCTIONS : personaInstructions;
        const out =
          provider === "openai"
            ? await runOpenAICall({ apiKey, model, transcribeModel, voice, instructions, inputs })
            : provider === "cascade"
              ? await runCascadeCall({
                  openaiKey: apiKey,
                  elevenKey: process.env.ELEVENLABS_API_KEY!,
                  geminiKey: process.env.GEMINI_API_KEY,
                  transcribeModel,
                  llmModel: model,
                  reasoning,
                  voice,
                  ttsModel,
                  emotionTag,
                  instructions,
                  inputs,
                })
              : await runGeminiCall({ apiKey, model, voice, instructions, inputs });
        Object.assign(r, out);
        for (const t of r.turns) {
          if (t.replyPcm?.length) writeWav(join(outDir, `${fileTag}-${variant}-${run}회-${t.turn}턴.wav`), t.replyPcm, 24000);
          delete t.replyPcm;
        }
        const firsts = r.turns.map((t) => (t.firstAudioMs == null ? "-" : `${(t.firstAudioMs / 1000).toFixed(2)}초`));
        const c = runCostUsd(r);
        console.log(`첫 소리 ${firsts.join(" / ")} · 비용 ${c == null ? "-" : `$${c.toFixed(4)}`}`);
      } catch (e) {
        r.error = e instanceof Error ? e.message : String(e);
        console.log(`실패: ${r.error}`);
      }
      results.push(r);
    }
  }

  const scenarioTitle = `${scenario.title} (시작 감정 ${scenario.persona.initialEmotion}, 목소리 톤: ${scenario.voice.toneInstruction || "없음"})`;
  const report = buildReport(results, { startedAt: label, scenarioTitle, lines: inputs.map((x) => x.text) });
  writeFileSync(join(outDir, "결과.md"), report);
  writeFileSync(join(outDir, "결과.json"), JSON.stringify({ startedAt: label, model: modelLabel, results }, null, 2));
  // 조립형: AI 고객 대사를 웹사이트(ElevenLabs 등)에 붙여 넣어 한국어 목소리로 들어 볼 수 있게 따로 저장
  if (provider === "cascade") {
    const paste = results
      .filter((r) => !r.error)
      .flatMap((r) => [`[${r.variant} ${r.run}회차]`, ...r.turns.map((t) => `${t.turn}턴: ${t.customerText}`), ""]);
    writeFileSync(join(outDir, "붙여넣기용-대사.txt"), paste.join("\n"));
  }
  console.log(`\n결과 저장: ${outDir}`);
}

main().catch((e) => {
  console.error(`\n오류: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
