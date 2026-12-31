/**
 * ===== 쉬운 설명 =====
 * 무엇: '로딩이 왜 긴가'를 찾기 위한 서버 쪽 시계입니다(2026-12-31).
 *   서버가 DB(Supabase)에 한 번 물어볼 때마다 몇 ms 걸렸는지 한 줄씩 기록합니다.
 *     예) [속도] 서버@iad1 GET DB sessions 152ms
 *   @ 뒤는 서버가 돌아간 지역입니다(iad1 = 미국 워싱턴, icn1 = 서울, local = 노트북).
 * 언제: 테스트 주소(dev)·노트북에서 자동으로 켜집니다. 실서비스는 기본 꺼짐이고, 꼭 필요하면 Vercel 환경변수 SPEED_LOG=1 로 켭니다.
 *   기록은 Vercel → 프로젝트 → Logs 에서 '[속도]' 로 검색해 봅니다.
 * 리뷰 포인트:
 *  - 표 이름·걸린 시간만 남기고, 주소 뒤의 조건(누구의 어떤 기록인지)과 내용은 남기지 않습니다(개인정보 없음).
 *  - 문지기(middleware)에서도 쓰므로 server-only 를 붙이지 않았습니다(Node 전용 기능도 쓰지 않음).
 * =====================
 */

/** 이 서버에서 속도 기록을 남길지 */
export const SPEED_ON =
  process.env.SPEED_LOG === "1" || (process.env.SPEED_LOG !== "0" && process.env.VERCEL_ENV !== "production");

/** Supabase 주소 → 사람이 읽는 이름 (조건·값은 버림) */
function speedLabel(url: string): string {
  try {
    const p = new URL(url).pathname;
    if (p.startsWith("/auth/v1/user")) return "로그인 확인";
    if (p.startsWith("/auth/v1/")) return `로그인(${p.slice("/auth/v1/".length)})`;
    if (p.startsWith("/rest/v1/rpc/")) return `DB함수 ${p.slice("/rest/v1/rpc/".length)}`;
    if (p.startsWith("/rest/v1/")) return `DB ${p.slice("/rest/v1/".length)}`;
    if (p.startsWith("/storage/v1/")) return "파일 보관함";
    return new URL(url).host;
  } catch {
    return "?";
  }
}

/** Supabase 연결 도구에 끼워 넣는 '시계 달린 fetch'. where: 서버 / 문지기 */
export function speedFetch(where: string): typeof fetch {
  const tag = `${where}@${process.env.VERCEL_REGION ?? "local"}`;
  return async (input, init) => {
    if (!SPEED_ON) return fetch(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const t = Date.now();
    try {
      return await fetch(input, init);
    } finally {
      console.log(`[속도] ${tag} ${method} ${speedLabel(url)} ${Date.now() - t}ms`);
    }
  };
}
