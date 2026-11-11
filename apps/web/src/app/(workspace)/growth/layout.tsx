import { auth } from "@/lib/auth";
import type { ReactNode } from "react";
import { Wrench } from "lucide-react";
import { safeAuth } from "@/lib/server/auth-safe";

/**
 * 营销工作室主板块路由守卫
 * —— 仅全局管理员（User.role === "admin"）可访问；
 *    其他用户（含工作空间 OWNER/MEMBER/VIEWER）一律显示「正在优化中敬请期待」锁定屏。
 * —— 侧边栏已对非管理员隐藏入口，此处为服务端兜底（拦截直接 URL / 历史链接访问）。
 */
export default async function GrowthLayout({ children }: { children: ReactNode }) {
  const session = await safeAuth();
  const isGlobalAdmin = session?.user?.role === "admin";

  if (!isGlobalAdmin) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 px-6 py-24 text-center">
        <div className="flex size-14 items-center justify-center rounded-lg border border-border bg-card">
          <Wrench className="size-6 text-muted-foreground" />
        </div>
        <h1 className="text-lg font-semibold">正在优化中，敬请期待</h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          营销工作室主板块正在升级优化中，暂未对当前账户开放。如有疑问请联系管理员。
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
