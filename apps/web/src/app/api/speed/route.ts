/**
 * ===== 쉬운 설명 =====
 * 무엇: 화면 쪽 시계(lib/speedClient.ts)가 잰 '사람이 기다린 시간'을 서버 로그(Vercel Logs)에 한 줄 남기는 창구입니다(2026-12-31).
 *   Vercel Logs 에서 '[속도-화면]' 으로 검색하면 서버 쪽 '[속도]' 줄과 함께 볼 수 있습니다.
 * 언제: 테스트 주소(dev)·노트북에서만. 실서비스(production)에서는 아무것도 남기지 않습니다.
 * 리뷰 포인트: DB에 쓰지 않고 로그 한 줄만 남깁니다. 글자는 300자로 자르고 줄바꿈을 없앱니다.
 * =====================
 */
import { SPEED_ON } from "@/lib/speed";

export async function POST(req: Request) {
  if (!SPEED_ON) return new Response(null, { status: 204 });
  const body = (await req.json().catch(() => ({}))) as { line?: unknown };
  if (typeof body.line === "string" && body.line) {
    console.log(`[속도-화면] ${body.line.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  return new Response(null, { status: 204 });
}
