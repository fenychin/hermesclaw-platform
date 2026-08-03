import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Providers } from "./providers";
import { siteConfig } from "@/config/site";
import { BRAND } from "@/lib/branding";
import "./globals.css";
// Markdown 渲染增强：KaTeX 数学公式样式 + highlight.js 语法高亮深色主题
import "katex/dist/katex.min.css";
import "highlight.js/styles/github-dark.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** 根布局 Metadata：全站 SEO 与 OpenGraph 配置 */
export const metadata: Metadata = {
  // metadataBase：解析 OpenGraph / Twitter 图片的相对 URL 基准
  // 未设置时 Next.js 默认使用 http://localhost:3000，导致 HTTPS 页面出现混合内容（浏览器显示"不安全"）
  metadataBase: process.env.NEXT_PUBLIC_APP_URL
    ? new URL(process.env.NEXT_PUBLIC_APP_URL)
    : undefined,
  title: {
    default: `${siteConfig.name} — AI 数字员工工作台`,
    template: `%s | ${siteConfig.name}`,
  },
  description:
    "ORRIX：面向中小企业外贸行业的 AI 数字员工基础平台。ORRIX Core 规划记忆 + ORRIX Edge 执行，动态 Harness 自演化架构。",
  keywords: [
    "AI数字员工",
    "外贸AI",
    "智能体",
    "ORRIX",
    "Harness",
    "外贸工作台",
  ],
  authors: [{ name: `${BRAND.product} Team` }],
  creator: BRAND.product,
  robots: {
    // 工作台不需要被搜索引擎收录
    index: false,
    follow: false,
  },
  icons: {
    icon: "/favicon.ico",
    shortcut: "/favicon-16x16.png",
    apple: "/apple-touch-icon.png",
  },
  openGraph: {
    type: "website",
    locale: "zh_CN",
    url: process.env.NEXT_PUBLIC_APP_URL,
    siteName: siteConfig.name,
    title: `${siteConfig.name} — AI 数字员工工作台`,
    description: BRAND.taglineShort,
    images: [
      { url: "/og-image.png", width: 1200, height: 630, alt: BRAND.product },
    ],
  },
};

/** 根布局 Viewport：移动端视口与主题色 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0a0a0a",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // 全站强制深色：html 固定挂 dark class（暂不支持浅色切换）
    <html
      lang="zh-CN"
      className={`dark ${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="bg-background text-foreground min-h-full">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
