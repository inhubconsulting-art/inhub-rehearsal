/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객 감정을 5칸 막대로 보여주는 표시기. (2026-12-29) 리더십 시나리오면 '구성원 마음'(적극 참여~닫힘)으로 보여 줍니다.
 * 언제: 대화 화면(설정 시), 강사의 실시간 열람 화면.
 * 리뷰 포인트: 건너뛰어도 됩니다.
 * =====================
 */
import { emotionLabelsFor, roleTerms } from "@inhub/shared";

const COLORS = ["bg-emerald-500", "bg-lime-500", "bg-amber-500", "bg-orange-500", "bg-rose-600"];

export function EmotionMeter({ level, domain }: { level: number | null; domain?: "cs" | "leadership" }) {
  const l = level ?? 0;
  const labels = emotionLabelsFor(domain);
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs text-slate-500">
        <span>{roleTerms(domain).emotionTitle}</span>
        <span className="font-medium text-slate-700">{labels[l]}</span>
      </div>
      <div className="flex gap-1">
        {labels.map((_, i) => (
          <div key={i} className={`h-2 flex-1 rounded ${i <= l ? COLORS[l] : "bg-slate-200"}`} />
        ))}
      </div>
    </div>
  );
}
