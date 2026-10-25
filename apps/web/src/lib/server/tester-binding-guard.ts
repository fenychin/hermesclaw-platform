/**
 * TESTER workspace 请求级绑定守卫（2026-10-23 修复「已关闭/已过期仍可用」缺口）
 *
 * 三域归属：Hermes / Governance
 *
 * 背景：会话链路的登录闸门是 User.status=DISABLED（auth.ts jwt 回调），
 * binding 状态与 campaign 过期此前在任何请求路径上均不被校验 —— 已登录 tester
 * 的使用权不受任何影响。2026-10-23 保留账户要求后，本守卫升格为过期/撤销的
 * **主要阻断机制**：sweep 过期联动只撤绑定不禁账户（disableUser=false），
 * 正是本守卫让「使用权终止」对已登录 tester 立即生效，同时账户完整保留。
 * 本守卫作为最后防线：当前 workspace 为 TESTER 类型时，调用者必须持有
 * ACTIVE 状态的 TesterWorkspaceBinding。
 *
 * 策略：
 *   - workspace.kind 经 TTL 缓存解析；仅 kind=TESTER 触发绑定查询
 *     （管理员/用户 workspace 每请求零额外开销）；
 *   - binding 存在但非 ACTIVE → 403 fail-closed + RBAC_DENIED 审计；
 *   - binding 不存在 → fail-open 放行：兑换事务原子创建 workspace+member+
 *     binding，正常数据必有 binding；缺失属供给异常而非可利用通道，
 *     攻击向量「binding 存在但已被撤销」已被精确覆盖；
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
    if (!binding || binding.status === "ACTIVE") return null

    const path = new URL(request.url).pathname
    try {
      await writeAuditLog({
        actor: ctx.userId,
        action: "RBAC_DENIED",
        targetType: "TesterWorkspaceBinding",
        targetId: binding.bindingId,
        detail: `TESTER workspace 绑定非 ACTIVE（${binding.status}），拒绝访问`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          bindingStatus: binding.status,
          method: request.method,
          path,
        },
      })
    } catch {
      // 审计失败不阻断拒绝响应（与 RBAC 拒绝审计同风格）
    }
    logger.warn("[tester-binding-guard] 拦截非 ACTIVE 绑定访问", {
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
      bindingStatus: binding.status,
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
