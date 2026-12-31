/**
 * ===== 쉬운 설명 =====
 * 무엇: 모든 화면을 감싸는 틀(글꼴, 제목).
 * 언제: 모든 화면.
 * 리뷰 포인트: 브라우저 탭 제목 '인허브 리허설'을 바꾸려면 여기.
 * =====================
 */
import type { Metadata } from "next";
import "./globals.css";
import { SpeedReporter } from "@/components/SpeedReporter";

export const metadata: Metadata = {
  title: "인허브 리허설",
  description: "AI 고객과 함께하는 CS 응대 실습",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <link
          rel="stylesheet"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable.min.css"
        />
      </head>
      <body className="min-h-screen antialiased">
        {children}
        {/* 쉬운 설명(12/31): 화면이 뜨기까지 걸린 시간 기록 (테스트 주소에서만) */}
        <SpeedReporter />
      </body>
    </html>
  );
}
