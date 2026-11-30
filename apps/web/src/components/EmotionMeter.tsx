/**
 * ===== 쉬운 설명 =====
 * 무엇: 고객 감정을 5칸 막대로 보여주는 표시기. 감정 점수(0~100)가 있으면 '72점'처럼 함께 보여 줍니다.
 * 언제: 대화 화면(설정 시), 강사의 실시간 열람 화면.
 * 리뷰 포인트: 건너뛰어도 됩니다.
 * =====================
 */
import { EMOTION_LABELS, moodToStage } from "@inhub/shared";

const COLORS = ["bg-emerald-500", "bg-lime-500", "bg-amber-500", "bg-orange-500", "bg-rose-600"];

export function EmotionMeter({ level, score }: { level: number | null; score?: number | null }) {
  // 쉬운 설명: 점수가 있으면 점수로 단계를 다시 계산해 막대와 글자가 항상 일치하게 합니다.
  const l = typeof score === "number" ? moodToStage(score) : (level ?? 0);
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs text-slate-500">
        <span>고객 감정</span>
        <span className="font-medium text-slate-700">
          {EMOTION_LABELS[l]}
          {typeof score === "number" && <span className="ml-1 tabular-nums text-slate-500">{score}점</span>}
        </span>
      </div>
      <div className="flex gap-1">
        {EMOTION_LABELS.map((_, i) => (
          <div key={i} className={`h-2 flex-1 rounded ${i <= l ? COLORS[l] : "bg-slate-200"}`} />
        ))}
      </div>
    </div>
  );
}
