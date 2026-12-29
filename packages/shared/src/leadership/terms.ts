/**
 * ===== 쉬운 설명 =====
 * 무엇: 화면에 쓰는 말을 분야(CS / 리더십)에 맞게 골라 주는 도우미입니다.
 *   CS: 상담원·고객·통화 / 리더십: 리더·구성원·면담
 * 언제: 연습 화면, 브리핑 카드, 감정 막대, 리포트에서 사람·대화 이름을 쓸 때.
 * 리뷰 포인트: CS 쪽 말은 지금 화면에 쓰던 말 그대로여야 합니다(바꾸면 CS 화면이 달라짐).
 * =====================
 */
import { EMOTION_LABELS, END_REASON_LABELS, type EndReason } from "../emotion";
import type { ScenarioCategory } from "../scenario";
import { LEADERSHIP_EMOTION_LABELS } from "./emotion";

export interface RoleTerms {
  /** 수강생 역할: 상담원 / 리더 */
  learner: string;
  /** AI 역할: 고객 / 구성원 */
  ai: string;
  /** 대화 이름: 통화 / 면담 */
  call: string;
  /** 감정 막대 제목: 고객 감정 / 구성원 마음 */
  emotionTitle: string;
}

const CS_TERMS: RoleTerms = { learner: "상담원", ai: "고객", call: "통화", emotionTitle: "고객 감정" };
const LEADERSHIP_TERMS: RoleTerms = { learner: "리더", ai: "구성원", call: "면담", emotionTitle: "구성원 마음" };

export function roleTerms(domain: ScenarioCategory | null | undefined): RoleTerms {
  return domain === "leadership" ? LEADERSHIP_TERMS : CS_TERMS;
}

/** 감정(마음) 단계 이름 목록 */
export function emotionLabelsFor(domain: ScenarioCategory | null | undefined): readonly string[] {
  return domain === "leadership" ? LEADERSHIP_EMOTION_LABELS : EMOTION_LABELS;
}

/** 감정(마음) 단계 숫자 → 이름 */
export function emotionLabelFor(domain: ScenarioCategory | null | undefined, level: number | null | undefined): string {
  if (level == null) return "-";
  const labels = emotionLabelsFor(domain);
  return labels[Math.max(0, Math.min(labels.length - 1, Math.round(level)))];
}

/** 종료 사유 이름 (리더십은 몇 개만 다르게) */
export function endReasonLabelFor(domain: ScenarioCategory | null | undefined, reason: EndReason): string {
  if (domain === "leadership") {
    if (reason === "resolved") return "면담 마무리";
    if (reason === "customer_left") return "구성원이 면담을 끝냄";
  }
  return END_REASON_LABELS[reason];
}
