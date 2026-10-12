/**
 * POST /api/artifacts/[artifactId]/preview
 *
 * PR-4B: 请求预览 artifact。
 *
 * 安全边界（用户规范 §F + §L）：
 * - Hermes RBAC + workspace + policy + approval gate
 * - 低风险内部 artifact：RBAC 通过即签发 grant
 * - 高敏感 HTML preview：要求审批
 * - quarantined/expired/failed/pending：禁止所有预览
 * - 签发一次性、短期限 AccessGrant，绑定 actor + artifact + workspace + action
 *
 * 返回：
 * - allowed=true → grant（grantId + expiresAt）
 * - allowed=false → denyReasonCode + denyMessage + requiresApproval?
 *
 * 归属：Hermes Control Kernel（策略决策 + grant 签发 + 审计）
 */
import { NextRequest, NextResponse } from "next/server"
import { buildWorkspaceContext } from "@/lib/workspace"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { requestPreview } from "@/lib/server/artifact-service"

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ artifactId: string }> },
) {
  const ctx = await buildWorkspaceContext(_request as unknown as Request)
  const { artifactId } = await params

  // 委托给 artifact-service 做策略决策 + 审计 + grant 签发
  // 内部已实现：workspace 隔离、状态检查、sensitivity 策略、RBAC、审计写入
  const result = await requestPreview({
    artifactId,
    workspaceId: ctx.workspaceId,
    actor: ctx.userId,
    traceId: _request.headers.get("x-trace-id") ?? undefined,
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
