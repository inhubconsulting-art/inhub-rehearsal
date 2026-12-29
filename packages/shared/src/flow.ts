/**
 * ===== 쉬운 설명 =====
 * 무엇: 대화 종료 규칙. 고객이 말할 때마다 판단 AI의 결과를 보고 '대화를 끝낼지, 마무리 신호를 줄지, 연결 대기로 둘지' 정합니다.
 *      텍스트·음성이 같은 규칙을 씁니다.
 * 언제: AI 고객이 한 번 말하고 상태 판단이 끝난 직후.
 * 리뷰 포인트: 아래 순서가 운영 기준과 맞는지 확인하세요.
 *  1) 고객이 연결·이관을 받아들임 → 끝내지 않고 '연결 대기'로 표시 (수강생이 연결·이관 버튼으로 인계 메모를 남기고 마침)
 *  2) 용건에 답을 들었고 고객이 마무리 말("다 해결된 것 같아요. 감사합니다")을 함 → '문제 해결'로 종료
 *     (2026-12-24 사용자 결정) 용건이 해결되기 전에는 고객이 먼저 끊지 않습니다. 예외는 아래 2-1) '매우 화남'의 경고 → 끊는 말뿐.
 *  2-1) 고객 감정이 '매우 화남'(4)이고 수강생이 4번 이상 말함 → 바로 끊지 않고 '경고 한 번 → 끊기' (2026-12-23 사용자 결정)
 *       ① 경고: 고객이 "한 번만 더 그런 식으로 대충 대답하시면 끊을 거예요"처럼 경고 (이 답변에서는 끝내지 않음)
 *       ② 다음 상담원 말이 진심 어린 사과 + 구체적인 해결책이 아니면(여전히 '매우 화남') → 고객이 "정말 무책임하시네요.
 *          끊겠습니다"처럼 끊는 말을 하고 '고객이 대화를 끝냄'으로 종료. 누그러졌으면 대화 계속, 경고는 처음부터 다시.
 *          (12/24) 고객이 실제로 끊는 말을 했을 때만 종료. 안 했으면 다음 답변에 끊는 말 안내를 다시 보냄.
 *       (4번 전에는 '매우 화남'이어도 참음: 첫마디 한 번에 끝나지 않고 만회할 기회를 줌.
 *        경고 단계에서 AI 고객이 경고 대신 끊는 말을 해 버리면 그때는 끝냄 — "끊겠다" 해 놓고 이어지는 어색함 방지)
 *  3) 용건에 답이 다 나옴 → 처음이면 '마무리 신호' 시작 (AI 고객이 다음 답변에서 '해결됐다 + 인사'로 끝냄 → 2)로 종료)
 *     (12/24 수정) 예전에는 신호 뒤 수강생이 2번 더 말하면 고객 인사 없이 자동 종료했고, 상담원 끝인사만 있어도 종료했습니다.
 *     고객이 인사 없이 뚝 끊기는 문제가 있어 둘 다 없앴습니다. 이제 '해결' 종료는 고객이 마무리 말을 했을 때뿐입니다.
 *  4) 최대 턴 수 도달 또는 제한 시간 → 종료 (최후의 안전장치)
 *  ※ 상담원 안내가 틀리거나 빠져도 고객은 모르므로 대화는 끝날 수 있고, 그 부분은 평가에서 감점됩니다.
 *  ※ (2026-12-29) 리더십(원온원 코칭) 시나리오는 위 규칙 대신 leadership/flow.ts 의 면담 종료 규칙을 씁니다(경고·끊기 없음).
 * =====================
 */
import { MAX_EMOTION, type CustomerState, type EndReason } from "./emotion";
import { decideLeadershipOutcome } from "./leadership/flow";


/** 고객 감정이 '매우 화남'(최고 단계)이 되면 종료하되, 수강생이 최소 이만큼은 말한 뒤부터 적용 (첫마디 한 번에 끝나는 것 방지) */
// 쉬운 설명: 고객이 극도로 화나면 실습이 끝납니다. 단, 상담원이 4번 말하기 전에는 참습니다(만회할 기회).
export const RAGE_QUIT_MIN_LEARNER_TURNS = 4;

