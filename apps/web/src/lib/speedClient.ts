/**
 * ===== 쉬운 설명 =====
 * 무엇: '로딩이 왜 긴가'를 찾기 위한 화면 쪽 시계입니다(2026-12-31). 사람이 실제로 기다린 시간을 잽니다.
 *   - speedMark("대화 종료"): 버튼을 누른 순간을 적어 둡니다. 다음 화면이 뜨면 SpeedReporter 가 걸린 시간을 기록합니다.
 *   - speedReport("리포트 채점 기다림", 12300): 이미 잰 시간을 바로 기록합니다.
 *   기록은 브라우저 개발자 도구(F12 → Console)에 '[속도-화면]' 으로 찍히고, 서버(Vercel Logs)에도 같은 줄이 남습니다.
 * 언제: 테스트 주소(dev)·노트북에서만 켜집니다. 실서비스(production)는 꺼져 있습니다.
 * 리뷰 포인트: 화면 주소의 긴 번호(상담 id 등)는 ':id' 로 바꿔서 남깁니다. 이름·대화 내용은 남기지 않습니다.
 * =====================
 */

export const SPEED_CLIENT_ON = process.env.NEXT_PUBLIC_SPEED_LOG === "1" || process.env.NEXT_PUBLIC_VERCEL_ENV !== "production";

const KEY = "inhub_speed_mark";

export interface SpeedMark {
  label: string;
  from: string;
  at: number;
}

/** 주소의 긴 번호를 ':id' 로 */
export function cleanPath(path: string): string {
  return path.split("?")[0].replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id");
}

/** 버튼을 누른 순간 기록 (다음 화면이 뜨면 걸린 시간을 남김) */
export function speedMark(label: string) {
  if (!SPEED_CLIENT_ON || typeof window === "undefined") return;
  const m: SpeedMark = { label, from: location.pathname, at: Date.now() };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    // 저장이 막힌 브라우저면 그냥 건너뜀
  }
}

/** 꺼낸 기록을 그대로 다시 넣어 둠 (아직 다음 화면이 안 떴을 때) */
export function restoreSpeedMark(m: SpeedMark) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(m));
  } catch {
    // 무시
  }
}

/** 적어 둔 버튼 기록을 꺼냄 (한 번 꺼내면 지움) */
export function takeSpeedMark(): SpeedMark | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const m = JSON.parse(raw) as SpeedMark;
    // 2분이 넘은 기록은 버림 (누르고 다른 일을 한 경우)
    return Date.now() - m.at < 120_000 ? m : null;
  } catch {
    return null;
  }
}

/** 걸린 시간 한 줄 기록: 콘솔 + 서버 로그 */
export function speedReport(label: string, ms: number, detail?: string) {
  if (!SPEED_CLIENT_ON || typeof window === "undefined") return;
  const line = `${label} ${(ms / 1000).toFixed(2)}초${detail ? ` (${detail})` : ""}`;
  console.log(`[속도-화면] ${line}`);
  try {
    const body = JSON.stringify({ line: line.slice(0, 300) });
    if (!navigator.sendBeacon?.("/api/speed", new Blob([body], { type: "application/json" }))) {
      void fetch("/api/speed", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
    }
  } catch {
    // 기록 실패는 무시 (화면 동작에는 영향 없음)
  }
}
