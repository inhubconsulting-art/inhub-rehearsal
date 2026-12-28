"use client";
/**
 * ===== 쉬운 설명 =====
 * 무엇: 상담 화면 오른쪽 정보 칸(브리핑·고객 정보)의 폭을 상담사가 직접 넓히고 줄일 수 있게 하는 부품(2026-12-28).
 *   칸 왼쪽 가장자리의 손잡이를 끌면 폭이 바뀝니다. 손잡이를 두 번 누르면 기본 폭으로 돌아갑니다.
 *   키보드로도 됩니다(손잡이에 초점을 두고 ← 넓히기, → 줄이기).
 * 언제: 상담(대화) 화면, 넓은 화면(태블릿·PC)에서만. 휴대폰에서는 지금처럼 숨겨집니다.
 * 리뷰 포인트: 정한 폭은 이 브라우저에 기억돼서 다음 상담에도 그대로입니다. 대화창이 너무 좁아지지 않게 최대 폭은 화면의 65%입니다.
 * =====================
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

const KEY = "inhub.sidePanelWidth";
const DEFAULT = 320;
const MIN = 260;
const maxWidth = () => Math.max(MIN, Math.round(window.innerWidth * 0.65));
const clamp = (w: number) => Math.min(maxWidth(), Math.max(MIN, Math.round(w)));

export function ResizableSidePanel({ children }: { children: ReactNode }) {
  const [width, setWidth] = useState(DEFAULT);
  const dragging = useRef(false);

  // 쉬운 설명: 이 브라우저에 저장해 둔 폭 불러오기 (저장이 막힌 브라우저면 기본 폭)
  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(KEY));
      if (saved) setWidth(clamp(saved));
    } catch {
      /* 저장소를 쓸 수 없으면 기본 폭 */
    }
  }, []);

  const save = useCallback((w: number) => {
    try {
      localStorage.setItem(KEY, String(w));
    } catch {
      /* 무시 */
    }
  }, []);

  const onPointerMove = useCallback((e: PointerEvent) => {
    if (!dragging.current) return;
    setWidth(clamp(window.innerWidth - e.clientX));
  }, []);
  const onPointerUp = useCallback(() => {
    if (!dragging.current) return;
    dragging.current = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    setWidth((w) => {
      save(w);
      return w;
    });
  }, [save]);

  useEffect(() => {
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [onPointerMove, onPointerUp]);

  return (
    <aside className="relative hidden shrink-0 border-l border-slate-200 bg-white md:block" style={{ width }}>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="정보 칸 폭 조절 (끌거나 ←/→ 키, 두 번 누르면 기본 폭)"
        aria-valuenow={width}
        aria-valuemin={MIN}
        tabIndex={0}
        title="끌어서 폭 조절 · 두 번 누르면 기본 폭"
        onPointerDown={(e) => {
          e.preventDefault();
          dragging.current = true;
          document.body.style.cursor = "col-resize";
          document.body.style.userSelect = "none";
        }}
        onDoubleClick={() => {
          setWidth(DEFAULT);
          save(DEFAULT);
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const next = clamp(width + (e.key === "ArrowLeft" ? 40 : -40));
          setWidth(next);
          save(next);
        }}
        className="group absolute inset-y-0 -left-1.5 z-10 flex w-3 cursor-col-resize items-center justify-center focus:outline-none"
      >
        <span className="h-12 w-1 rounded-full bg-slate-300 transition-colors group-hover:bg-brand-400 group-focus-visible:bg-brand-500" />
      </div>
      <div className="h-full space-y-5 overflow-y-auto p-4">{children}</div>
    </aside>
  );
}
