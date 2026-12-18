/**
 * ===== 쉬운 설명 =====
 * 무엇: 판도라가 채점한 리포트의 윗부분. ① 등급·점수(100점 환산 크게, 원점수 작게) ② 고객사 평가표 항목별 점수
 *     ③ 고객 감정 온도 그래프 + 감정이 크게 바뀐 지점(직전 상담사 말) + 감정 흐름으로 본 응대.
 *     잘한 점·개선할 점·빠뜨린 안내 등 아래 부분은 기존 리포트(ReportView)와 같은 칸을 그대로 씁니다.
 * 언제: 리포트 결과에 'pandora' 칸이 있을 때 (개인 연습·미리보기 상담을 판도라가 채점한 경우).
 * 리뷰 포인트: 음성 전용 항목(20점)은 '음성 분석 필요'로만 표시하고 점수에 넣지 않습니다. 총점은 글로 채점한 점수를 100점으로
 *         환산한 값입니다. 강사가 점수를 보정하면 보정 점수가 크게 보입니다.
 * =====================
 */
import { END_REASON_LABELS, emotionLabel, type EndReason, type MessageRow, type PandoraBlock } from "@inhub/shared";
import type { ReportData } from "@/lib/report";
import { Badge, Card, CardTitle } from "@/components/ui";
import { PandoraTemperature } from "./Charts";

const GRADE_TONE = { S: "violet", A: "blue", B: "green", C: "amber", D: "rose" } as const;

function scoreTone(score: number | null, max: number) {
  if (score == null) return "text-slate-400";
  const r = score / max;
  return r >= 0.99 ? "text-emerald-600" : r >= 0.5 ? "text-amber-600" : "text-rose-600";
}

export function PandoraHeader({
  r,
  pd,
  score,
  overridden,
  staffView,
  anonymize,
}: {
  r: ReportData;
  pd: PandoraBlock;
  score: number;
  overridden: boolean;
  staffView?: boolean;
  anonymize?: boolean;
}) {
  const res = r.evaluation!.result;
  const duration = r.session.ended_at
    ? Math.round((new Date(r.session.ended_at).getTime() - new Date(r.session.started_at).getTime()) / 1000)
    : null;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-6">
        <div className="text-center">
          <div className={`text-5xl font-black ${score >= 80 ? "text-brand-600" : score >= 60 ? "text-amber-600" : "text-rose-600"}`}>
            {res.grade}
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {Math.round(score)}
            <span className="text-sm font-normal text-slate-500">점{overridden && " (강사 보정)"}</span>
          </div>
          <div className="text-xs tabular-nums text-slate-400">
            원점수 {pd.textScore} / {pd.textMax}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap gap-1.5">
            <Badge tone={GRADE_TONE[res.grade]}>{r.content.title}</Badge>
            <Badge>{r.session.mode === "voice" ? "음성" : "텍스트"}</Badge>
            {r.session.end_reason && <Badge>{END_REASON_LABELS[r.session.end_reason as EndReason] ?? r.session.end_reason}</Badge>}
            {duration != null && <Badge>{Math.floor(duration / 60)}분 {duration % 60}초</Badge>}
            <Badge tone="violet">판도라 평가표 채점</Badge>
            {pd.meta.rubric && <Badge tone="violet">평가표: {pd.meta.rubric}</Badge>}
          </div>
          <p className="text-lg font-semibold leading-snug">{res.oneLineSummary}</p>
          <p className="mt-1 text-xs text-slate-500">
            평가표 {pd.items.length + pd.voiceItems.length}항목 중 대화 글로 채점한 {pd.items.filter((x) => !x.na).length}항목({pd.textMax}점)을 100점으로 환산했어요. 음성 전용{" "}
            {pd.voiceItems.length}항목은 음성 분석 단계에서 채점합니다.
          </p>
          {!anonymize && staffView && <p className="mt-1 text-sm text-slate-500">수강생: {r.learnerName}</p>}
        </div>
      </div>
    </Card>
  );
}

