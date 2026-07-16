/**
 * POST /api/artifacts/[artifactId]/download
 *
 * PR-4B: 请求下载 artifact。
 *
 * 安全边界（用户规范 §F + §L）：
 * - 下载与预览是不同动作：下载只产生 Hermes 授权的短期访问
 * - confidential/restricted artifact 下载：必须 ApprovalCheckpoint
 * - quarantined/expired/failed/pending：禁止所有下载
 * - 签发一次性、短期限 AccessGrant，绑定 actor + artifact + workspace + action
 * - 外部发送（邮件/HTTP/Drive）必须重新构成 TaskEnvelope，不在此路由处理
 *
 * 返回：
 * - allowed=true → grant（grantId + expiresAt）
 * - allowed=false → denyReasonCode + denyMessage + requiresApproval?
 *
 * 归属：Hermes Control Kernel（策略决策 + grant 签发 + 审计）
 */
import { NextRequest } from "next/server"
import { buildWorkspaceContext } from "@/lib/workspace"
import { successResponse } from "@/lib/api-utils"
import { requestDownload } from "@/lib/server/artifact-service"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ artifactId: string }> },
) {
  const ctx = await buildWorkspaceContext(request as unknown as Request)
  const { artifactId } = await params

  // 解析可选的 purpose 字段（下载用途说明）
  let purpose: string | undefined
  try {
    const body = await request.json()
    purpose = typeof body?.purpose === "string" ? body.purpose : undefined
  } catch {
    // body 为空或非 JSON，purpose 为 undefined
  }

  // 委托给 artifact-service 做策略决策 + 审计 + grant 签发
  // 内部已实现：workspace 隔离、状态检查、sensitivity 策略、RBAC、审批检查、审计写入
  const result = await requestDownload({
    artifactId,
    workspaceId: ctx.workspaceId,
    actor: ctx.userId,
    traceId: request.headers.get("x-trace-id") ?? undefined,
    purpose,
  })

  if (!result.allowed) {
    return successResponse(
      {
        allowed: false,
        denyReasonCode: result.denyReasonCode,
        denyMessage: result.denyMessage,
        requiresApproval: result.requiresApproval,
      },
      403,
    )
  }

  return successResponse({
    allowed: true,
    grant: result.grant
      ? {
          grantId: result.grant.grantId,
          action: result.grant.action,
          issuedAt: result.grant.issuedAt.toISOString(),
          expiresAt: result.grant.expiresAt.toISOString(),
        }
      : null,
  })
}
