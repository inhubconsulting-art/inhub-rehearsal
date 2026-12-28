/**
 * ===== 쉬운 설명 =====
 * 무엇: 새 시나리오를 저장하는 서버 창구(초안 상태로).
 * 언제: 편집기의 '만들기'.
 * 리뷰 포인트: (2026-12-28) 분야·고객사·부서(classification)도 함께 받아 시나리오 줄에 기록합니다. DB 업데이트 전이면 내용만 저장하고 안내 문장을 돌려줍니다.
 * =====================
 */
import { ScenarioContentSchema } from "@inhub/shared";
import { apiError, audit, HttpError, requireApiUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { ClassificationSchema } from "@/lib/classification";
import { saveClassification } from "@/lib/scenarioTree";

/** 시나리오 생성 (버전 1, 초안 상태) */
export async function POST(req: Request) {
  try {
    const u = await requireApiUser(["admin"]);
    const raw = await req.json();
    const parsed = ScenarioContentSchema.safeParse(raw);
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      throw new HttpError(400, `입력값 오류: ${i.path.join(".")} — ${i.message}`);
    }
    const c = parsed.data;
    const db = adminClient();
    const { data, error } = await db
      .from("scenarios")
      .insert({ title: c.title, industry: c.industry, type: c.type, difficulty: c.difficulty, status: "draft", current_version: 1 })
      .select("id")
      .single();
    if (error) throw error;
    const id = (data as { id: string }).id;
    const { error: e2 } = await db.from("scenario_versions").insert({ scenario_id: id, version: 1, content: c, created_by: u.id });
    if (e2) throw e2;
    const cls = ClassificationSchema.safeParse(raw?.classification);
    const warning = cls.success ? await saveClassification(id, cls.data) : null;
    await audit(u.id, "scenario_create", id);
    return Response.json({ id, warning });
  } catch (e) {
    return apiError(e);
  }
}
