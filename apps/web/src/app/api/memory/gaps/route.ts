/**
 * GET /api/memory/gaps — 获取知识缺口列表
 * POST /api/memory/gaps — 创建知识缺口（AI 引擎调用）
 * —— RBAC: GET=VIEWER, POST=MEMBER
 *
 * @deprecated P1-5 统一 API: 已收编到 /api/brain/memory/gaps(§8.2 /brain 主管道)。
 *             本端点保留向后兼容,新增调用请使用 /api/brain/memory/gaps。
 */
import { MemoryService } from "@/lib/server/memory-service";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { writeAuditLog } from "@/lib/server/audit";

const GAP_STATUSES = ["open", "filling", "filled", "dismissed"] as const;
type GapStatus = (typeof GAP_STATUSES)[number];

function parseGapStatus(raw: string | null): GapStatus | null {
  if (!raw) return null;
  return GAP_STATUSES.find((s) => s === raw) ?? null;
}

export const GET = withRBAC(async (req: Request, ctx) => {
  try {
    const { searchParams } = new URL(req.url);
    const workspaceId = ctx.workspaceId;
    const statusRaw = searchParams.get("status");
    const status = parseGapStatus(statusRaw);
    if (statusRaw && !status) {
      return ApiResponse.apiError("无效的 status 参数", 400);
    }
    const type = searchParams.get("type") || undefined;

    const gaps = await MemoryService.listKnowledgeGaps(workspaceId, status ?? undefined, type);

    const formatted = gaps.map((g) => ({
      ...g,
      affectedWorkflows: g.affectedWorkflows
        ? (typeof g.affectedWorkflows === "string"
            ? JSON.parse(g.affectedWorkflows as string)
            : g.affectedWorkflows)
        : [],
      createdAt: g.createdAt.toISOString(),
      updatedAt: g.updatedAt.toISOString(),
    }));

    return ApiResponse.ok({ gaps: formatted });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取知识缺口失败",
      500
    );
  }
}, "VIEWER");

export const POST = withRBAC(async (req: Request, ctx) => {
  try {
    const workspaceId = ctx.workspaceId;
    const body = await req.json();
    const actor = ctx.userId || "system";

    const gap = await MemoryService.createKnowledgeGap(workspaceId, {
      type: body.type || "missing_fact",
      title: body.title,
      description: body.description,
      impact: body.impact || "",
      affectedWorkflows: body.affectedWorkflows,
      suggestedSource: body.suggestedSource,
      priority: body.priority || "medium",
    });

    await writeAuditLog({
      actor,
      action: "knowledge_gap.created",
      targetType: "knowledge_gap",
      targetId: gap.id,
      detail: `[${gap.type}] ${gap.title}`,
      riskLevel: "low",
      workspaceId,
    }).catch(() => {});

    return ApiResponse.ok({ gap });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "创建知识缺口失败",
      500
    );
  }
}, "MEMBER");
