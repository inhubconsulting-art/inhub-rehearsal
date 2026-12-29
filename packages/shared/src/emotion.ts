/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객 감정 5단계(차분~매우 화남)와 대화가 끝나는 이유(문제 해결, 시간 초과 등)의 한글 이름을 정의합니다.
 * 언제: AI 고객의 감정을 판단·표시할 때, 리포트에 종료 사유를 보여줄 때.
 * 리뷰 포인트: 감정 단계 이름과 종료 사유 문구가 교육 현장 용어와 맞는지 확인하세요.
 * =====================
 */
import { z } from "zod";
import { LEADERSHIP_BEHAVIOR_LABELS, LEADERSHIP_BEHAVIOR_TAGS, type LeadershipBehaviorTag } from "./leadership/emotion";

export const EMOTION_LABELS = ["차분", "약간 불만", "불만", "화남", "매우 화남"] as const;
export const MAX_EMOTION = 4;

export function emotionLabel(level: number | null | undefined): string {
  if (level == null) return "-";
  return EMOTION_LABELS[Math.max(0, Math.min(MAX_EMOTION, Math.round(level)))];
}

/**
 * 쉬운 설명: 상담원의 '잘한 행동' 태그 (2026-12-24 사용자 결정: 사과+해결책, 공감 두 가지만).
 *   판단 AI가 상담원의 마지막 말에서 고르고, 고르면 통화 중인 AI 고객에게 '그 점을 인정하라'는 피드백을 보냅니다.
 *   못한 행동(반말·핑계·반복 등)은 따로 태그 없이 감정 판단 규칙이 이미 반영합니다.
 */
export const BEHAVIOR_TAGS = ["apology_solution", "empathy"] as const;
export type BehaviorTag = (typeof BEHAVIOR_TAGS)[number];
export const BEHAVIOR_LABELS: Record<BehaviorTag, string> = {
  apology_solution: "사과+해결책",
  empathy: "공감 표현",
};

/** 분야와 상관없이 쓰는 '잘한 행동' 태그 (CS 2개 + 리더십 3개, 2026-12-29) */
export type AnyBehaviorTag = BehaviorTag | LeadershipBehaviorTag;
export function behaviorLabel(tag: AnyBehaviorTag): string {
  return (BEHAVIOR_LABELS as Record<string, string>)[tag] ?? (LEADERSHIP_BEHAVIOR_LABELS as Record<string, string>)[tag] ?? tag;
}

/** 매 고객 발화 직후 판단하는 고객 상태 */
export const CustomerStateSchema = z.object({
  /** 0(차분)~4(매우 화남) */
  emotion: z.number(),
  /** 고객이 가져온 용건마다 상담원의 답이나 처리를 들었는가 (안내 내용이 맞는지는 따지지 않음) */
  resolved: z.boolean(),
  /** 고객이 대화를 끝내려 하는가 (해결되어 인사하거나, 화가 나서 끊음) */
  endConversation: z.boolean(),
  /** 상담원이 마무리 인사(통화 종료 멘트)를 했는가 */
  learnerClosing: z.boolean(),
  /** 상담원이 다른 담당자·부서로 연결하거나 회신을 약속했고, 고객이 받아들였는가 */
  handoffAccepted: z.boolean(),
  /** 상담원의 마지막 말에서 보인 잘한 행동 (없으면 빈 배열) */
  behaviors: z.array(z.enum(BEHAVIOR_TAGS)),
  /** 판단 근거 한 줄 */
  reason: z.string(),
});
/**
 * 쉬운 설명: 리더십 면담용 판단 양식 (2026-12-29). 모양은 CS와 같고, '잘한 행동' 태그만 리더십 3가지로 바뀝니다.
 *   (emotion 은 '마음 열림 정도' 0 적극 참여 ~ 4 닫힘, handoffAccepted 는 늘 false)
 */
export const LeadershipStateSchema = CustomerStateSchema.extend({
  behaviors: z.array(z.enum(LEADERSHIP_BEHAVIOR_TAGS)),
});
/** 판단 AI에게 줄 양식: 분야가 리더십이면 리더십 양식, 아니면 CS 양식(예전 그대로) */
export function customerStateSchemaFor(domain: string | undefined) {
  return domain === "leadership" ? LeadershipStateSchema : CustomerStateSchema;
}
export type CustomerState = Omit<z.infer<typeof CustomerStateSchema>, "behaviors"> & { behaviors: AnyBehaviorTag[] };

/** 판단 AI 호출이 실패했을 때 쓰는 기본값 (직전 감정 유지, 아무것도 판단하지 않음) */
export function fallbackCustomerState(prevEmotion: number): CustomerState {
  return { emotion: prevEmotion, resolved: false, endConversation: false, learnerClosing: false, handoffAccepted: false, behaviors: [], reason: "판단 실패" };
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
