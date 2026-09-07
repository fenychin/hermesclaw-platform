import React from "react";

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="bg-background text-foreground min-h-screen font-sans flex overflow-hidden selection:bg-brand/30 relative">
      {/* 左栏：品牌底图（lg+；object-cover 等比裁剪，不压扁不失真） */}
      <aside
        aria-hidden="true"
        className="hidden lg:block w-[42%] xl:w-[46%] max-w-[680px] shrink-0 relative overflow-hidden border-r border-border/50 bg-cover"
      >
        <img
          src="/auth-side-bg.jpg"
          alt=""
          className="w-full h-full object-cover"
        />
        {/* 在深色底图上合成纯白 ORRIX 字标（左下角） */}
        <div className="absolute left-10 xl:left-12 bottom-8 xl:bottom-10">
          <img
            src="/logos/orrix-full-white.png"
            alt="ORRIX"
            className="h-6 w-auto drop-shadow"
          />
        </div>
      </aside>

      {/* 右侧：表单区（保持原 360px 居中容器） */}
      <main className="flex-1 relative flex items-center justify-center">
        {/* 背景微弱装饰光效 */}
        <div className="absolute inset-0 bg-radial-gradient(circle at 50% 50%, color-mix(in srgb, var(--brand) 5%, transparent), transparent 60%) pointer-events-none" />
        <div className="w-full max-w-[360px] relative z-10 px-6 py-8">
          {children}
        </div>
      </main>
    </div>
  );
}