/**
 * 분노 경고 단계 (다음 고객 답변에 줄 안내).
 *  none: 보통 / warn: '한 번 더 그러면 끊겠다' 경고 / final: 경고 뒤에도 그대로면 끊는 말을 하고 종료
 */
export type RageStage = "none" | "warn" | "final";

/**
 * 다음 고객 답변의 분노 경고 단계. DB 에 따로 저장하지 않고, 고객 말마다 저장된 감정으로 계산합니다.
 * @param customerEmotions 지금까지 고객 말마다 판단된 감정 (오래된 순, 이번에 만들 답변 전까지)
 * @param learnerTurns 지금까지 상담원이 말한 횟수
 * @param startEmotion 고객 말이 아직 없을 때의 감정 (시나리오 시작 감정)
 */
// 쉬운 설명: 지금 '매우 화남'이고 상담원이 4번 이상 말했으면 경고 단계입니다. 바로 앞 고객 말도 이미 그 상태에서
//   나왔다면(= 그때 경고를 했음) 이번이 마지막(final) 단계입니다. 고객이 누그러지면 자연히 none 으로 돌아갑니다.
export function rageStageFor(
  customerEmotions: (number | null | undefined)[],
  learnerTurns: number,
  startEmotion: number,
  /** 시나리오 분야. 리더십 면담에는 '끊기 전 경고'가 없어서 늘 none */
  domain?: string,
): RageStage {
  if (domain === "leadership") return "none";
  const last = customerEmotions.at(-1) ?? startEmotion;
  if (last < MAX_EMOTION || learnerTurns < RAGE_QUIT_MIN_LEARNER_TURNS) return "none";
  const before = customerEmotions.length >= 2 ? customerEmotions.at(-2) : null;
  if (before != null && before >= MAX_EMOTION && learnerTurns - 1 >= RAGE_QUIT_MIN_LEARNER_TURNS) return "final";
  return "warn";
}

/**
 * 맞장구(호응) 판별 (음성 통화, 2026-12-24 사용자 결정: "아 그러시군요" 같은 조금 긴 호응도 맞장구).
 * 쉬운 설명: 띄어쓰기·문장부호를 빼고, 말 전체가 아래 단어들로만 이루어져 있으면 맞장구입니다.
 *   예) "네." "어 네" "아~ 그러시군요" "네네 맞습니다" → 맞장구 / "그러셨구나, 정말 불편하셨겠어요" "잠시만요" → 아님
 *   글자가 12자를 넘으면 맞장구로 보지 않습니다. 고객 말 도중에 나온 맞장구에는 고객이 멈추거나 대답하지 않습니다.
 *   단어가 빠져 있으면 여기에 더하면 됩니다.
 */
const BACKCHANNEL_WORDS = [
  "네", "예", "응", "어", "아", "음", "오", "흠", "아하", "에",
  "그렇군요", "그러시군요", "그러셨군요", "그러셨구나", "그렇구나", "그러시구나", "그러세요", "그러셨어요",
  "그렇죠", "그럼요", "그러게요", "그렇습니다", "맞아요", "맞습니다", "맞죠",
  "알겠습니다", "알겠어요", "아이고", "저런", "어머", "세상에", "정말요", "진짜요", "그래요", "그렇네요",
].sort((a, b) => b.length - a.length);
const BACKCHANNEL_MAX_CHARS = 12;

