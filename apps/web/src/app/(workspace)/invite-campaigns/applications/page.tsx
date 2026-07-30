import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import WaitlistApplicationsClient from "./page-client"

/**
 * /invite-campaigns/applications
 *
 * 三域归属：Hermes / Governance（管理员视图）
 *
 * 服务端守卫：
 *   1. 未登录 → 跳转 /login
 *   2. 非 ADMIN → 跳转 /invite-campaigns（普通用户不应访问审批页）
 */
export default async function WaitlistApplicationsPage() {
  const session = await auth()
  if (!session?.user?.id) {
    redirect("/login?callbackUrl=/invite-campaigns/applications")
  }

  // 检查是否为 ADMIN（user.role 或 WorkspaceMember.role）
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true },
  })

  const isAdmin = user?.role === "admin" || user?.role === "ADMIN" || (session.user.role === "ADMIN" || session.user.role === "admin")
  if (!isAdmin) {
    redirect("/invite-campaigns")
  }

  return <WaitlistApplicationsClient />
}
