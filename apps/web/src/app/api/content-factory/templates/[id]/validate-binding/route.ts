/**
 * Template Binding Validate API —— POST（无副作用槽位绑定校验）
 *
 * Prompt 2（M2-A）E2E 输入：选择模板 → 绑定 Product（经 BrandKit）→ 缺失槽位提示。
 * - VIEWER 即可调用（只读报告）；不落库、不审计
 * - 返回 { template, product, brandKit, slots[], missingRequired[], missingOptional[], ready }
 * - 错误语义由服务层 AppException 决定：模板/Product/BrandKit 404、已归档 409、库内合同篡改 400
 */
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { validateTemplateBinding } from "@/lib/server/content-factory/template-service"

export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    const { id } = await params

    const rawBody = (await request.json().catch(() => null)) as { productId?: unknown } | null
    const productId = typeof rawBody?.productId === "string" ? rawBody.productId.trim() : ""
    if (!productId) {
      return errorResponse("productId 不能为空：槽位绑定校验必须指定 Product", 400)
    }

    const report = await validateTemplateBinding(ctx.workspaceId, id, productId)
    return successResponse(report)
  },
  "VIEWER",
)
