/**
 * TESTER workspace 请求级绑定守卫（2026-10-23 修复「已关闭/已过期仍可用」缺口）
 *
 * 三域归属：Hermes / Governance
 *
 * 背景：会话链路的登录闸门是 User.status=DISABLED（auth.ts jwt 回调），
 * binding 状态与 campaign 过期此前在任何请求路径上均不被校验 —— 已登录 tester
 * 的使用权不受任何影响。2026-10-23 本守卫首次引入；2026-11-05 治理修订
 * 「过期即禁登录」（sweep 过期联动改传 disableUser=true，账户数据保留、
 * resume/重开可恢复）后，登录闸门重新成为主阻断，本守卫退回请求级最后防线。
 *
 * 策略：
 *   - workspace.kind 经 TTL 缓存解析；仅 kind=TESTER 触发绑定查询
 *     （管理员/用户 workspace 每请求零额外开销）；
 *   - binding 存在且 ACTIVE → 放行；存在但非 ACTIVE → 403 fail-closed +
 *     RBAC_DENIED 审计；
 *   - binding 不存在 → 2026-11-05 起改为**条件放行 + fail-closed 兜底**：
 *     waitlist 审批流创建的 TESTER ws（campaign.workspaceId 即用户 ws）天然
 *     无 binding 行，属常态数据而非供给异常 —— 仅当该 ws 直接挂着 ACTIVE 且
 *     未过期的 campaign（受邀窗口内）才放行；否则一律 403（历史事实证明
 *     「TESTER ws 无 binding」可长期存在且等同使用权应终止，fail-open 会让
 *     过期/历史账户永久绕过本守卫）；
 *   - 守卫自身异常 fail-open（登录闸门 User.status=DISABLED 在 auth 层
 *     fail-closed，DB 异常时会话已先行失效）。
 */

import { prisma } from "@/lib/prisma"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog } from "@/lib/server/audit"
import { logger } from "@/lib/logger"

/** Workspace.kind TTL 缓存（kind 由兑换/建库时写入后不变，TTL 仅为防御性） */
const WORKSPACE_KIND_CACHE_TTL = 300_000
const workspaceKindCache = new Map<string, { kind: string; expiresAt: number }>()

async function resolveWorkspaceKind(workspaceId: string): Promise<string | null> {
  const cached = workspaceKindCache.get(workspaceId)
  if (cached && cached.expiresAt > Date.now()) return cached.kind
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { kind: true },
  })
  const kind = ws?.kind ?? null
  if (kind) {
    workspaceKindCache.set(workspaceId, {
      kind,
      expiresAt: Date.now() + WORKSPACE_KIND_CACHE_TTL,
    })
  }
  return kind
}

/**
 * 请求级 TESTER 绑定守卫。
 *
 * @returns null=放行；Response=403 拒绝响应
 */
export async function checkTesterBindingGuard(
  request: Request,
  ctx: WorkspaceContext,
): Promise<Response | null> {
  if (!ctx.userId) return null
  try {
    const kind = await resolveWorkspaceKind(ctx.workspaceId)
    if (kind !== "TESTER") return null
    const binding = await prisma.testerWorkspaceBinding.findFirst({
      where: { userId: ctx.userId, workspaceId: ctx.workspaceId },
      select: { bindingId: true, status: true },
    })
    if (binding && binding.status === "ACTIVE") return null

    // binding 缺失：仅 waitlist 形态（campaign.workspaceId 直接指向该 TESTER ws）
    // 且受邀窗口未过期时放行；其余一律 403 fail-closed（见文件头策略说明）
    if (!binding) {
      const activeCampaign = await prisma.inviteCampaign.findFirst({
        where: {
          workspaceId: ctx.workspaceId,
          status: "ACTIVE",
          expiresAt: { gt: new Date() },
        },
        select: { campaignId: true },
      })
      if (activeCampaign) return null
    }

    const path = new URL(request.url).pathname
    try {
      await writeAuditLog({
        actor: ctx.userId,
        action: "RBAC_DENIED",
        targetType: "TesterWorkspaceBinding",
        targetId: binding?.bindingId ?? ctx.workspaceId,
        detail: binding
          ? `TESTER workspace 绑定非 ACTIVE（${binding.status}），拒绝访问`
          : `TESTER workspace 无绑定且无 ACTIVE 未过期 campaign（waitlist 窗口外），拒绝访问`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          bindingStatus: binding?.status ?? "MISSING",
          method: request.method,
          path,
        },
      })
    } catch {
      // 审计失败不阻断拒绝响应（与 RBAC 拒绝审计同风格）
    }
    logger.warn("[tester-binding-guard] 拦截非 ACTIVE/缺失绑定访问", {
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
      bindingStatus: binding?.status ?? "MISSING",
      path,
    })
    return Response.json(
      {
        success: false,
        error: "TESTER_BINDING_INACTIVE",
        message: "该测试账户的使用权限已终止，如有疑问请联系管理员",
      },
      { status: 403 },
    )
  } catch (error) {
    logger.error("[tester-binding-guard] 守卫异常，fail-open 放行", {
      workspaceId: ctx.workspaceId,
      error: error instanceof Error ? error.message : "未知错误",
    })
    return null
  }
}
