/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객 감정 5단계(차분~매우 화남)·판단 AI 답안지 양식과 대화가 끝나는 이유(문제 해결, 시간 초과 등)의 한글 이름을 정의합니다.
 * 언제: AI 고객의 감정을 판단·표시할 때, 리포트에 종료 사유를 보여줄 때.
 * 리뷰 포인트: 감정 단계 이름과 종료 사유 문구가 교육 현장 용어와 맞는지 확인하세요.
 * =====================
 */
import { z } from "zod";
import { applyMoodEvents, moodToStage, MOOD_EVENT_IDS, type MoodUpdate } from "./mood";

export const EMOTION_LABELS = ["차분", "약간 불만", "불만", "화남", "매우 화남"] as const;
export const MAX_EMOTION = 4;

export function emotionLabel(level: number | null | undefined): string {
  if (level == null) return "-";
  return EMOTION_LABELS[Math.max(0, Math.min(MAX_EMOTION, Math.round(level)))];
}

/**
 * 매 고객 발화 직후 판단 AI가 채우는 칸.
 * 감정은 숫자로 매기지 않고 '이번 상담원 말에서 일어난 사건'만 고릅니다. 점수는 mood.ts 의 가중치로 코드가 계산합니다.
 */
// 쉬운 설명: 판단 AI의 답안지 양식입니다. events(사건 목록)로 감정 점수가 움직이고, 나머지 칸으로 종료 여부를 정합니다.
export const CustomerJudgmentSchema = z.object({
  /** 이번 상담원 발화에서 일어난 사건들 (mood.ts 의 MOOD_EVENTS 중에서) */
  events: z.array(z.enum(MOOD_EVENT_IDS)),
  /** 상담원의 반말·무례가 아직 사과·교정되지 않은 상태인가 (그동안은 점수가 내려가지 않음) */
  rudenessUnapologized: z.boolean(),
  /** 마지막 고객 발화가 책임자·다른 상담원 연결을 '처음' 요구하는 말인가 (상담원에게 이관할 기회를 줌) */
  firstEscalationRequest: z.boolean(),
  /** 고객이 가져온 용건마다 상담원의 답이나 처리를 들었는가 (안내 내용이 맞는지는 따지지 않음) */
  resolved: z.boolean(),
  /** 고객이 대화를 끝내려 하는가 (해결되어 인사하거나, 화가 나서 끊음) */
  endConversation: z.boolean(),
  /** 상담원이 마무리 인사(통화 종료 멘트)를 했는가 */
  learnerClosing: z.boolean(),
  /** 상담원이 다른 담당자·부서로 연결하거나 회신을 약속했고, 고객이 받아들였는가 */
  handoffAccepted: z.boolean(),
  /** 판단 근거 한 줄 */
  reason: z.string(),
});
export type CustomerJudgment = z.infer<typeof CustomerJudgmentSchema>;

/** 판단 결과 + 코드가 계산한 감정 점수. 종료 규칙(flow.ts)과 화면은 이 값을 씁니다. */
export type CustomerState = CustomerJudgment & {
  /** 감정 점수 0~100 */
  mood: number;
  /** 감정 단계 0(차분)~4(매우 화남) = moodToStage(mood). 기존 화면·분석 호환용 */
  emotion: number;
  /** 이번 턴 점수 변화와 사건별 점수 */
  moodDelta: number;
  moodBreakdown: MoodUpdate["breakdown"];
};

/** 판단 AI가 답을 못 했을 때: 감정은 그대로 두고 아무 일도 없었던 것으로 처리 */
export function fallbackJudgment(reason = "판단 실패"): CustomerJudgment {
  return {
    events: [],
    rudenessUnapologized: false,
    firstEscalationRequest: false,
    resolved: false,
    endConversation: false,
    learnerClosing: false,
    handoffAccepted: false,
    reason,
  };
}

/** 판단 결과로 새 감정 점수를 계산해 CustomerState 를 만듭니다 (텍스트·음성·시뮬레이터 공통) */
// 쉬운 설명: 판단 AI가 고른 사건 → 가중치 표(mood.ts)대로 점수 계산 → 0~4 단계도 함께 채웁니다.
export function toCustomerState(j: CustomerJudgment, prevMood: number, patience: number): CustomerState {
  const u = applyMoodEvents({ prevMood, events: j.events, patience, rudenessUnapologized: j.rudenessUnapologized });
  return { ...j, mood: u.mood, emotion: moodToStage(u.mood), moodDelta: u.delta, moodBreakdown: u.breakdown };
}

export function clampEmotion(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(MAX_EMOTION, Math.round(n)));
}

export type EndReason =
  | "resolved"
  | "customer_left"
  | "time_limit"
  | "turn_limit"
  | "learner_ended"
  | "transferred"
  | "abandoned"
  | "error";

export const END_REASON_LABELS: Record<EndReason, string> = {
  resolved: "문제 해결",
  customer_left: "고객이 대화를 끝냄",
  time_limit: "시간 초과",
  turn_limit: "턴 수 초과",
  learner_ended: "수강생이 종료",
  transferred: "다른 담당자로 연결·이관",
  abandoned: "응답 없이 중단",
  error: "오류로 종료",
};
