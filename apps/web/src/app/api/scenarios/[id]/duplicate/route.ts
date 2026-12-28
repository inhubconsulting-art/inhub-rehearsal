/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 복제(새 초안).
 * 언제: 편집기의 '복제'.
 * 리뷰 포인트: 복사본도 원본과 같은 분야·고객사·부서로 들어갑니다(2026-12-28).
 * =====================
 */
import { apiError, audit, HttpError, requireApiUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { loadScenarioContent } from "@/lib/domain";

/** 시나리오 복제 (새 초안) */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser(["admin"]);
    const db = adminClient();
    const { data: s } = await db.from("scenarios").select("*").eq("id", id).maybeSingle();
    if (!s) throw new HttpError(404, "시나리오를 찾을 수 없습니다.");
    const content = await loadScenarioContent(id, (s as { current_version: number }).current_version);
    const copy = { ...content, title: `${content.title} (복사본)` };
    const { data, error } = await db
      .from("scenarios")
      .insert({ title: copy.title, industry: copy.industry, type: copy.type, difficulty: copy.difficulty, status: "draft", current_version: 1 })
      .select("id")
      .single();
    if (error) throw error;
    const newId = (data as { id: string }).id;
    await db.from("scenario_versions").insert({ scenario_id: newId, version: 1, content: copy, created_by: u.id });
    // 쉬운 설명: 원본의 분류를 그대로 복사 (분류 칸이 없는 DB면 건너뜀)
    const src = s as { category?: string; client_id?: string | null; department_id?: string | null };
    if (src.category !== undefined) {
      await db.from("scenarios").update({ category: src.category, client_id: src.client_id ?? null, department_id: src.department_id ?? null }).eq("id", newId);
    }
    await audit(u.id, "scenario_duplicate", newId, { from: id });
    return Response.json({ id: newId });
  } catch (e) {
    return apiError(e);
  }
}
