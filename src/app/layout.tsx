import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Wettrust 업무관리 시스템",
  description: "Wettrust 통합 SCM · 생산 · 구매 · 매입마감 · 물류 · 품질 · 문서 관리 시스템",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko" suppressHydrationWarning>
      <body className="min-h-screen" suppressHydrationWarning>
        {children}
      </body>
    </html>
  );
}
