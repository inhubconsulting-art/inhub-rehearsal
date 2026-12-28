/**
 * ===== 쉬운 설명 =====
 * 무엇: 시나리오 단계 이동 화면 조각. 위쪽 경로(예: 연습하기 › CS › ○○도시공사)와, 지금 단계의 카드(이름·시나리오 수)를 그립니다.
 * 언제: 관리자 '시나리오' 화면과 수강생 '연습하기' 화면.
 * 리뷰 포인트: 시나리오가 0개인 카드는 관리자 화면에서만 보이고(새 시나리오를 만들 수 있게), 누를 수는 있습니다.
 *         리더십은 아직 AI 팀원 역할이 준비 중이라 '준비 중' 안내가 붙습니다.
 * =====================
 */
import Link from "next/link";
import clsx from "clsx";
import type { Crumb, TreeOption } from "@/lib/scenarioTree";

export function TreeCrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="현재 위치" className="mb-4 flex flex-wrap items-center gap-1.5 text-sm text-slate-500">
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        return (
          <span key={c.href + i} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden>›</span>}
            {last ? (
              <span className="font-semibold text-slate-900" aria-current="page">
                {c.label}
              </span>
            ) : (
              <Link href={c.href} className="hover:text-brand-600 hover:underline">
                {c.label}
              </Link>
            )}
          </span>
        );
      })}
    </nav>
  );
}

export function TreeCards({ title, options, level }: { title: string; options: TreeOption[]; level: string }) {
  if (options.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center text-sm text-slate-500">
        아직 여기에 시나리오가 없어요.
      </div>
    );
  }
  return (
    <section>
      <h2 className="mb-3 text-sm font-semibold text-slate-500">{title}</h2>
      <div className={clsx("grid gap-3", level === "category" ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4")}>
        {options.map((o) => (
          <Link
            key={o.key}
            href={o.href}
            className={clsx(
              "flex flex-col gap-1 rounded-xl border bg-white transition-colors hover:border-brand-400 hover:bg-brand-50",
              level === "category" ? "p-6" : "p-4",
              o.count === 0 ? "border-dashed border-slate-300" : "border-slate-200",
            )}
          >
            <span className={clsx("font-bold text-slate-900", level === "category" ? "text-xl" : "text-base")}>
              {o.label}
              {o.hidden && <span className="ml-2 text-xs font-medium text-slate-400">숨김</span>}
            </span>
            <span className="text-sm text-slate-500">
              {o.count === 0 ? "시나리오 없음" : `시나리오 ${o.count}개`}
              {level === "category" && o.key === "leadership" && " · AI 팀원 역할 준비 중"}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}
