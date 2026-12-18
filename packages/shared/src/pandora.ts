/**
 * ===== 쉬운 설명 =====
 * 무엇: 판도라(노트북 평가 엔진)가 evaluations.result 안 'pandora' 칸에 넣는 결과의 모양.
 *     고객사 평가표 항목 점수, 음성 전용 항목, 한국어 감정 모델로 본 고객 감정 온도·전환점이 들어 있습니다.
 * 언제: 리포트 화면이 판도라 결과를 그릴 때. (판도라 쪽 코드: scripts/pandora/evaluate.py 의 web_result)
 * 리뷰 포인트: 판도라 결과는 기존 칸(oneLineSummary, goodPoints 등)도 함께 채워 저장하므로, 기존 화면은 그대로 동작합니다.
 *         'pandora' 칸이 없으면 기존 채점 결과입니다.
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
  reason: string;
  evidenceSeqs: number[];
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
  meta: { model?: string; client?: string | null; rubric?: string; seconds?: number };
  warnings: string[];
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
