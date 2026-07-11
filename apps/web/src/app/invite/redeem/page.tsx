import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import RedeemClient from "./page-client"

/**
 * 邀约兑换页（公开页面，无需登录即可访问）
 *
 * 承接邮件中的兑换链接 /invite/redeem?token=xxx
 *
 * 流程：
 *   1. 未登录 → 展示登录/注册引导（保留 token 参数）
 *   2. 已登录 → 自动调用兑换 API
 *   3. 兑换成功 → 跳转到 /invite-onboarding
 *   4. 兑换失败 → 展示错误状态（token 过期/活动撤销/邮箱不匹配等）
 */
export default async function RedeemPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>
}) {
  const params = await searchParams
  const token = params.token

  if (!token) {
    return <RedeemClient token={null} error="NO_TOKEN" />
  }

  const session = await auth()
  if (!session?.user?.id) {
    return <RedeemClient token={token} error="AUTH_REQUIRED" />
  }

  return <RedeemClient token={token} error={null} />
}
