/**
 * ===== 쉬운 설명 =====
 * 무엇: lines.json 의 상담사 대사를 맥 기본 한국어 음성(Yuna)으로 읽혀 녹음 파일을 만듭니다.
 *     모든 업체가 이 '똑같은' 녹음 파일을 받으므로 공정하게 비교할 수 있습니다.
 * 언제: run.ts 를 처음 실행할 때 녹음 파일이 없으면 자동으로 한 번 만듭니다. 대사를 고쳤으면 input/ 폴더를 지우고 다시 실행하세요.
 * 리뷰 포인트: 맥에서만 동작합니다(say, afconvert 는 맥 기본 명령). 만든 파일은 scripts/voice-bench/input/ 에 저장되고 GitHub 에는 올라가지 않습니다.
 * =====================
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BENCH_DIR, readWavPcm, type LearnerInput } from "./common.ts";

const INPUT_DIR = join(BENCH_DIR, "input");

export function readLines(): string[] {
  const j = JSON.parse(readFileSync(join(BENCH_DIR, "lines.json"), "utf8")) as { lines: string[] };
  if (!Array.isArray(j.lines) || !j.lines.length) throw new Error("lines.json 에 상담사 대사(lines)가 없습니다.");
  return j.lines;
}

/** 녹음 파일이 없으면 만들고, 상담사 입력(글자 + 소리)을 돌려준다 */
export function loadInputs(): LearnerInput[] {
  const lines = readLines();
  mkdirSync(INPUT_DIR, { recursive: true });
  return lines.map((text, i) => {
    const wav24 = join(INPUT_DIR, `line${i + 1}-24k.wav`);
    const wav16 = join(INPUT_DIR, `line${i + 1}-16k.wav`);
    if (!existsSync(wav24) || !existsSync(wav16)) {
      const aiff = join(INPUT_DIR, `line${i + 1}.aiff`);
      console.log(`  녹음 파일 만드는 중: ${i + 1}번 대사`);
      execFileSync("say", ["-v", "Yuna", "-o", aiff, text]);
      // 같은 녹음을 16비트 1채널 WAV 두 가지(24kHz: OpenAI, 16kHz: Gemini)로 변환
      execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@24000", "-c", "1", aiff, wav24]);
      execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav16]);
      rmSync(aiff);
    }
    const a = readWavPcm(wav24);
    const b = readWavPcm(wav16);
    if (a.rate !== 24000 || b.rate !== 16000) throw new Error(`녹음 파일 형식이 다릅니다. input/ 폴더를 지우고 다시 실행하세요.`);
    return { text, pcm24k: a.pcm, pcm16k: b.pcm };
  });
}
