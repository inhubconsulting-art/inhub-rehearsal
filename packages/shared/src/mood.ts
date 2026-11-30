/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객 감정 점수(0~100) 계산표. 판단 AI는 '이번 상담원 말에서 무슨 일이 있었는지'(사건)만 고르고,
 *     점수는 여기 적힌 가중치대로 코드가 더하고 뺍니다. 그래서 같은 사건이면 항상 같은 만큼 움직입니다.
 * 언제: 고객이 한 번 말할 때마다(텍스트·음성·시뮬레이터 공통).
 * 리뷰 포인트: 아래 MOOD_EVENTS 의 점수(weight)를 바꾸면 고객이 얼마나 쉽게 화나고 풀리는지가 바뀝니다.
 *         숫자를 고치면 prompt.ts 의 PROMPT_VERSION 도 올려 주세요(시뮬레이션 비교용).
 *         점수 구간 → 단계: 0~19 차분, 20~39 약간 불만, 40~59 불만, 60~79 화남, 80~99 매우 화남, 100 극한(분노 종료).
 * =====================
 */

export const MOOD_MAX = 100;

/** 사건 하나: 판단 AI가 고르는 이름(id), 화면·리포트용 설명, 점수 변화 */
export interface MoodEvent {
  id: string;
  label: string;
  /** 판단 AI에게 보여 줄 판단 기준 */
  when: string;
  weight: number;
}

// 쉬운 설명: 사건별 가중치 표. +는 화가 나는 일, -는 누그러지는 일입니다.
export const MOOD_EVENTS = [
  { id: "rude_repeat", label: "반말·무례 반복", when: "사과 없이 반말·무례·비꼼이 두 번째 이상 이어짐", weight: 25 },
  { id: "refuse_escalation", label: "책임자 요구 거절·무시", when: "고객의 책임자·다른 상담원 연결 요구를 거절하거나 못 들은 척함", weight: 20 },
  { id: "rude", label: "첫 반말·무례", when: "처음으로 반말(존댓말 사이에 섞인 반말 포함)·무례·비꼼·귀찮아하는 말투를 씀", weight: 15 },
  { id: "blame", label: "고객 탓", when: "고객 잘못부터 지적하거나 고객에게 책임을 돌림 (예: 왜 안 보셨냐)", weight: 15 },
  { id: "rule_repeat", label: "규정만 반복", when: "공감 없이 규정·절차만 되풀이함", weight: 10 },
  { id: "empty_repeat", label: "빈 사과·같은 말 반복", when: "진전 없이 '죄송합니다'나 이미 한 말만 되풀이함", weight: 10 },
  { id: "scenario_escalate", label: "시나리오의 화나는 상황", when: "아래 '이 고객이 화나는 상황' 중 하나에 해당함", weight: 10 },
  { id: "wait_no_answer", label: "확답 없이 기다리라고만 함", when: "예상 기간·대안 없이 기다리라고만 하거나 답을 미룸", weight: 8 },
  { id: "honest_estimate", label: "정직한 예상 안내", when: "확답은 어렵다고 정직하게 말하면서 예상 기간이나 대안을 함께 안내함", weight: 0 },
  { id: "empathy", label: "공감 표현", when: "고객의 불편·감정을 알아주는 말을 함", weight: -5 },
  { id: "apology", label: "진심 어린 사과", when: "불편이나 실수에 대해 구체적으로 사과함 (빈말 반복은 제외)", weight: -10 },
  { id: "scenario_calm", label: "시나리오의 누그러지는 상황", when: "아래 '이 고객이 누그러지는 상황' 중 하나에 해당함", weight: -10 },
  { id: "solution", label: "구체적 해결책·대안", when: "고객이 바로 따라 할 수 있는 구체적인 해결 방법이나 대안을 제시함", weight: -10 },
  { id: "completed", label: "요청 처리 완료", when: "고객이 요청한 처리를 실제로 끝냈다고 알림", weight: -15 },
] as const satisfies readonly MoodEvent[];

export type MoodEventId = (typeof MOOD_EVENTS)[number]["id"];
export const MOOD_EVENT_IDS = MOOD_EVENTS.map((e) => e.id) as [MoodEventId, ...MoodEventId[]];

/** 한 턴에 오를 수 있는 최대 폭 (급변 방지) */
export const MOOD_MAX_STEP = 30;
/** 한 턴에 내려갈 수 있는 최대 폭. 화는 빨리 나고 천천히 풀리도록 오르는 쪽보다 작게 둡니다 */
// 쉬운 설명: 좋은 말을 한 번 들어도 최대 15점까지만 누그러집니다. (2026-11-30 시뮬레이션에서 3턴 만에 70→0점이 되는 문제로 추가)
export const MOOD_MAX_DOWN_STEP = 15;

