import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "WETTRUST 부자재 소싱 — 매입 마감 대사 (F-14)",
  description: "ECOUNT 구매현황, 홈택스 매입 세금계산서, 내부 매입 명세 3자 대사 및 기안용 부자재 리스트 생성",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
