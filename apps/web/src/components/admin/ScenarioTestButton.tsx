/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 목록 줄마다 있는 '테스트' 버튼. 수강생과 똑같은 브리핑 화면(관리자 테스트)으로 갑니다.
 * 언제: 관리자 → 시나리오 목록의 마지막 단계(표).
 * 리뷰 포인트: (2026-12-28) 예전에는 누르면 바로 통화가 시작됐는데, 이제 브리핑 화면 → 시작 → 15초 브리핑 → 연결 순서입니다.
 * =====================
 */
import { LinkButton } from "@/components/ui";

export function ScenarioTestButton({ scenarioId }: { scenarioId: string }) {
  return (
    <LinkButton href={`/admin/scenarios/${scenarioId}/test`} variant="secondary" className="px-2.5 py-1.5">
      테스트
    </LinkButton>
  );
}