/** 이 사건들과 함께 나오면 scenario_calm 은 세지 않음 (같은 좋은 말을 이중으로 세지 않도록) */
const CALM_OVERLAP = new Set(["empathy", "apology", "solution", "completed"]);

/** 인내심(1~5)에 따라 '화나는 쪽' 점수에 곱하는 값. 인내심이 낮을수록 같은 일에도 더 화남 */
// 쉬운 설명: 인내심 1인 고객은 화나는 점수 ×1.4, 5인 고객은 ×0.7.
export const PATIENCE_MULTIPLIER: Record<number, number> = { 1: 1.4, 2: 1.2, 3: 1.0, 4: 0.85, 5: 0.7 };

/** 0~4 단계 → 시작 점수 (시나리오의 '시작 감정'을 점수로 바꿀 때) */
export const STAGE_START_MOOD = [10, 30, 50, 70, 88] as const;

export function clampMood(n: number): number {
  if (!Number.isFinite(n)) return STAGE_START_MOOD[1];
  return Math.max(0, Math.min(MOOD_MAX, Math.round(n)));
}

/** 점수(0~100) → 단계(0~4). 0~19 차분 / 20~39 약간 불만 / 40~59 불만 / 60~79 화남 / 80~100 매우 화남 */
export function moodToStage(mood: number): number {
  return Math.max(0, Math.min(4, Math.floor(clampMood(mood) / 20)));
}

export function stageToMood(stage: number): number {
  return STAGE_START_MOOD[Math.max(0, Math.min(4, Math.round(stage)))];
}

/** 세션의 지금 감정 점수. 점수 칸이 비어 있으면(마이그레이션 전·첫 턴) 단계 값이나 시나리오 시작 감정에서 환산 */
export function sessionMood(s: { current_mood?: number | null; current_emotion?: number | null }, initialEmotion: number): number {
  if (typeof s.current_mood === "number") return clampMood(s.current_mood);
  return stageToMood(s.current_emotion ?? initialEmotion);
}

export interface MoodUpdate {
  mood: number;
  delta: number;
  /** 사건별로 실제 반영된 점수 (리포트·시뮬레이션 집계용) */
  breakdown: { id: MoodEventId; points: number }[];
}

/**
 * 이번 턴의 사건들로 새 점수를 계산합니다.
 * - 같은 사건은 한 번만 셉니다.
 * - 화나는 쪽 점수에는 인내심 배율을 곱합니다.
 * - 반말·무례를 아직 사과하지 않았으면 점수가 내려가지 않습니다.
 * - 한 턴에 최대 +MOOD_MAX_STEP 만큼 오르고, 최대 -MOOD_MAX_DOWN_STEP 만큼 내려갑니다.
 * - scenario_calm 은 공감·사과·해결책·처리 완료와 함께 나오면 세지 않습니다(이중 계산 방지).
 */
export function applyMoodEvents(input: {
  prevMood: number;
  events: readonly string[];
  patience: number;
  /** 상담원의 반말·무례가 아직 사과·교정되지 않았는가 */
  rudenessUnapologized: boolean;
}): MoodUpdate {
  const mult = PATIENCE_MULTIPLIER[Math.max(1, Math.min(5, Math.round(input.patience)))] ?? 1;
  const seen = new Set<string>();
  const hasOverlap = input.events.some((id) => CALM_OVERLAP.has(id));
  const breakdown: MoodUpdate["breakdown"] = [];
  let up = 0;
  let down = 0;
  for (const id of input.events) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (id === "scenario_calm" && hasOverlap) continue;
    const ev = MOOD_EVENTS.find((e) => e.id === id);
    if (!ev) continue;
    const points = ev.weight > 0 ? Math.round(ev.weight * mult) : ev.weight;
    if (points > 0) up += points;
    else down += points;
    breakdown.push({ id: ev.id, points });
  }
  // 쉬운 설명: 반말·무례를 사과하기 전에는 좋은 안내가 있어도 점수를 내리지 않습니다.
  if (input.rudenessUnapologized && down < 0) {
    down = 0;
    for (const b of breakdown) if (b.points < 0) b.points = 0;
  }
  const raw = Math.max(-MOOD_MAX_DOWN_STEP, Math.min(MOOD_MAX_STEP, up + down));
  const prev = clampMood(input.prevMood);
  const mood = clampMood(prev + raw);
  return { mood, delta: mood - prev, breakdown };
}
