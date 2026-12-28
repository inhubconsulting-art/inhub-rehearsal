/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객사·부서 관리 API들이 같이 쓰는 검사 규칙과 오류 안내 문장.
 * 언제: /api/clients, /api/departments 저장·이름 변경·삭제할 때.
 * 리뷰 포인트: DB 오류 코드를 사람이 읽을 수 있는 안내로 바꿉니다
 *   (같은 이름 → '이미 있어요', 시나리오가 연결됨 → '숨기기를 쓰세요', 표가 없음 → 'SQL 실행 필요').
 * =====================
 */
import { z } from "zod";
import { HttpError } from "@/lib/auth";

export const NameSchema = z
  .string()
  .trim()
  .min(1, "이름을 적어 주세요.")
  .max(50, "이름은 50자까지 적을 수 있어요.")
  .refine((s) => !/[\r\n]/.test(s), "한 줄로 적어 주세요.");

/** Supabase 오류 → 화면 안내 */
export function taxonomyDbError(error: { code?: string; message?: string }, what: "고객사" | "부서"): HttpError {
  if (error.code === "23505") return new HttpError(409, `이미 있는 ${what} 이름이에요.`);
  if (error.code === "23503") return new HttpError(409, `이 ${what}에 연결된 시나리오가 있어서 지울 수 없어요. 대신 '숨기기'를 써 주세요.`);
  if (error.code === "42P01" || /relation .* does not exist|schema cache/i.test(error.message ?? "")) {
    return new HttpError(409, "DB 업데이트(SQL 실행)가 필요합니다. 20261228000000_scenario_taxonomy.sql 을 먼저 실행해 주세요.");
  }
  return new HttpError(500, "저장하지 못했습니다.");
}