export function isBackchannel(text: string | null | undefined): boolean {
  let rest = (text ?? "").replace(/[\s.,!?~…·'"“”‘’\-]/g, "");
  if (!rest || rest.length > BACKCHANNEL_MAX_CHARS) return false;
  while (rest) {
    const word = BACKCHANNEL_WORDS.find((w) => rest.startsWith(w));
    if (!word) return false;
    rest = rest.slice(word.length);
  }
  return true;
}

/**
 * 끼어든 뒤에는 감정이 내려가지 않게 (음성 통화).
 * 쉬운 설명: 수강생이 고객 말 도중에 끼어들었다면, 끼어들며 사과·안내를 했어도 이번 턴에는 감정을 직전보다 내리지 않습니다.
 *   (판단 AI에게 '끼어들기' 표시와 '1단계 올리기' 규칙을 주지만 잘 안 따라서, 프로그램이 '내려가지 않음'만 확실히 지킴)
 *   "네", "아 그러시군요" 같은 맞장구(isBackchannel)는 끼어들기로 보지 않습니다.
 */
export function holdEmotionAfterInterruption(emotion: number, prevEmotion: number, interruptingText: string | null | undefined): number {
  if (!interruptingText || isBackchannel(interruptingText)) return emotion;
  return Math.max(emotion, prevEmotion);
}

/**
 * 판단 AI가 고른 '잘한 행동' 태그를 코드로 한 번 더 거름 (2026-12-24).
 * 쉬운 설명: 시뮬레이터 시험에서 판단 AI가 사과하는 말이 없는데도 '사과+해결책'을 붙이는 일이 잦았습니다.
 *   그래서 상담원의 마지막 말에 사과하는 말(죄송·사과·미안·송구)이 실제로 없으면 '사과+해결책'을 뺍니다.
 *   끼어든 말([상담원이 고객 말을 끊고 말함] 표시가 붙은 줄)이면 태그를 모두 뺍니다.
 *   lines 는 판단 AI에게 보낸 대화 글 그대로(끼어들기 표시 포함)를 넘깁니다.
 */
const APOLOGY_WORDS = /(죄송|사과|미안|송구)/;
export function checkBehaviors(state: CustomerState, lines: { role: string; content: string }[], interruptMark: string): CustomerState {
  const last = lines.filter((l) => l.role === "learner").at(-1)?.content ?? "";
  let behaviors = [...new Set(state.behaviors ?? [])];
  if (!last || last.startsWith(interruptMark)) behaviors = [];
  if (!APOLOGY_WORDS.test(last)) behaviors = behaviors.filter((b) => b !== "apology_solution");
  return { ...state, behaviors };
}

const HANGUP_WORDS = /끊(겠습니다|겠어요|겠네요|을게요|습니다|어요)/;
// 쉬운 설명: "한 번만 더 이러시면 끊을 거예요"처럼 조건(~면)이 붙은 말은 '경고'입니다(실제로 끊는 말이 아님).
//   (12/24 수정) '~면'과 '끊' 사이에 어떤 말이 와도(문장 안, 15자 이내) 경고로 봅니다. 예전에는 "저 그냥" 같은 정해진 말만 알아봐서
//   "이런 식이면 저는 그냥 끊겠습니다", "이런 식이면 제가 직접 끊겠습니다"를 진짜 끊는 말로 보고 통화를 끝냈습니다.
const CONDITIONAL_WARNING = /(면|시면)[^.!?\n]{0,15}끊/;
// 쉬운 설명: (2026-12-28 사용자 결정) 통화는 고객이 실제로 '끊겠습니다·끊을게요' 같은 끊는 말을 했을 때만 끝납니다.
//   화가 나서 끊든, 용건이 해결돼서 끊든 똑같습니다. 판단 AI가 '끝내려 함'으로 봐도 끊는 말이 없으면 이어 갑니다.
//   "~면 끊겠습니다"처럼 조건이 붙은 말은 경고라서 끊는 말로 보지 않습니다.
function saidHangup(customerText: string | undefined): boolean {
  const t = customerText ?? "";
  return HANGUP_WORDS.test(t) && !CONDITIONAL_WARNING.test(t);
}
/** 경고 단계에서 고객이 '경고'가 아니라 진짜 끊는 말을 했는지 (12/24 시뮬: 경고 문장을 판단 AI가 끊는 말로 봐서 바로 끝난 일이 있었음) */
function hungUpInsteadOfWarning(customerText: string | undefined): boolean {
  return saidHangup(customerText);
}

/** 이 감정 이상인 고객은 경고 없이 대화를 끝내지 않음 ('화남') */
export const ANGRY_EMOTION = 3;

export interface TurnOutcome {
  endReason: EndReason | null;
  /** 이번에 처음 '용건에 답이 다 나옴'이 됨 → resolved_at 기록 + 마무리 신호 */
  startWrapUp: boolean;
  /** 고객이 연결을 받아들이고 기다리는 중으로 표시 */
  handoffPending: boolean;
}

export function decideTurnOutcome(input: {
  state: CustomerState;
  /** 이미 마무리 신호를 준 시각 (없으면 null) */
  resolvedAt: string | null | undefined;
  /** 마무리 신호 이후 수강생 발화 수 */
  learnerTurnsSinceWrapUp: number;
  learnerTurns: number;
  maxTurns: number;
  /** 이미 연결·이관을 마쳤거나 대기 중인지 */
  handoffStatus: "pending" | "done" | null | undefined;
  /** 방금 판단한 고객 답변을 만들 때 준 분노 경고 단계 (rageStageFor). 없으면 none */
  rageStage?: RageStage;
  /** 방금 고객 말 원문 (끊는 말을 실제로 했는지 판단 AI와 함께 확인) */
  customerText?: string;
  /** 시나리오 분야. 리더십이면 면담 종료 규칙(leadership/flow.ts)으로 넘김 */
  domain?: string;
}): TurnOutcome {
  if (input.domain === "leadership") return decideLeadershipOutcome(input);
  const { state } = input;
  const out: TurnOutcome = { endReason: null, startWrapUp: false, handoffPending: false };

  if (state.handoffAccepted && input.handoffStatus !== "done") {
    out.handoffPending = input.handoffStatus !== "pending";
    return out;
  }
  const rage = input.rageStage ?? "none";
  // 쉬운 설명: (2026-12-24 사용자 결정) 용건이 해결되기 전에는 고객이 먼저 끊지 않습니다.
  //   (2026-12-28 수정) 용건이 해결됐고 고객이 마무리 말과 함께 '끊겠습니다·끊을게요'를 실제로 말했을 때만 '문제 해결'로 종료.
  //   예전에는 "감사합니다"만 해도 끝나서, 끊는 말 없이 통화가 끝났습니다. 끊는 말을 빼먹으면 다음 답변에도 마무리 지시가 계속 갑니다.
  //   해결 전에 끊는 것은 '매우 화남'의 경고 → 끊는 말 단계뿐입니다. 그 외에 판단 AI가 '끝내려 함'으로 봐도 이어 갑니다.
  if (state.resolved && saidHangup(input.customerText)) {
    out.endReason = "resolved";
    return out;
  }
  //   경고 단계(warn)에서 AI 고객이 경고 대신 실제로 끊는 말을 해 버렸다면, 어색하게 이어 가지 않고 끝냅니다
  //   ("~하면 끊을 거예요" 같은 경고 문장이면 끊는 말이 아니므로 이어 감 → 다음 답변이 '끊는 말' 단계).
  if (rage === "warn" && hungUpInsteadOfWarning(input.customerText)) {
    out.endReason = "customer_left";
    return out;
  }
  // 쉬운 설명: 경고까지 하고 '끊는 말' 안내를 보냈을 때는, 고객이 실제로 끊는 말을 했을 때만 종료합니다 (2026-12-24 수정).
  //   예전에는 끊는 말을 했는지 확인하지 않고 '여전히 매우 화남'이면 끝내서, 고객이 질문하던 중에 통화가 뚝 끊기기도 했습니다.
  //   끊는 말을 안 했으면 대화를 이어 가고, 다음 답변에도 '끊는 말' 안내가 다시 갑니다(감정이 그대로면 rageStageFor 가 final).
  //   (2026-12-28) 판단 AI 판단과 상관없이 고객 말에 '끊겠습니다·끊을게요' 같은 말이 있어야만 끊는 말로 봅니다('끊을 거예요'는 경고라서 제외).
  if (rage === "final" && state.emotion >= MAX_EMOTION && saidHangup(input.customerText)) {
    out.endReason = "customer_left";
    return out;
  }
  // 쉬운 설명: 용건에 답이 다 나왔으면 처음 한 번 '마무리 신호'를 시작합니다. 끝내는 것은 고객이 마무리 말을 했을 때(위)뿐입니다.
  if (state.resolved && !input.resolvedAt) out.startWrapUp = true;
  if (input.learnerTurns >= input.maxTurns) out.endReason = "turn_limit";
  return out;
}
