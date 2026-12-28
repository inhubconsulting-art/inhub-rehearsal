/**
 * ===== 쉬운 설명 =====
 * 무엇: '내 멘트 고쳐 보기'에서 상담사가 고친 말을 저장하는 서버 창구(2026-12-28).
 * 언제: 고쳐 보기 화면의 '리포트 보기' 버튼.
 * 리뷰 포인트:
 *  - 본인의 끝난 상담만, 상담사(나) 말만 고칠 수 있습니다. 최소 1줄, 원래 말과 달라야 합니다.
 *  - 원래 대화(messages)와 채점 결과는 바꾸지 않고 session_rewrites 표에 따로 저장합니다.
 *  - 다시 보내면 같은 줄은 새 문장으로 바뀝니다.
 * =====================
 */
import { z } from "zod";
import { apiError, audit, HttpError, requireApiUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { getMessages, getOwnSession } from "@/lib/domain";

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

const Body = z.object({
  items: z
    .array(
      z.object({
        seq: z.number().int().min(1),
        text: z.string().trim().min(1, "고친 문장을 적어 주세요.").max(1000, "한 줄은 1000자까지 적을 수 있어요."),
      }),
    )
    .min(1, "최소 1줄은 고쳐 주세요.")
    .max(100),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser();
    const session = await getOwnSession(u, id);
    if (session.status === "active") throw new HttpError(409, "상담이 끝난 뒤에 고칠 수 있어요.");
    const b = Body.safeParse(await req.json().catch(() => null));
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "입력값을 확인해 주세요.");

    const messages = await getMessages(id);
    const rows = [];
    for (const it of b.data.items) {
      const m = messages.find((x) => x.seq === it.seq);
      if (!m || m.role !== "learner") throw new HttpError(400, "내가 한 말만 고칠 수 있어요.");
      if (norm(it.text) === norm(m.content)) continue; // 바뀌지 않은 줄은 건너뜀
      rows.push({ session_id: id, message_id: m.id, seq: m.seq, original: m.content, rewritten: it.text.trim() });
    }
    if (rows.length === 0) throw new HttpError(400, "원래 말과 다르게 최소 1줄은 고쳐 주세요.");

    const { error } = await adminClient().from("session_rewrites").upsert(rows, { onConflict: "message_id" });
    if (error) {
      if (error.code === "42P01" || /session_rewrites|schema cache/i.test(error.message)) {
        throw new HttpError(409, "DB 업데이트(SQL 실행)가 필요합니다. 20261228010000_session_rewrites.sql 을 먼저 실행해 주세요.");
      }
      throw error;
    }
    await audit(u.id, "session_rewrite", id, { lines: rows.length });
    return Response.json({ ok: true, saved: rows.length });
  } catch (e) {
    return apiError(e);
  }
}
