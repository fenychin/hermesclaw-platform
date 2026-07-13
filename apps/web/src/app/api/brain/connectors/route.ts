/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * GET/PATCH /api/brain/connectors — 智慧大脑连接器 MCP 页面 API
 *
 * 三域归属：OpenClaw Execution Runtime
 *
 * GET：返回富化后的连接器列表（含 successRate / failureRate / lastReceiptAt / requiredAutomationLevel / leaseStatus）
 * PATCH：连接器状态切换（激活/停用），内置连接器保护，含完整审计日志
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { createAuditEntry, updateAuditEntry, writeAuditLog } from "@/lib/server/audit";
import { getEnrichedConnectors, expireStaleLeases } from "@/lib/server/connectors";
import { getConnectorEvidenceBatch } from "@/lib/server/evidence-helpers";
import { resolveAutomationLevel, checkConnectorActivationGate } from "@/lib/server/connector-automation";

// 辅助函数，用于分组
function groupBy<T>(array: T[], keyFn: (item: T) => string): Record<string, T[]> {
  return array.reduce((result, item) => {
    const key = keyFn(item);
    if (!result[key]) {
      result[key] = [];
    }
    result[key].push(item);
    return result;
  }, {} as Record<string, T[]>);
}

/** 安全解析 JSON 字符串字段，失败时返回默认值 */
function parseJsonField<T>(raw: unknown, fallback: T): T {
  if (Array.isArray(raw)) return raw as unknown as T;
  if (typeof raw !== "string") return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as unknown as T) : fallback;
  } catch {
    return fallback;
  }
}

export const GET = withRBAC(async (req: Request, ctx: any) => {
  try {
    const workspaceId = ctx.workspaceId || "default";

    // §5.2 P0 修复（2026-07-13）：兜底清理当前 workspace 过期租约
    //   主调度走 /api/cron/expire-leases（每 5 分钟），此处处理偶尔跨周期的过期
    //   小写入 + workspace 范围，不会拖慢响应；若失败也不影响主返回
    void expireStaleLeases(workspaceId).catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[brain/connectors] 兜底清理过期租约失败", err);
    });

    // 使用富化后的连接器列表（含真实健康数据）
    const enriched = await getEnrichedConnectors(workspaceId);

    const evidenceBatch = await getConnectorEvidenceBatch(
      workspaceId,
      enriched.map((c) => c.id),
    );

    // 兼容旧数据：packId 为空时标记为系统级而非特定行业
    const formatted = enriched.map((c) => {
      const ev = evidenceBatch[c.id];
      return {
        ...c,
        packId: c.packId || "system",
        permissions: Array.isArray(c.permissions) ? c.permissions : parseJsonField<string[]>(c.permissions, []),
        usedByAgents: Array.isArray(c.usedByAgents) ? c.usedByAgents : parseJsonField<string[]>(c.usedByAgents, []),
        auditTraceId: ev?.auditTraceId ?? null,
        policySnapshotVersion: ev?.policySnapshotVersion ?? null,
      };
    });

    const hasSearchConnector = formatted.some(c => c.name.includes("Web 浏览器") || c.name.includes("搜索"));
    if (!hasSearchConnector) {
      formatted.unshift({
        id: 'conn-builtin-search',
        name: 'Web 浏览器搜索',
        description: '真实网络浏览器搜索，支持拉取最新网页数据与实时互联网搜索',
        status: 'active',
        category: 'api',
        source: 'builtin',
        permissions: ['search', 'read'],
        usedByAgents: [],
        requiredAutomationLevel: 'L1',
        authScope: 'readonly',
        packId: 'system',
      } as any);
    }

    const grouped = groupBy(formatted, (c) => c.category || "other");

    return ApiResponse.ok({
      connectors: formatted,
      grouped,
      totalCount: formatted.length,
    });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取连接器失败",
      500,
    );
  }
}, "VIEWER");

export const PATCH = withRBAC(async (req: Request, ctx: any) => {
  try {
    const workspaceId = ctx.workspaceId || "default";
    const body = await req.json();
    const { id, status, approvalCheckpointId } = body;

    if (!id || !status) {
      return ApiResponse.apiError("Missing id or status", 400);
    }

    // 系统内置连接器保护：不允许停用
    const existing = await prisma.connector.findUnique({
      where: { id, workspaceId },
      select: {
        source: true,
        status: true,
        name: true,
        category: true,
        requiredAutomationLevel: true,
      },
    });
    if (!existing) {
      return ApiResponse.apiError("连接器不存在", 404);
    }
    const isDeactivating = status !== "active" && status !== "connected";
    if (existing.source === "builtin" && isDeactivating) {
      return ApiResponse.apiError("系统内置连接器不可停用", 403);
    }

    // §5.2 高危门禁：L3/L4 激活必须经过审批 checkpoint
    const isActivating = status === "active" || status === "connected";
    if (isActivating) {
      const gate = await checkConnectorActivationGate({
        workspaceId,
        connectorId: id,
        connectorName: existing.name,
        category: existing.category,
        source: existing.source,
        dbAutomationLevel: existing.requiredAutomationLevel,
        approvalCheckpointId,
        actor: ctx.userId || "system",
      });
      if (!gate.ok) return gate.response;
    }

    // 二阶段审计：操作前 pending
    const auditResult = await createAuditEntry({
      actor: ctx.userId || "system",
      action:
        status === "active" || status === "connected"
          ? "connector.activate"
          : "connector.deactivate",
      targetType: "Connector",
      targetId: id,
      riskLevel: "medium",
      workspaceId,
      workflowRunId: undefined,
      contextSnapshot: { previousStatus: existing.status },
    });

    try {
      await prisma.connector.update({
        where: { id, workspaceId },
        data: { status },
      });

      await updateAuditEntry({
        auditId: auditResult.auditId,
        status: "success",
        detail: `Successfully updated connector ${id} to ${status}`,
      });

      return ApiResponse.ok({ success: true });
    } catch (e) {
      await updateAuditEntry({
        auditId: auditResult.auditId,
        status: "failed",
        detail: `Failed to update connector ${id}: ${e instanceof Error ? e.message : String(e)}`,
      });
      throw e;
    }
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "更新连接器失败",
      500,
    );
  }
}, "ADMIN");
