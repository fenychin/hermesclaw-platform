import { auth } from "@/lib/auth";
import type { ReactNode } from "react";
import { GrowthStudioNav } from "@/components/growth/growth-studio-nav";

/**
 * 营销工作室 · 底座核心板块
 *
 * 定位：ORRIX-OS 数据员工的主动获客核心，覆盖
 * 内容生产 → 分发 → 引流 → 复盘 → 监测 完整闭环。
 * 模板/品牌/渠道等资源由官方插件与行业包装配提供。
 *
 * 权限：登录用户（工作区 RBAC 由各 API 的 withRBAC 兜底）；未登录由中间件重定向。
 */
export default async function GrowthLayout({ children }: { children: ReactNode }) {
  const session = await auth();
  if (!session?.user) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 px-6 py-24 text-center">
        <h1 className="text-lg font-semibold">请先登录</h1>
        <p className="text-sm text-muted-foreground">登录后即可使用营销工作室的主动获客闭环。</p>
      </div>
    );
  }

  return (
    <>
      <GrowthStudioNav />
      {children}
    </>
  );
}
