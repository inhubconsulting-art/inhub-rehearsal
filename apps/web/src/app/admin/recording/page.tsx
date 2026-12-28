/**
 * ===== 쉬운 설명 =====
 * 무엇: 관리 화면 '녹음·음성 분석'(2026-12-28). 어떤 음성 상담을 녹음할지 켜고 끕니다.
 * 언제: 관리자 메뉴 '관리 → 녹음·음성 분석'.
 * 리뷰 포인트: 녹음은 판도라의 피치 분석('음성과 전달력' 채점)과 관리자 다시 듣기에만 씁니다.
 *   처음에는 관리자 테스트만 켜져 있고, 수강생 쪽은 대표님 확인(동의 안내·열람 범위·보관 기간)과 문구 수정 뒤에 켭니다.
 * =====================
 */
import { requirePageUser } from "@/lib/auth";
import { AppShell } from "@/components/AppShell";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { RecordingSettingsForm } from "@/components/admin/RecordingSettingsForm";
import { getRecordingSettings, STUDENT_RECORDING_READY } from "@/lib/recording";

export default async function RecordingSettingsPage() {
  const u = await requirePageUser(["admin"]);
  const s = await getRecordingSettings();
  return (
    <AppShell user={u}>
      <PageHeader
        title="녹음·음성 분석"
        description="켜진 곳의 음성 상담은 시작 전에 평소 목소리 3문장을 읽고, 상담원·고객 목소리를 따로 녹음해요. 판도라가 이 녹음으로 '음성과 전달력'을 채점해요."
      />
      {!s.ok ? (
        <EmptyState title="녹음 설정 표가 아직 없어요.">Supabase SQL Editor에서 20261228020000_call_recording.sql 을 먼저 실행해 주세요.</EmptyState>
      ) : (
        <Card className="py-1">
          <RecordingSettingsForm initial={{ preview: s.preview, practice: s.practice, cohort: s.cohort }} studentReady={STUDENT_RECORDING_READY} />
        </Card>
      )}
      <div className="mt-4 space-y-1 text-sm text-slate-500">
        <p>· 녹음은 관리자만 리포트에서 다시 들을 수 있어요.</p>
        <p>· 바꾼 설정은 새로 시작하는 상담부터 적용돼요. 텍스트 채팅은 녹음하지 않아요.</p>
      </div>
    </AppShell>
  );
}
