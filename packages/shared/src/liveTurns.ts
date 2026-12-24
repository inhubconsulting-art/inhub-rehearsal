/**
 * ===== 쉬운 설명 =====
 * 무엇: 새 발화 모델(GPT-Live·Gemini Live)의 자막 조각을 모아 '말 한 마디'로 확정하는 도우미.
 *     두 모델 모두 '한 사람의 말이 끝났다'는 신호가 따로 없어서, 말하는 사람이 바뀌는 순간(또는 잠시 조용해진 순간)을
 *     말 한 마디의 끝으로 봅니다.
 * 언제: 브라우저(liveVoiceClient.ts)와 상시 서버의 GPT-Live 사이드밴드(apps/worker/src/liveSideband.ts)가 같이 씁니다
 *     (2026-12-24: 브라우저에만 있던 것을 공통으로 옮김 — 두 곳이 같은 기준으로 말을 자르게).
 * 리뷰 포인트: 고객이 말하기 시작하면 수강생 말이 끝난 것으로 봅니다. 다만 수강생 자막이 조금 늦게 도착할 수 있어서
 *   0.8초 동안은 늦게 온 자막도 수강생 말에 붙인 뒤 확정합니다. 그 뒤에 수강생 자막이 오면 '끼어들기'로 보고
 *   고객 말을 거기서 끊어 확정합니다. 저장 순서는 항상 수강생 → 고객 순서가 되게 맞춥니다.
 * =====================
 */

export interface TurnBufferHandlers {
  /** 확정된 말 한 마디 */
  onFinal(role: "learner" | "customer", text: string): void;
  /** 고객이 말하는 도중에 수강생이 끼어듦 */
  onInterrupted(): void;
  /** (화면용, 선택) 지금까지 들린 수강생/고객 말(미확정 자막), 수강생이 말하는 중인지 */
  onLearnerLive?(text: string): void;
  onCustomerLive?(text: string): void;
  onLearnerSpeaking?(v: boolean): void;
}

const LATE_LEARNER_MS = 800;

/** customerIdleMs: 고객 자막이 이만큼 안 오면 고객 말이 끝난 것으로 봄 (0이면 시간으로는 안 끊음) */
export function createTurnBuffer(h: TurnBufferHandlers, customerIdleMs: number) {
  let learner = "";
  let customer = "";
  let speakingTimer: ReturnType<typeof setTimeout> | null = null;
  let learnerFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let customerTimer: ReturnType<typeof setTimeout> | null = null;
  const flushLearner = () => {
    if (learnerFlushTimer) clearTimeout(learnerFlushTimer);
    learnerFlushTimer = null;
    const t = learner.trim();
    learner = "";
    h.onLearnerLive?.("");
    h.onLearnerSpeaking?.(false);
    if (t) h.onFinal("learner", t);
  };
  const flushCustomer = () => {
    if (learnerFlushTimer) flushLearner(); // 순서 맞춤: 수강생 말을 먼저 확정
    if (customerTimer) clearTimeout(customerTimer);
    customerTimer = null;
    const t = customer.trim();
    customer = "";
    h.onCustomerLive?.("");
    if (t) h.onFinal("customer", t);
  };
  /** 고객이 말하기 시작함 → 잠시 뒤 수강생 말 확정 */
  const customerStarted = () => {
    if (learner.trim() && !learnerFlushTimer) learnerFlushTimer = setTimeout(flushLearner, LATE_LEARNER_MS);
  };
  return {
    learnerDelta(d: string) {
      // 늦게 도착한 자막이 아니라면, 고객이 말하는 중에 수강생이 말한 것 = 끼어들기 → 알리고, 고객 말을 여기서 확정
      if (!learnerFlushTimer && customer.trim()) {
        h.onInterrupted();
        flushCustomer();
      }
      learner += d;
      h.onLearnerLive?.(learner);
      h.onLearnerSpeaking?.(true);
      if (speakingTimer) clearTimeout(speakingTimer);
      speakingTimer = setTimeout(() => h.onLearnerSpeaking?.(false), 1000);
    },
    customerDelta(d: string) {
      customerStarted();
      customer += d;
      h.onCustomerLive?.(customer);
      if (customerTimer) clearTimeout(customerTimer);
      if (customerIdleMs > 0) customerTimer = setTimeout(flushCustomer, customerIdleMs);
    },
    customerStarted,
    flushCustomer,
    flushAll() {
      if (speakingTimer) clearTimeout(speakingTimer);
      if (learner.trim() && customer.trim() && !learnerFlushTimer) {
        // 고객 말이 끊긴 뒤 수강생이 말하던 중 → 고객 먼저
        flushCustomer();
        flushLearner();
      } else {
        flushLearner();
        flushCustomer();
      }
    },
  };
}
