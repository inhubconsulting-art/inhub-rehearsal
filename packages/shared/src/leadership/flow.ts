/**
 * ===== 쉬운 설명 =====
 * 무엇: 리더십(원온원 코칭) 면담이 언제 끝나는지 정하는 규칙입니다. CS의 flow.ts decideTurnOutcome 과 같은 역할입니다.
 * 언제: 구성원이 말할 때마다 판단 AI 결과를 보고 (flow.ts decideTurnOutcome 이 분야가 리더십이면 이쪽으로 넘겨줌).
 * 리뷰 포인트:
 *   - CS와 달리 '끊기 전 경고 → 끊는 말'이 없습니다. 구성원이 스스로 면담을 박차고 나가지 않습니다.
 *   - 면담은 리더가 마무리 인사를 하고 구성원이 인사로 답했을 때 끝납니다('면담 마무리', 저장 값은 resolved).
 *   - 할 일·기한이 합의되면(resolved) 처음 한 번 '마무리 단계' 안내를 시작합니다. 연결·이관은 없습니다.
 *   - 시간·턴 제한은 CS와 같습니다(턴 제한은 여기서, 시간 제한은 기존 통화 코드에서).
 * =====================
 */

/** decideTurnOutcome 이 넘겨주는 값 중 리더십에서 쓰는 것만 */
export interface LeadershipOutcomeInput {
  state: { resolved: boolean; endConversation: boolean; learnerClosing: boolean };
  resolvedAt: string | null | undefined;
  learnerTurns: number;
  maxTurns: number;
}

export function decideLeadershipOutcome(input: LeadershipOutcomeInput): {
  endReason: "resolved" | "turn_limit" | null;
  startWrapUp: boolean;
  handoffPending: boolean;
} {
  const { state } = input;
  // 쉬운 설명: 리더가 마무리 인사를 했고, 구성원도 인사로 답했으면 면담을 끝냅니다.
  if (state.learnerClosing && state.endConversation) return { endReason: "resolved", startWrapUp: false, handoffPending: false };
  const startWrapUp = state.resolved && !input.resolvedAt;
  const endReason = input.learnerTurns >= input.maxTurns ? "turn_limit" : null;
  return { endReason, startWrapUp, handoffPending: false };
}
