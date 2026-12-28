/**
 * ===== 쉬운 설명 =====
 * 무엇: 관리 화면 '녹음·음성 분석' 스위치 저장 창구(2026-12-28).
 * 언제: 관리 → 녹음·음성 분석 화면에서 스위치를 바꿀 때.
 * 리뷰 포인트: 관리자만 바꿀 수 있습니다. 동의 문구·개인정보 처리방침을 바꾸기 전(STUDENT_RECORDING_READY=false)에는
 *   연습하기·교육 차수 녹음을 켤 수 없습니다. 바꾼 뒤 새로 시작하는 상담부터 적용됩니다.
 * =====================
 */
import { z } from "zod";
import { apiError, audit, HttpError, requireApiUser } from "@/lib/auth";
import { saveRecordingSettings, STUDENT_RECORDING_READY } from "@/lib/recording";

const Body = z.object({ preview: z.boolean(), practice: z.boolean(), cohort: z.boolean() });

export async function PUT(req: Request) {
  try {
    const u = await requireApiUser(["admin"]);
    const b = Body.safeParse(await req.json().catch(() => null));
    if (!b.success) throw new HttpError(400, "설정 값이 올바르지 않습니다.");
    if (!STUDENT_RECORDING_READY && (b.data.practice || b.data.cohort)) {
      throw new HttpError(409, "수강생 녹음은 동의 문구·개인정보 처리방침을 바꾼 뒤에 켤 수 있어요.");
    }
    try {
      await saveRecordingSettings(b.data, u.id);
    } catch {
      throw new HttpError(409, "DB 업데이트(SQL 실행)가 필요합니다. 20261228020000_call_recording.sql 을 먼저 실행해 주세요.");
    }
    await audit(u.id, "recording_settings", undefined, b.data);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
