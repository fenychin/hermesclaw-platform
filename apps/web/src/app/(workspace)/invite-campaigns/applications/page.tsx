import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import WaitlistApplicationsClient from "./page-client"
import { safeAuth } from "@/lib/server/auth-safe";

/**
 * /invite-campaigns/applications
 *
 * 三域归属：Hermes / Governance（管理员视图）
 *
 * 服务端守卫：
 *   1. 未登录 → 跳转 /login
 *   2. 非全局管理员（User.role !== "admin"）→ 跳转 /invite-campaigns
 *      —— 修复（2026-08-10）：统一使用 User.role 全局角色判定，
 *         移除 session.user.role（来自 User.role 的旧冗余检查）。
 */
export default async function WaitlistApplicationsPage() {
  const session = await safeAuth()
  if (!session?.user?.id) {
    redirect("/login?callbackUrl=/invite-campaigns/applications")
  }

  // 全局管理员判定：User.role 是全局角色标记（默认 "member"，管理员 "admin"）
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true },
  })

  if (user?.role !== "admin") {
    redirect("/invite-campaigns")
  }

  return <WaitlistApplicationsClient />
}
