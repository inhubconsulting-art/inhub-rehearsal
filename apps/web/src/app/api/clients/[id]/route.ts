/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객사 이름 바꾸기·숨기기(PATCH)와 지우기(DELETE).
 * 언제: 관리자 → 고객사·부서 화면.
 * 리뷰 포인트: 이름을 바꾸면 연결된 시나리오 모두에 바로 반영됩니다(시나리오는 고객사 id 만 가지고 있음).
 *   시나리오가 연결된 고객사는 지울 수 없고(DB가 막음) '숨기기'만 됩니다. 지우면 그 고객사의 부서도 함께 지워집니다.
 * =====================
 */
import { z } from "zod";
import { apiError, audit, HttpError, requireApiUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { NameSchema, taxonomyDbError } from "@/lib/taxonomyApi";

const Patch = z.object({ name: NameSchema.optional(), hidden: z.boolean().optional() }).refine((v) => v.name !== undefined || v.hidden !== undefined);

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser(["admin"]);
    const b = Patch.safeParse(await req.json().catch(() => null));
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "입력값을 확인해 주세요.");
    const { data, error } = await adminClient().from("clients").update(b.data).eq("id", id).select("id").maybeSingle();
    if (error) throw taxonomyDbError(error, "고객사");
    if (!data) throw new HttpError(404, "고객사를 찾을 수 없습니다.");
    await audit(u.id, "client_update", id, b.data);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser(["admin"]);
    const db = adminClient();
    const { count } = await db.from("scenarios").select("id", { count: "exact", head: true }).eq("client_id", id);
    if ((count ?? 0) > 0) throw new HttpError(409, `이 고객사에 연결된 시나리오가 ${count}개 있어서 지울 수 없어요. 대신 '숨기기'를 써 주세요.`);
    const { error } = await db.from("clients").delete().eq("id", id);
    if (error) throw taxonomyDbError(error, "고객사");
    await audit(u.id, "client_delete", id);
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
