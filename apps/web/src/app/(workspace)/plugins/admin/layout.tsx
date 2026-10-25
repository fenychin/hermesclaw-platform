import { auth } from "@/lib/auth";
import type { ReactNode } from "react";
import { ShieldX } from "lucide-react";
import { safeAuth } from "@/lib/server/auth-safe";

/**
 * 插件市场管理路由守卫
 * —— 仅全局管理员（User.role === "admin"）可访问；非管理员显示锁定屏。
 * —— 侧边栏对非管理员不展示入口，此处为服务端兜底（拦截直接 URL / 历史链接访问）。
 */
export default async function PluginsAdminLayout({ children }: { children: ReactNode }) {
  const session = await safeAuth();
  const isGlobalAdmin = session?.user?.role === "admin";

  if (!isGlobalAdmin) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 px-6 py-24 text-center">
        <div className="flex size-14 items-center justify-center rounded-lg border border-border bg-card">
          <ShieldX className="size-6 text-muted-foreground" />
        </div>
        <h1 className="text-lg font-semibold">无访问权限</h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          插件市场管理（入驻审核、精选清单维护、已安装总览）仅对全局管理员开放。
          如有疑问请联系系统管理员。
        </p>
      </div>
    );
  }

  return <>{children}</>;
}