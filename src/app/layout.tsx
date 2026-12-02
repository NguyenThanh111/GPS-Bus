import type { Metadata } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans, Public_Sans } from "next/font/google";
import "./globals.css";

const displayFont = Plus_Jakarta_Sans({
  subsets: ["latin", "vietnamese"],
  weight: ["600", "700", "800"],
  variable: "--font-display",
  display: "swap",
});

const sansFont = Public_Sans({
  subsets: ["latin", "vietnamese"],
  weight: ["400", "500", "600"],
  variable: "--font-sans",
  display: "swap",
});

const monoFont = JetBrains_Mono({
  subsets: ["latin", "vietnamese"],
  weight: ["500", "600"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "GPS-Bus — Bản đồ Tuyến & Mô phỏng F-BUS Thủ Đức",
  description:
    "Bản đồ giao thông thời gian thực và trung tâm mô phỏng đoàn xe buýt F-BUS tại TP. Thủ Đức.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="vi"
      className={`${displayFont.variable} ${sansFont.variable} ${monoFont.variable}`}
    >
      <body className="min-h-[100dvh] overflow-x-hidden bg-[var(--color-canvas)] font-sans text-[var(--color-fpt-navy)] antialiased">
        {children}
      </body>
    </html>
  );
}
