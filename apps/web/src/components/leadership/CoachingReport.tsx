/**
 * ===== 쉬운 설명 =====
 * 무엇: 리더십(원온원 코칭) 리포트의 윗부분. ① 등급·점수(6개 영역 환산 100점) ② 영역별 점수 막대
 *     ③ 평가자 확인 필요(사람 검토·보류) ④ 영역으로 묶은 20개 항목 표(원점수 0~4, 행동 A~D 충족 ●/미충족 ○, 판정 이유)
 *     ⑤ 다음 면담 실천 행동.
 *     잘한 점·개선할 점·다음 연습 추천·대화 전문 등 아래 부분은 기존 리포트(ReportView)와 같은 칸을 그대로 씁니다.
 * 언제: 판도라가 리더십 평가표로 채점한 리포트(pandora.format === "coaching")를 볼 때.
 * 리뷰 포인트: 점수 공식은 대표님 엑셀 운영 기준 그대로입니다(영역 원점수 합 ÷ (평가 완료 항목 수 × 4) × 배점).
 *         해당없음은 3개 항목에만, 보류는 녹음·화자 정보가 필요해 글로 판단할 수 없는 경우에만 나옵니다.
 * =====================
 */
import { endReasonLabelFor, type EndReason, type PandoraBlock, type PandoraItem } from "@inhub/shared";
import type { ReportData } from "@/lib/report";
import { Badge, Card, CardTitle } from "@/components/ui";

const GRADE_TONE = { S: "violet", A: "blue", B: "green", C: "amber", D: "rose" } as const;

function ratioTone(r: number) {
  return r >= 0.99 ? "text-emerald-600" : r >= 0.5 ? "text-amber-600" : "text-rose-600";
}

export function CoachingReport({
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
  const areas = pd.areas ?? [];
  const notes = pd.reviewNotes ?? [];
  return (
    <>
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
            {pd.totalExact != null && <div className="text-xs tabular-nums text-slate-400">정확히 {pd.totalExact}점</div>}
          </div>
          <div className="min-w-0 flex-1">
            <div className="mb-1 flex flex-wrap gap-1.5">
              <Badge tone={GRADE_TONE[res.grade]}>{r.content.title}</Badge>
              <Badge>{r.session.mode === "voice" ? "음성" : "텍스트"}</Badge>
              {r.session.end_reason && <Badge>{endReasonLabelFor("leadership", r.session.end_reason as EndReason)}</Badge>}
              {duration != null && <Badge>{Math.floor(duration / 60)}분 {duration % 60}초</Badge>}
              <Badge tone="violet">판도라 리더십 채점</Badge>
              {pd.meta.rubric && <Badge tone="violet">평가표: {pd.meta.rubric}</Badge>}
            </div>
            <p className="text-lg font-semibold leading-snug">{res.oneLineSummary}</p>
            <p className="mt-1 text-xs text-slate-500">
              원온원 코칭 평가표 {pd.items.length}개 항목의 행동 A~D를 보고, 6개 영역 점수를 합쳐 100점으로 냈어요.
            </p>
            {!anonymize && staffView && <p className="mt-1 text-sm text-slate-500">수강생: {r.learnerName}</p>}
          </div>
        </div>
      </Card>

      <Card>
        <CardTitle>영역별 점수</CardTitle>
        <div className="space-y-2.5">
          {areas.map((a) => (
            <div key={a.name} className="grid grid-cols-[9rem_1fr_5.5rem] items-center gap-3 text-sm">
              <span className="font-medium">{a.name}</span>
              <div className="h-2.5 rounded bg-slate-100">
                <div className="h-2.5 rounded bg-brand-500" style={{ width: `${a.weight ? Math.min(100, (a.score / a.weight) * 100) : 0}%` }} />
              </div>
              <span className="text-right tabular-nums">
                <b className={ratioTone(a.weight ? a.score / a.weight : 0)}>{a.score}</b>
                <span className="text-xs text-slate-400"> / {a.weight}</span>
              </span>
            </div>
          ))}
        </div>
      </Card>

      {notes.length > 0 && (
        <Card>
          <CardTitle>평가자 확인 필요</CardTitle>
          <ul className="space-y-1.5 text-sm">
            {notes.map((n, i) => (
              <li key={i} className={n.item === "사람 검토" ? "rounded-md bg-rose-50 px-3 py-2 text-rose-800" : ""}>
                <b>{n.item}</b> · {n.note}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardTitle>항목별 판정</CardTitle>
        <p className="-mt-1 mb-3 text-xs text-slate-500">● 한 행동 · ○ 하지 않은 행동. 항목 점수는 한 행동 수(0~4)예요.</p>
        <div className="space-y-5">
          {areas.map((a) => (
            <div key={a.name}>
              <h4 className="mb-1 text-sm font-semibold text-slate-600">{a.name}</h4>
              <table className="w-full text-sm">
                <tbody>
                  {pd.items
                    .filter((x) => x.area === a.name)
                    .map((x) => (
                      <ItemRow key={x.item} x={x} />
                    ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      </Card>

      {(pd.nextActions ?? []).length > 0 && (
        <Card>
          <CardTitle>다음 면담 실천 행동</CardTitle>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {pd.nextActions!.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function ItemRow({ x }: { x: PandoraItem }) {
  return (
    <tr className="border-b border-slate-100 align-top">
      <td className="w-44 py-2.5 pr-3 font-medium">{x.item}</td>
      <td className="w-20 py-2.5 pr-3 tabular-nums">
        {x.na ? (
          <span className="text-slate-400">해당없음</span>
        ) : x.pending ? (
          <span className="font-medium text-amber-600">보류</span>
        ) : (
          <>
            <span className={`text-lg font-bold ${ratioTone((x.score ?? 0) / (x.max || 4))}`}>{x.score ?? "-"}</span>
            <span className="text-xs text-slate-400"> / {x.max}</span>
          </>
        )}
      </td>
      <td className="py-2.5 text-slate-700">
        {(x.behaviors ?? []).length > 0 && (
          <div className="mb-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
            {x.behaviors!.map((b) => (
              <span key={b.code} className={b.met ? "text-emerald-700" : "text-slate-400"} title={b.evidenceSeqs.length ? `근거 #${b.evidenceSeqs.join(", #")}` : undefined}>
                {b.met ? "●" : "○"} {b.code} {b.name}
              </span>
            ))}
          </div>
        )}
        {x.reason}
        {x.evidenceSeqs.length > 0 && <span className="ml-1 text-xs text-slate-400">(근거 #{x.evidenceSeqs.join(", #")})</span>}
      </td>
    </tr>
  );
}
