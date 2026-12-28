/**
 * ===== 쉬운 설명 =====
 * 무엇: 음성 상담 녹음 파일 창구(2026-12-28).
 *   - POST: 브라우저가 녹음 조각(10초마다)이나 평소 목소리 문장을 올릴 '서명된 업로드 주소'를 받아 감. 파일은 브라우저가 보관함에 직접 올림.
 *   - GET : (관리자만) 다시 듣기용으로 이 상담의 녹음 파일 목록과 잠깐 쓸 수 있는 주소를 돌려줌.
 * 언제: 녹음이 켜진 음성 상담(record_audio)에서 상담 시작 직후~끝날 때까지. 다시 듣기는 관리자 리포트 화면.
 * 리뷰 포인트:
 *  - 본인 상담이고 녹음 표시(record_audio)가 있을 때만 올릴 수 있습니다. 끝난 상담에도 마지막 조각은 올릴 수 있게 둡니다.
 *  - 녹음 시작 시각(startedAt, 브라우저 시계)을 처음 한 번 기록합니다 → 판도라가 대화 줄과 시간을 맞출 때 씀.
 *  - 다시 듣기 주소는 10분 뒤 만료됩니다.
 * =====================
 */
import { z } from "zod";
import { apiError, HttpError, requireApiUser } from "@/lib/auth";
import { adminClient } from "@/lib/supabase/admin";
import { getOwnSession } from "@/lib/domain";
import { RECORDING_BUCKET, recordingPath } from "@/lib/recording";

const Body = z.object({
  kind: z.enum(["learner", "customer", "baseline"]),
  index: z.number().int().min(1).max(9999),
  ext: z.enum(["webm", "mp4", "ogg"]),
  mimeType: z.string().max(100),
  /** 녹음을 시작한 시각 (브라우저 시계, ms). 첫 조각에만 */
  startedAt: z.number().int().positive().optional(),
});

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const u = await requireApiUser();
    const session = await getOwnSession(u, id);
    const s = session as typeof session & { record_audio?: boolean; recording?: Record<string, unknown> | null };
    if (!s.record_audio) throw new HttpError(409, "녹음하지 않는 상담입니다.");
    const b = Body.safeParse(await req.json().catch(() => null));
    if (!b.success) throw new HttpError(400, "녹음 정보가 올바르지 않습니다.");
    const { kind, index, ext, mimeType, startedAt } = b.data;

    const db = adminClient();
    const path = recordingPath(id, kind, index, ext);
    const { data, error } = await db.storage.from(RECORDING_BUCKET).createSignedUploadUrl(path, { upsert: true });
    if (error || !data) throw new HttpError(409, "녹음 보관함을 쓸 수 없습니다. DB 업데이트(SQL 실행)가 필요할 수 있어요.");

    // 쉬운 설명: 녹음 정보 기록 (형식, 시작 시각, 평소 목소리 문장 여부). 이미 있는 값은 덮어쓰지 않음
    const prev = s.recording ?? {};
    const next: Record<string, unknown> = { ...prev, mimeType, ext };
    if (kind !== "baseline" && startedAt && !prev.startedAt) next.startedAt = startedAt;
    if (kind === "baseline") next.baseline = true;
    if (JSON.stringify(next) !== JSON.stringify(prev)) await db.from("sessions").update({ recording: next }).eq("id", id);

    return Response.json({ path, token: data.token });
  } catch (e) {
    return apiError(e);
  }
}

/** 관리자 다시 듣기: 녹음 파일 목록 + 10분짜리 주소 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    await requireApiUser(["admin"]);
    const store = adminClient().storage.from(RECORDING_BUCKET);
    const { data: files, error } = await store.list(id, { limit: 1000, sortBy: { column: "name", order: "asc" } });
    if (error) throw new HttpError(409, "녹음 보관함을 읽을 수 없습니다.");
    const names = (files ?? []).map((f) => f.name).filter((n) => /^(learner|customer|baseline)-\d{4}\./.test(n));
    if (names.length === 0) return Response.json({ learner: [], customer: [], baseline: [] });
    const { data: signed, error: e2 } = await store.createSignedUrls(
      names.map((n) => `${id}/${n}`),
      600,
    );
    if (e2) throw e2;
    const out: Record<"learner" | "customer" | "baseline", string[]> = { learner: [], customer: [], baseline: [] };
    names.forEach((n, i) => {
      const kind = n.split("-")[0] as keyof typeof out;
      const url = signed?.[i]?.signedUrl;
      if (url) out[kind].push(url);
    });
    return Response.json(out);
  } catch (e) {
    return apiError(e);
  }
}
