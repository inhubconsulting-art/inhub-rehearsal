/**
 * ===== 쉬운 설명 =====
 * 무엇: 판도라(노트북 평가 엔진)가 evaluations.result 안 'pandora' 칸에 넣는 결과의 모양.
 *     고객사 평가표 항목 점수, 음성 전용 항목, 한국어 감정 모델로 본 고객 감정 온도·전환점이 들어 있습니다.
 * 언제: 리포트 화면이 판도라 결과를 그릴 때. (판도라 쪽 코드: scripts/pandora/evaluate.py 의 web_result)
 * 리뷰 포인트: 판도라 결과는 기존 칸(oneLineSummary, goodPoints 등)도 함께 채워 저장하므로, 기존 화면은 그대로 동작합니다.
 *         'pandora' 칸이 없으면 기존 채점 결과입니다.
 *         (2026-12-29) format 이 'coaching' 이면 리더십(원온원 코칭) 평가표 결과입니다(scripts/pandora/leadership/evaluate_coaching.py).
 *         항목마다 행동 A~D 충족 여부, 6개 영역 환산 점수(areas)가 더 있고, 화면은 components/leadership/CoachingReport.tsx 가 그립니다.
 * =====================
 */

export interface PandoraItem {
  item: string;
  max: number;
  /** 평가표 점수 단계 (예: [5, 3, 1]) */
  levels: number[];
  /** 해당 없음이거나 채점 누락이면 null */
  score: number | null;
  /** 해당 없음 (연결할 일이 없었거나, 마무리 인사를 할 기회 없이 대화가 끝난 경우) */
  na: boolean;
  /** AI가 단계에 없는 점수를 줘서 가까운 단계로 고친 경우 */
  fixed: boolean;
  /** (엑셀 평가표) 음성 확인 전 잠정 점수 (예: 음성과 전달력 7점, 맞이인사 성명 잠정 인정) */
  provisional?: boolean;
  /** 녹음 음성 분석으로 채점한 항목 (2026-12-28, '음성과 전달력' 등). 없으면 글로 채점 */
  voice?: boolean;
  /** (엑셀 평가표) AI 판정으로 프로그램이 계산한 점수 (통화 만족도) */
  computed?: boolean;
  reason: string;
  evidenceSeqs: number[];
  /** (리더십) 영역 이름 */
  area?: string;
  /** (리더십) 보류: 전사문만으로 판단할 수 없어 평가자 확인이 필요한 항목 */
  pending?: boolean;
  /** (리더십) 행동 A~D 충족 여부 */
  behaviors?: { code: string; name: string; met: boolean; evidenceSeqs: number[] }[];
}

/** (리더십) 영역 하나의 점수: 원점수 합 ÷ (평가 완료 항목 수 × 4) × 배점 */
export interface PandoraArea {
  name: string;
  weight: number;
  /** 충족한 행동 수 */
  raw: number;
  /** 평가 완료 항목 수 */
  done: number;
  /** 평가 완료 항목 수 × 4 */
  max: number;
  /** 환산 점수 (소수 둘째 자리) */
  score: number;
}

/** (엑셀 평가표) 가점·감점 한 줄 */
export interface PandoraAdjustment {
  name: string;
  /** 가점이면 +, 감점이면 − (예: 3, -2) */
  value: number;
  applied: boolean;
  /** 음성으로만 확인할 수 있어 전사문으로는 적용하지 않는 사유 (예: 불쾌 유발 언행) */
  voiceOnly: boolean;
  reason: string;
  evidenceSeqs: number[];
}

/** (엑셀 평가표) 통화 만족도 판정 근거: C1~C6 O·△·X, 기대 이상 요소 E1~E5, 상한 */
export interface PandoraSatisfaction {
  score: number;
  /** 계산 과정 한 줄 (예: "미충족 1개 → 7점 · … → 최종 7점") */
  explain: string;
  judgments: { code: string; judgment: "O" | "△" | "X"; aiJudgment: string; reason: string; evidenceSeqs: number[] }[];
  expectations: { code: string; reason: string; evidenceSeqs: number[] }[];
  caps: { max: number; reason: string }[];
}

export interface PandoraEmotionTurn {
  /** 고객 발화 번호 */
  seq: number;
  /** 바로 앞 상담사 발화 번호 */
  learnerSeq: number | null;
  /** 감정 온도: 불만·분노 − 긍정·안심 (+1 화남 ~ −1 누그러짐) */
  temp: number;
  group: "anger" | "anxiety" | "sad" | "positive" | "neutral";
  /** 예: "😠 불만·분노" */
  groupLabel: string;
  labels: { model: string; label: string; p: number }[];
}

export interface PandoraTurningPoint {
  seq: number;
  /** 감정 온도 변화 (+ 나빠짐, − 누그러짐) */
  delta: number;
  learnerSeq: number | null;
  learnerText: string | null;
  customerText: string;
  /** 채점 AI가 쓴 '감정이 바뀐 이유' (직전 상담사 말의 어떤 점 때문인지). 2026-12-18 이전 결과에는 없음 */
  reason?: string;
}

export interface PandoraBlock {
  version: number;
  items: PandoraItem[];
  voiceItems: { item: string; max: number }[];
  /** 글로 채점한 원점수와 만점 (보통 80, '해당 없음' 항목이 있으면 그만큼 뺌) */
  textScore: number;
  textMax: number;
  emotionReview: string;
  emotion: {
    models: string[];
    threshold: number;
    turns: PandoraEmotionTurn[];
    turningPoints: PandoraTurningPoint[];
  };
  /** rubric: 채점에 쓴 평가표 이름 (예: "안산도시공사"). 2026-12-18 이전 결과에는 없음 */
  /** voice: 녹음 음성 분석으로 음성 항목을 채점했는지 (2026-12-28) */
  meta: { model?: string; client?: string | null; rubric?: string; seconds?: number; voice?: boolean };
  warnings: string[];
  /** 'excel' 이면 엑셀 평가표 결과(version 2): 기본 100점 + 가감점, 아래 칸이 있음. 없으면 md 평가표(100점 환산) */
  format?: "excel" | "coaching";
  /** (리더십) 6개 영역 점수 */
  areas?: PandoraArea[];
  /** (리더십) 반올림 전 총점 */
  totalExact?: number;
  /** (리더십) 보복 암시·인격 비난 등 사람 검토가 필요한지 */
  humanReview?: { needed: boolean; reason: string };
  /** (리더십) 다음 면담 실천 행동 */
  nextActions?: string[];
  baseScore?: number;
  adjustTotal?: number;
  adjustments?: PandoraAdjustment[];
  satisfaction?: PandoraSatisfaction;
  /** 평가자가 원음·음성으로 확인해야 할 부분 */
  reviewNotes?: { item: string; note: string }[];
  /** 습관어 피드백 (무감점) */
  habitFeedback?: string;
}

/** 평가 결과에서 판도라 칸을 꺼냄 (기존 채점 결과면 null) */
export function getPandora(result: unknown): PandoraBlock | null {
  const p = (result as { pandora?: PandoraBlock } | null)?.pandora;
  return p && Array.isArray(p.items) ? p : null;
}

/** 판도라 결과의 '가장 보완할 평가표 항목' (기존 결과에는 없음) */
export function pandoraRecommendation(result: unknown): { item: string; reason: string } | null {
  const r = (result as { recommendation?: { item?: string; reason?: string } } | null)?.recommendation;
  return r?.item ? { item: r.item, reason: r.reason ?? "" } : null;
}
