import React from "react";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div
      className="bg-background text-foreground min-h-screen font-sans flex items-center justify-center overflow-hidden selection:bg-brand/30 relative"
    >
      {/* 背景微弱装饰光效 */}
      <div className="absolute inset-0 bg-radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--brand) 5%, transparent), transparent 60%) pointer-events-none" />

      {/* 表单容器 (固定宽 360px 居中) */}
      <div className="w-full max-w-[360px] relative z-10 px-6 py-8">
        {children}
      </div>
    </div>
  );
}
