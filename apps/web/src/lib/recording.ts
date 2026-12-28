/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 상담 녹음(피치 분석용)의 서버 쪽 도우미(2026-12-28).
 *   - getRecordingSettings / saveRecordingSettings: 관리 화면 '녹음·음성 분석' 스위치 (관리자 테스트 / 연습하기 / 교육 차수)
 *   - recordingOn: 이번에 만드는 상담을 녹음할지
 *   - markRecordAudio: 상담에 '녹음함' 표시
 *   - recordingPath: 보관함 안의 파일 위치 ({상담 id}/learner-0001.webm 등)
 * 언제: 상담 시작 API, 브리핑 화면(평소 목소리 3문장을 필수로 할지), 녹음 조각 올리기 API, 관리 화면.
 * 리뷰 포인트:
 *  - STUDENT_RECORDING_READY 가 false 인 동안은 연습하기·교육 차수 스위치를 켤 수 없습니다(동의 문구·개인정보 처리방침이
 *    "녹음 원본은 저장하지 않습니다"라서). 문구를 바꾼 뒤 true 로 바꿉니다.
 *  - DB 업데이트(SQL 실행) 전이면 모든 스위치를 꺼진 것으로 봅니다 → 지금처럼 녹음 없이 동작.
 * =====================
 */
import "server-only";
import { adminClient } from "@/lib/supabase/admin";

/** 수강생 녹음을 켜도 되는지 (동의 문구·개인정보 처리방침을 바꾼 뒤 true) */
export const STUDENT_RECORDING_READY = false;

export const RECORDING_BUCKET = "recordings";

export type RecordingScope = "preview" | "practice" | "cohort";
export interface RecordingSettings {
  /** DB 업데이트 전이면 false */
  ok: boolean;
  preview: boolean;
  practice: boolean;
  cohort: boolean;
}

export async function getRecordingSettings(): Promise<RecordingSettings> {
  const { data, error } = await adminClient().from("app_settings").select("value").eq("key", "recording").maybeSingle();
  if (error) return { ok: false, preview: false, practice: false, cohort: false };
  const v = ((data as { value: Partial<RecordingSettings> } | null)?.value ?? {}) as Partial<RecordingSettings>;
  return {
    ok: true,
    preview: v.preview ?? true,
    practice: STUDENT_RECORDING_READY && Boolean(v.practice),
    cohort: STUDENT_RECORDING_READY && Boolean(v.cohort),
  };
}

export async function saveRecordingSettings(v: Omit<RecordingSettings, "ok">, userId: string): Promise<void> {
  const { error } = await adminClient()
    .from("app_settings")
    .upsert({ key: "recording", value: v, updated_at: new Date().toISOString(), updated_by: userId });
  if (error) throw error;
}

/** 이번에 만드는 상담을 녹음할지 (음성 상담만) */
export async function recordingOn(scope: RecordingScope, mode: "text" | "voice"): Promise<boolean> {
  if (mode !== "voice") return false;
  const s = await getRecordingSettings();
  return s.ok && s[scope];
}

/** 상담에 '녹음함' 표시 (SQL 실행 전이면 조용히 건너뜀) */
export async function markRecordAudio(sessionId: string): Promise<void> {
  await adminClient().from("sessions").update({ record_audio: true }).eq("id", sessionId);
}

export type RecordingKind = "learner" | "customer" | "baseline";

/** 보관함 안의 파일 위치. 조각 번호는 4자리(정렬 순서 = 녹음 순서) */
export function recordingPath(sessionId: string, kind: RecordingKind, index: number, ext: string): string {
  return `${sessionId}/${kind}-${String(index).padStart(4, "0")}.${ext}`;
}
