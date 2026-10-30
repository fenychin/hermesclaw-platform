import type { ReactNode } from "react";
import { ShieldX } from "lucide-react";
import { getRestrictedPageGate } from "@/lib/server/restricted-page-access";

/**
 * 诊断罗盘路由守卫（销售工具机制，受限页面注册表 #diagnosis）
 * —— 仅全局管理员与白名单销售账户（RESTRICTED_PAGE_ACCOUNTS_DIAGNOSIS）可访问；
 * —— 侧边栏对非授权账户不展示入口（(workspace)/layout.tsx → resolveHiddenNavRoutes），
 *    此处为服务端兜底（拦截直接 URL / 历史链接访问）。
 */
export default async function DiagnosisLayout({ children }: { children: ReactNode }) {
  const gate = await getRestrictedPageGate("/diagnosis");

  if (!gate.allowed) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 px-6 py-24 text-center">
        <div className="flex size-14 items-center justify-center rounded-lg border border-border bg-card">
          <ShieldX className="size-6 text-muted-foreground" />
        </div>
        <h1 className="text-lg font-semibold">无访问权限</h1>
        <p className="max-w-sm text-sm text-muted-foreground">
          诊断罗盘为内部销售工具，仅对指定销售账户开放，暂不对普通用户开放。
          如有疑问请联系系统管理员。
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
