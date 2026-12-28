/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 저장 때 함께 오는 '분야·고객사·부서' 값의 검사 규칙.
 * 언제: 시나리오 만들기·저장 API.
 * 리뷰 포인트: 고객사·부서는 비워 둘 수 있습니다(미분류).
 * =====================
 */
import { z } from "zod";
import { SCENARIO_CATEGORIES } from "@inhub/shared";

export const ClassificationSchema = z.object({
  category: z.enum(SCENARIO_CATEGORIES),
  clientId: z.string().uuid().nullable(),
  departmentId: z.string().uuid().nullable(),
});
