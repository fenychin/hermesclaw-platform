/**
 * Industry Pack Collection API —— GET（列表，浏览页 Pack 维度筛选供数）
 *
 * Prompt 2（M2-A 创意模板合同层）：
 * - 只读：返回 active 行（归档包不出现）；Pack 为系统行，MVP 不提供创建/编辑入口
 * - 模板行携带 industryPackId，前端经本接口映射 id ↔ name 展示与筛选
 * - 2026-10-07 收紧为仅全局管理员（营销工作室 /growth 未上线，Pack 名单暂不对普通用户曝光，
 *   与 /api/content-factory/templates GET 同款 requireGlobalAdmin 判定）
 */
import { successResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { listIndustryPacks } from "@/lib/server/content-factory/template-service"

export const GET = withRBAC(async (_request: Request, _ctx: WorkspaceContext) => {
  const rows = await listIndustryPacks()
  return successResponse(rows)
}, "ADMIN", { requireGlobalAdmin: true })
