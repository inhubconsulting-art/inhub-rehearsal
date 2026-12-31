"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 화면이 바뀔 때마다 '누르고 나서 뜨기까지 몇 초' 걸렸는지 기록하는 보이지 않는 부품입니다(2026-12-31, lib/speedClient.ts).
 *   - 왼쪽 메뉴 등 링크를 누르면 자동으로 시간을 재기 시작합니다.
 *   - 로그인·연결하기·대화 종료 같은 버튼은 그 버튼 코드에서 speedMark() 로 시작합니다.
 *   - 주소를 직접 열거나 새로고침한 경우에는 '새로 열기' 로 서버 응답·화면 표시 시간을 남깁니다.
 *   '서버 응답' = 서버가 화면 내용을 보내 주기까지 걸린 시간(DB 왕복이 여기 들어감). 나머지는 내려받기·화면 그리기 시간입니다.
 * 언제: 모든 화면(app/layout.tsx 에 한 번 들어 있음). 실서비스에서는 아무 일도 하지 않습니다.
 * 리뷰 포인트: 건너뛰어도 됩니다.
 * =====================
 */
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { SPEED_CLIENT_ON, cleanPath, restoreSpeedMark, speedMark, speedReport, takeSpeedMark } from "@/lib/speedClient";

/** 가장 최근 '화면 내용 받기(RSC)' 요청의 서버 응답 시간(ms) */
function lastServerMs(since: number): number | null {
  const origin = performance.timeOrigin;
  const list = performance
    .getEntriesByType("resource")
    .filter((e) => (e as PerformanceResourceTiming).name.includes("_rsc=") && origin + e.startTime >= since - 50) as PerformanceResourceTiming[];
  if (!list.length) return null;
  const e = list[list.length - 1];
  return Math.round((e.responseStart || e.responseEnd) - e.startTime);
}

export function SpeedReporter() {
  const pathname = usePathname();
  const first = useRef(true);

  // 링크를 누르면 시간 재기 시작 (왼쪽 메뉴·카드 링크 등)
  useEffect(() => {
    if (!SPEED_CLIENT_ON) return;
    const onClick = (ev: MouseEvent) => {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      const a = (ev.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.origin !== location.origin || a.pathname === location.pathname) return;
      speedMark(`이동 ${cleanPath(location.pathname)} → ${cleanPath(a.pathname)}`);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);

  // 화면이 바뀌면(또는 처음 열리면) 걸린 시간 기록
  useEffect(() => {
    if (!SPEED_CLIENT_ON) return;
    const mark = takeSpeedMark();
    const now = Date.now();
    if (mark && mark.from !== pathname) {
      const server = lastServerMs(mark.at);
      speedReport(`${mark.label} → ${cleanPath(pathname)} 화면 뜸:`, now - mark.at, server != null ? `서버 응답 ${server}ms` : undefined);
    } else if (mark) {
      // 같은 화면에 머무름(오류 등) — 기록을 다시 넣어 두어 다음 이동 때 잼
      restoreSpeedMark(mark);
    } else if (first.current) {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      if (nav) {
        speedReport(`새로 열기 ${cleanPath(pathname)}:`, Math.round(nav.domContentLoadedEventEnd || performance.now()), `서버 응답 ${Math.round(nav.responseStart)}ms`);
      }
    }
    first.current = false;
  }, [pathname]);

  return null;
}
