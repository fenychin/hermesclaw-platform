import { buildWorkspaceContext } from "@/lib/workspace";
import { requireRestrictedPageApiAccess } from "@/lib/server/restricted-page-access";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";

export const runtime = "nodejs";

/**
 * 诊断罗盘 V2 · 历史方案详情（独立诊断方案库 CRUD 的 R / U / D）
 *
 * GET    /api/diagnosis/proposals/[id]  全文 + 载荷快照（查阅 / 打印 PDF）
 * PATCH  /api/diagnosis/proposals/[id]  重命名（body: { title }）
 * DELETE /api/diagnosis/proposals/[id]  删除
 *
 * 全部按 workspaceId 隔离；跨 workspace 一律 404（防枚举）。
 */

interface RouteContext {
  params: Promise<{ id: string }>;
}

function workspaceIdToActor(_workspaceId: string): string {
  return "compass-workbench";
}

async function resolveContext(request: Request, ctx: RouteContext) {
  const workspace = await buildWorkspaceContext(request);
  const { id } = await ctx.params;
  return { workspaceId: workspace.workspaceId, id };
}

export async function GET(request: Request, ctx: RouteContext) {
  // 受限页面（销售工具机制）：仅白名单销售账户与全局管理员可用
  const denied = await requireRestrictedPageApiAccess(request);
  if (denied) return denied;

  try {
    const { workspaceId, id } = await resolveContext(request, ctx);
    const row = await prisma.compassProposal.findFirst({
      where: { id, workspaceId },
    });
    if (!row) {
      return Response.json({ error: "方案不存在或已删除" }, { status: 404 });
    }
    return Response.json({ proposal: row });
  } catch (err) {
    logger.warn("[compass/proposals] 历史方案详情查询失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ error: "历史方案查询失败" }, { status: 500 });
  }
}

export async function PATCH(request: Request, ctx: RouteContext) {
  // 受限页面（销售工具机制）：仅白名单销售账户与全局管理员可用
  const denied = await requireRestrictedPageApiAccess(request);
  if (denied) return denied;

  try {
    const { workspaceId, id } = await resolveContext(request, ctx);
    const body = (await request.json()) as { title?: unknown };
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > 200) {
      return Response.json({ error: "标题不能为空且不超过 200 字" }, { status: 400 });
    }

    // 先确认归属（跨 workspace 一律 404，防枚举）
    const existing = await prisma.compassProposal.findFirst({
      where: { id, workspaceId },
      select: { id: true },
    });
    if (!existing) {
      return Response.json({ error: "方案不存在或已删除" }, { status: 404 });
    }

    const updated = await prisma.compassProposal.update({
      where: { id },
      data: { title },
      select: { id: true, title: true },
    });
    void writeAuditLog({
      actor: workspaceIdToActor(workspaceId),
      action: AuditAction.COMPASS_PROPOSAL_RENAMED,
      targetType: "compassProposal",
      targetId: id,
      workspaceId,
      riskLevel: "low",
      detail: `方案重命名为：${title}`,
      contextSnapshot: { title },
    }).catch(() => undefined);
    return Response.json({ proposal: updated });
  } catch (err) {
    logger.warn("[compass/proposals] 方案重命名失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ error: "重命名失败" }, { status: 500 });
  }
}

export async function DELETE(request: Request, ctx: RouteContext) {
  // 受限页面（销售工具机制）：仅白名单销售账户与全局管理员可用
  const denied = await requireRestrictedPageApiAccess(request);
  if (denied) return denied;

  try {
    const { workspaceId, id } = await resolveContext(request, ctx);
    const existing = await prisma.compassProposal.findFirst({
      where: { id, workspaceId },
      select: { id: true },
    });
    if (!existing) {
      return Response.json({ error: "方案不存在或已删除" }, { status: 404 });
    }
    const deleted = await prisma.compassProposal.delete({
      where: { id },
      select: { title: true, country: true, packageMode: true },
    });
    void writeAuditLog({
      actor: workspaceIdToActor(workspaceId),
      action: AuditAction.COMPASS_PROPOSAL_DELETED,
      targetType: "compassProposal",
      targetId: id,
      workspaceId,
      riskLevel: "medium",
      detail: `方案已删除：${deleted.title}`,
      contextSnapshot: { country: deleted.country, packageMode: deleted.packageMode },
    }).catch(() => undefined);
    return Response.json({ deleted: true });
  } catch (err) {
    logger.warn("[compass/proposals] 方案删除失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return Response.json({ error: "删除失败" }, { status: 500 });
  }
}
