/**
 * ===== 쉬운 설명 =====
 * 무엇: 대화 종료 규칙. 고객이 말할 때마다 판단 AI의 결과를 보고 '대화를 끝낼지, 마무리 신호를 줄지, 연결 대기로 둘지' 정합니다.
 *      텍스트·음성이 같은 규칙을 씁니다.
 * 언제: AI 고객이 한 번 말하고 상태 판단이 끝난 직후.
 * 리뷰 포인트: 아래 순서가 운영 기준과 맞는지 확인하세요.
 *  1) 고객이 연결·이관을 받아들임 → 끝내지 않고 '연결 대기'로 표시 (수강생이 연결·이관 버튼으로 인계 메모를 남기고 마침)
 *  2) 고객이 마무리 인사를 함 → 종료 (용건에 답을 들었거나 감정 점수가 40 미만이면 '문제 해결', 아니면 '고객이 대화를 끝냄')
 *  2-1) 고객 감정 점수가 100(극한)이고 수강생이 4번 이상 말함 → '고객이 대화를 끝냄'으로 바로 종료
 *       (4번 전에는 100이어도 참음: 첫마디 한 번에 끝나지 않고 만회할 기회를 줌.
 *        용건 해결 없이 화가 나서 끊으려는 2)의 경우도 4번 전에는 끝내지 않음.
 *        고객이 책임자·다른 상담원 연결을 '처음' 요구한 턴이면 끝내지 않음: 상담원이 이관할 기회를 줌)
 *  3) 용건에 답이 다 나왔고 상담원이 마무리 인사를 함 → '문제 해결'로 종료
 *  4) 용건에 답이 다 나옴 → 처음이면 '마무리 신호' 시작, 신호 후 수강생이 2번 더 말해도 안 끝나면 '문제 해결'로 자동 종료
 *  5) 최대 턴 수 도달 → 종료
 *  ※ 상담원 안내가 틀리거나 빠져도 고객은 모르므로 대화는 끝날 수 있고, 그 부분은 평가에서 감점됩니다.
 * =====================
 */
import type { CustomerState, EndReason } from "./emotion";
import { MOOD_MAX } from "./mood";

/** 마무리 신호 뒤 수강생이 이만큼 더 말해도 안 끝나면 자동 종료 */
export const WRAP_UP_GRACE_TURNS = 2;

/** 고객 감정 점수가 100(극한)이 되면 종료하되, 수강생이 최소 이만큼은 말한 뒤부터 적용 (첫마디 한 번에 끝나는 것 방지) */
// 쉬운 설명: 고객이 극도로 화나면 실습이 끝납니다. 단, 상담원이 4번 말하기 전에는 참습니다(만회할 기회).
export const RAGE_QUIT_MIN_LEARNER_TURNS = 4;

/** 고객이 끝내는 말을 했을 때 이 점수 미만이면 '문제 해결'로 봄 (판단 AI가 용건 해결을 놓쳐도 기분 좋게 끝난 대화를 '고객이 끊음'으로 기록하지 않도록) */
export const CALM_END_MOOD = 40;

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
}): TurnOutcome {
  const { state } = input;
  const out: TurnOutcome = { endReason: null, startWrapUp: false, handoffPending: false };

  if (state.handoffAccepted && input.handoffStatus !== "done") {
    out.handoffPending = input.handoffStatus !== "pending";
    return out;
  }
  // 쉬운 설명: 용건 해결 없이 화가 나서 끊으려 해도, 상담원이 4번 말하기 전이면 끝내지 않고 대화를 이어 갑니다(만회할 기회).
  const tooEarlyToLeave = !state.resolved && input.learnerTurns < RAGE_QUIT_MIN_LEARNER_TURNS;
  if (state.endConversation && !tooEarlyToLeave) {
    // 쉬운 설명: 판단 AI가 '용건 해결'을 놓쳤더라도, 고객 감정이 40점 미만(차분·약간 불만)에서 끝내는 말을 했다면
    //   화나서 끊은 게 아니라 만족하고 끝낸 것으로 봅니다. (예: "네, 알겠습니다. 감사합니다."가 '고객이 끊음'으로 기록되던 문제)
    out.endReason = state.resolved || state.mood < CALM_END_MOOD ? "resolved" : "customer_left";
    return out;
  }
  // 쉬운 설명: 감정 점수가 100이고 상담원이 이미 4번 이상 말했으면, 고객이 끊은 것으로 보고 바로 종료합니다.
  //   단, 고객이 이번에 처음 책임자 연결을 요구했다면 상담원이 '연결·이관'으로 응대할 기회를 한 번 줍니다.
  if (state.mood >= MOOD_MAX && input.learnerTurns >= RAGE_QUIT_MIN_LEARNER_TURNS && !state.firstEscalationRequest) {
    out.endReason = "customer_left";
    return out;
  }
  if (state.resolved && state.learnerClosing) {
    out.endReason = "resolved";
    return out;
  }
  if (state.resolved || input.resolvedAt) {
    if (!input.resolvedAt) out.startWrapUp = true;
    else if (input.learnerTurnsSinceWrapUp >= WRAP_UP_GRACE_TURNS) {
      out.endReason = "resolved";
      return out;
    }
  }
  if (input.learnerTurns >= input.maxTurns) out.endReason = "turn_limit";
  return out;
}