export function PandoraBody({ pd, messages }: { pd: PandoraBlock; messages: MessageRow[] }) {
  const bySeq = new Map(messages.map((m) => [m.seq, m]));
  const tps = pd.emotion.turningPoints;
  return (
    <>
      <Card>
        <CardTitle>평가표 항목별 점수</CardTitle>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                <th className="py-2 pr-3 font-medium">평가항목</th>
                <th className="w-24 py-2 pr-3 font-medium">점수</th>
                <th className="py-2 font-medium">이유</th>
              </tr>
            </thead>
            <tbody>
              {pd.items.map((x) => (
                <tr key={x.item} className="border-b border-slate-100 align-top">
                  <td className="py-2.5 pr-3">
                    <div className="font-medium">{x.item}</div>
                    <div className="text-xs text-slate-400">단계 {x.levels.join(" / ")}</div>
                  </td>
                  <td className="py-2.5 pr-3 tabular-nums">
                    {x.na ? (
                      <span className="text-slate-400">해당 없음</span>
                    ) : (
                      <>
                        <span className={`text-lg font-bold ${scoreTone(x.score, x.max)}`}>{x.score ?? "-"}</span>
                        <span className="text-xs text-slate-400"> / {x.max}</span>
                      </>
                    )}
                  </td>
                  <td className="py-2.5 text-slate-700">
                    {x.reason}
                    {x.evidenceSeqs.length > 0 && <span className="ml-1 text-xs text-slate-400">(근거 #{x.evidenceSeqs.join(", #")})</span>}
                  </td>
                </tr>
              ))}
              {pd.voiceItems.map((v) => (
                <tr key={v.item} className="border-b border-slate-100 text-slate-400">
                  <td className="py-2 pr-3">
                    <div>{v.item}</div>
                    <div className="text-xs">{v.max}점</div>
                  </td>
                  <td className="py-2 pr-3 text-xs">음성 분석 필요</td>
                  <td className="py-2 text-xs">목소리·발음·수신 속도·전화 끊는 시점은 대화 글로 판단할 수 없어 다음 단계에서 채점합니다.</td>
                </tr>
              ))}
              <tr>
                <td className="py-2.5 pr-3 font-semibold">합계</td>
                <td className="py-2.5 pr-3 tabular-nums font-semibold">
                  {pd.textScore} <span className="text-xs font-normal text-slate-400">/ {pd.textMax}</span>
                </td>
                <td className="py-2.5 text-xs text-slate-500">
                  100점 환산 {Math.round((pd.textScore / (pd.textMax || 1)) * 100)}점
                  {pd.items.some((x) => x.na) &&
                    ` · ${pd.items
                      .filter((x) => x.na)
                      .map((x) => x.item)
                      .join("·")}은(는) 해당 없음이라 빼고 환산`}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <CardTitle>고객 감정 흐름</CardTitle>
        <p className="mb-2 text-xs text-slate-500">
          고객 말마다 한국어 감정 모델({pd.emotion.models.join("·")})이 읽은 감정 온도예요. 위로 갈수록 화남, 아래로 갈수록 누그러짐.
          번호는 감정이 크게 바뀐 지점이에요.
        </p>
        <PandoraTemperature turns={pd.emotion.turns} turningSeqs={tps.map((t) => t.seq)} />
        {pd.emotionReview && (
          <div className="mt-4 rounded-lg bg-slate-50 px-4 py-3 text-sm">
            <p className="mb-1 text-xs font-semibold text-slate-500">감정 흐름 요약</p>
            {pd.emotionReview}
          </div>
        )}
        {tps.length > 0 && (
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {tps.map((t, i) => {
              const up = t.delta > 0;
              return (
                <div key={t.seq} className={`rounded-lg border-l-4 px-4 py-3 ${up ? "border-rose-400 bg-rose-50/60" : "border-emerald-400 bg-emerald-50/60"}`}>
                  <p className="text-sm font-semibold">
                    <span className="mr-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-amber-500 text-xs text-white">{i + 1}</span>
                    {up ? "▲ 감정이 나빠짐" : "▼ 감정이 누그러짐"}
                  </p>
                  {t.learnerSeq != null && (
                    <p className="mt-2 text-sm">
                      <span className="text-xs text-brand-600">상담사 #{t.learnerSeq}</span> {bySeq.get(t.learnerSeq)?.content ?? t.learnerText}
                    </p>
                  )}
                  <p className="mt-1 text-sm text-slate-600">
                    <span className="text-xs text-slate-500">고객 #{t.seq}</span> {bySeq.get(t.seq)?.content ?? t.customerText}
                  </p>
                  {t.reason && (
                    <p className="mt-2 border-t border-slate-200/70 pt-2 text-sm font-medium text-slate-700">→ {t.reason}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </>
  );
}

/** 대화 전문에서 고객 말 옆에 보여 줄 감정 (판도라 결과가 있으면 감정 모델 결과, 없으면 기존 감정 단계) */
export function customerEmotionLabel(pd: PandoraBlock | null, m: MessageRow): string | null {
  if (m.role !== "customer") return null;
  if (pd) return pd.emotion.turns.find((t) => t.seq === m.seq)?.groupLabel ?? null;
  return m.emotion != null ? emotionLabel(m.emotion) : null;
}
