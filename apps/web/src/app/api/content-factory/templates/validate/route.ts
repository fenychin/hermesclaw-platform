/**
 * Template Contract Validate API —— POST（无副作用合同校验）
 *
 * Prompt 2（M2-A）：校验缺失槽位提示（E2E 输入）。
 * - VIEWER 即可调用（表单实时提示）；不落库、不抛错、不审计
 * - 返回 { valid, issues[] }：issues 为可读错误清单（含槽位/渠道/policy 基线问题）
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { validateTemplateContract } from "@/lib/server/content-factory/template-service"

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const rawBody = await request.json().catch(() => null)
  if (!rawBody) return errorResponse("请求体无效", 400)

  const result = validateTemplateContract(rawBody?.contract ?? rawBody)
  return successResponse(result)
}, "VIEWER")
