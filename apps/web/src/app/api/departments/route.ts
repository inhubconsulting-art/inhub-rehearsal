/**
 * ===== 쉬운 설명 =====
 * 무엇: 부서 추가(POST)와 한 고객사 안의 부서 순서 바꾸기(PUT).
 * 언제: 관리자 → 고객사·부서 화면, 또는 시나리오 편집 화면의 '+ 새 부서 추가'.
 * 리뷰 포인트: 부서는 항상 어느 고객사 소속입니다. 같은 고객사 안에서는 이름이 겹칠 수 없습니다.
 * =====================
 */
import { z } from "zod";
import { apiError, audit, HttpError, requireApiUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { NameSchema, taxonomyDbError } from "@/lib/taxonomyApi";

export async function POST(req: Request) {
  try {
    const u = await requireApiUser(["admin"]);
    const b = z.object({ clientId: z.string().uuid(), name: NameSchema }).safeParse(await req.json().catch(() => null));
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "입력값을 확인해 주세요.");
    const db = adminClient();
    const { data: last } = await db
      .from("departments")
      .select("sort")
      .eq("client_id", b.data.clientId)
      .order("sort", { ascending: false })
      .limit(1)
      .maybeSingle();
    const sort = ((last as { sort: number } | null)?.sort ?? 0) + 1;
    const { data, error } = await db
      .from("departments")
      .insert({ client_id: b.data.clientId, name: b.data.name, sort })
      .select("*")
      .single();
    if (error) {
      if (error.code === "23503") throw new HttpError(404, "고객사를 찾을 수 없습니다.");
      throw taxonomyDbError(error, "부서");
    }
    await audit(u.id, "department_add", (data as { id: string }).id, { clientId: b.data.clientId, name: b.data.name });
    return Response.json({ department: data });
  } catch (e) {
    return apiError(e);
  }
}

/** 순서 바꾸기: 한 고객사의 부서 id 순서대로 sort 를 다시 매김 */
export async function PUT(req: Request) {
  try {
    const u = await requireApiUser(["admin"]);
    const b = z
      .object({ clientId: z.string().uuid(), order: z.array(z.string().uuid()).min(1).max(500) })
      .safeParse(await req.json().catch(() => null));
    if (!b.success) throw new HttpError(400, "순서 값이 올바르지 않습니다.");
    const db = adminClient();
    for (const [i, id] of b.data.order.entries()) {
      const { error } = await db.from("departments").update({ sort: i + 1 }).eq("id", id).eq("client_id", b.data.clientId);
      if (error) throw taxonomyDbError(error, "부서");
    }
    await audit(u.id, "department_reorder", b.data.clientId, { count: b.data.order.length });
    return Response.json({ ok: true });
  } catch (e) {
    return apiError(e);
  }
}
