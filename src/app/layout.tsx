import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Our Little Health", template: "%s · Our Little Health" },
  description: "私人健康档案与睡眠记录。",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
