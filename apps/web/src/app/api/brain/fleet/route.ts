/**
 * /api/brain/fleet — 智慧大脑 · 标准编队总览管道
 *
 * 三域归属：Hermes Control Kernel（§8.2 三域 Store 隔离管道，/brain 子页面专用）
 *
 * GET /api/brain/fleet：返回三套餐（4+X / 6+X / AI知识库）编队部署态
 *   + 最新诊断蓝图三态（问卷确认/行业推荐/待访谈）。
 * 编队定义文案（名称/描述/头像/技能）由前端直接 import lib/fleet/fleet-blueprint。
 *
 * 部署动作见 POST /api/brain/fleet/deploy。
 */
import { logger } from "@/lib/logger";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { getFleetOverview } from "@/lib/server/fleet-service";
import type { WorkspaceContext } from "@/lib/workspace";

export const runtime = "nodejs";

export const GET = withRBAC(async (_req: Request, ctx: WorkspaceContext) => {
  try {
    const overview = await getFleetOverview(ctx.workspaceId);
    return ApiResponse.ok(overview);
  } catch (err) {
    logger.error("[api/brain/fleet] 编队总览查询失败", {
      error: err instanceof Error ? err.message : String(err),
      workspaceId: ctx.workspaceId,
    });
    return ApiResponse.error("编队总览查询失败", 500);
  }
}, "VIEWER");
