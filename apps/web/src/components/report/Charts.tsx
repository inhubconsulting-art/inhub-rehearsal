"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 리포트의 역량 레이더 차트와 고객 감정 흐름 그래프, 판도라 감정 온도 그래프.
 * 언제: 리포트 화면.
 * 리뷰 포인트: 건너뛰어도 됩니다.
 * =====================
 */
import {
  CartesianGrid,
  Line,
  LineChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { EMOTION_LABELS, type PandoraEmotionTurn } from "@inhub/shared";

export function CompetencyRadar({ data }: { data: { label: string; score: number }[] }) {
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer>
        <RadarChart data={data} outerRadius="72%">
          <PolarGrid stroke="#e2e8f0" />
          <PolarAngleAxis dataKey="label" tick={{ fontSize: 12, fill: "#475569" }} />
          <PolarRadiusAxis domain={[0, 100]} tick={false} axisLine={false} />
          <Radar dataKey="score" stroke="#2f6fed" fill="#2f6fed" fillOpacity={0.25} isAnimationActive={false} />
          <Tooltip formatter={(v) => [`${v}점`, "점수"]} />
        </RadarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function EmotionFlow({ data }: { data: { seq: number; emotion: number }[] }) {
  if (data.length < 2) return <p className="text-sm text-slate-500">감정 변화를 그릴 만큼 대화가 길지 않았습니다.</p>;
  return (
    <div className="h-48 w-full">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ left: 8, right: 16, top: 8, bottom: 8 }}>
          <CartesianGrid stroke="#f1f5f9" />
          <XAxis dataKey="seq" tick={{ fontSize: 11 }} label={{ value: "발화 번호", position: "insideBottomRight", offset: -4, fontSize: 11 }} />
          <YAxis
            domain={[0, 4]}
            ticks={[0, 1, 2, 3, 4]}
            width={64}
            tick={{ fontSize: 11 }}
            tickFormatter={(v) => EMOTION_LABELS[Number(v)] ?? ""}
          />
          <Tooltip formatter={(v) => [EMOTION_LABELS[Number(v)] ?? "", "고객 감정"]} labelFormatter={(l) => `#${l}`} />
          <Line type="monotone" dataKey="emotion" stroke="#e11d48" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** 판도라 감정 온도 그래프: 위 = 화남, 0 = 평범, 아래 = 누그러짐. 전환점은 번호가 붙은 큰 점. */
export function PandoraTemperature({ turns, turningSeqs }: { turns: PandoraEmotionTurn[]; turningSeqs: number[] }) {
  if (turns.length < 2) return <p className="text-sm text-slate-500">감정 변화를 그릴 만큼 대화가 길지 않았습니다.</p>;
  const tpIndex = new Map(turningSeqs.map((s, i) => [s, i + 1]));
  const data = turns.map((t) => ({ seq: t.seq, temp: t.temp, label: t.groupLabel }));
  const yLabel = (v: number) => (v === 1 ? "화남" : v === 0 ? "평범" : v === -1 ? "누그러짐" : "");
  return (
    <div className="h-56 w-full">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ left: 8, right: 16, top: 12, bottom: 8 }}>
          <CartesianGrid stroke="#f1f5f9" vertical={false} />
          <XAxis dataKey="seq" tick={{ fontSize: 11 }} tickFormatter={(v) => `#${v}`} />
          <YAxis domain={[-1, 1]} ticks={[-1, 0, 1]} width={64} tick={{ fontSize: 11 }} tickFormatter={yLabel} />
          <ReferenceLine y={0} stroke="#94a3b8" strokeDasharray="4 4" />
          <Tooltip
            formatter={(v, _n, p) => [`${Number(v) > 0 ? "+" : ""}${Number(v).toFixed(2)} · ${(p.payload as { label: string }).label}`, "감정 온도"]}
            labelFormatter={(l) => `고객 #${l}`}
          />
          <Line
            type="monotone"
            dataKey="temp"
            stroke="#e11d48"
            strokeWidth={2}
            isAnimationActive={false}
            dot={(props: { cx?: number; cy?: number; payload?: { seq: number } }) => {
              const n = props.payload ? tpIndex.get(props.payload.seq) : undefined;
              const key = `d-${props.payload?.seq}`;
              if (props.cx == null || props.cy == null) return <g key={key} />;
              if (!n) return <circle key={key} cx={props.cx} cy={props.cy} r={3} fill="#e11d48" stroke="#fff" strokeWidth={2} />;
              return (
                <g key={key}>
                  <circle cx={props.cx} cy={props.cy} r={9} fill="#f59e0b" stroke="#fff" strokeWidth={2} />
                  <text x={props.cx} y={props.cy + 4} textAnchor="middle" fontSize={11} fontWeight={700} fill="#fff">
                    {n}
                  </text>
                </g>
              );
            }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
