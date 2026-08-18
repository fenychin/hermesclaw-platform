import { withRBAC } from "@/lib/server/api-handler"

/**
 * 审批角色上下文（4.4 团队协作审批角色分离）
 * 前端据此展示审批通道标识：
 *   - ADMIN/OWNER 可审批全部检查点
 *   - MEMBER 仅可审批本人提交的检查点（后端 decide 路由已强制，此处仅做前端可见性）
 */
export const GET = withRBAC(async (_req: Request, ctx: any) => {
  return Response.json({
    success: true,
    data: { userId: ctx.userId ?? null, role: ctx.role ?? "VIEWER" },
  })
}, "VIEWER")
