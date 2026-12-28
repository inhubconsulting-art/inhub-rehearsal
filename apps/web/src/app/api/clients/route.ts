/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객사 추가(POST)와 고객사 순서 바꾸기(PUT).
 * 언제: 관리자 → 고객사·부서 화면, 또는 시나리오 편집 화면의 '+ 새 고객사 추가'.
 * 리뷰 포인트: 관리자만 쓸 수 있습니다. 새 고객사는 목록 맨 뒤에 붙습니다.
 * =====================
 */
import { z } from "zod";
import { apiError, audit, HttpError, requireApiUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { NameSchema, taxonomyDbError } from "@/lib/taxonomyApi";

export async function POST(req: Request) {
  try {
    const u = await requireApiUser(["admin"]);
    const b = z.object({ name: NameSchema }).safeParse(await req.json().catch(() => null));
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "입력값을 확인해 주세요.");
    const db = adminClient();
    const { data: last } = await db.from("clients").select("sort").order("sort", { ascending: false }).limit(1).maybeSingle();
    const sort = ((last as { sort: number } | null)?.sort ?? 0) + 1;
    const { data, error } = await db.from("clients").insert({ name: b.data.name, sort }).select("*").single();
    if (error) throw taxonomyDbError(error, "고객사");
    await audit(u.id, "client_add", (data as { id: string }).id, { name: b.data.name });
    return Response.json({ client: data });
  } catch (e) {
    return apiError(e);
  }
}

/** 순서 바꾸기: 받은 id 순서대로 sort 를 1, 2, 3… 으로 다시 매김 */
export async function PUT(req: Request) {
  try {
    const u = await requireApiUser(["admin"]);
    const b = z.object({ order: z.array(z.string().uuid()).min(1).max(500) }).safeParse(await req.json().catch(() => null));
    if (!b.success) throw new HttpError(400, "순서 값이 올바르지 않습니다.");
    const db = adminClient();
    for (const [i, id] of b.data.order.entries()) {
      const { error } = await db.from("clients").update({ sort: i + 1 }).eq("id", id);
      if (error) throw taxonomyDbError(error, "고객사");
    }
    await audit(u.id, "client_reorder", undefined, { count: b.data.order.length });
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
