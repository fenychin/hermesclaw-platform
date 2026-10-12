/**
 * /api/connectors/[id]/leases — 连接器租约管理
 *
 * 三域归属：Hermes（租约授权）+ OpenClaw（租约执行）
 *
 * GET    — 获取当前活跃租约或租约历史（VIEWER）
 * POST   — 申请租约（ADMIN，需二次确认）
 * DELETE — 吊销所有活跃租约（ADMIN，需二次确认）
 *
 * M11.1 发现#3 治理字段（v0.2 契约）：
 *   - traceId：路由层生成（缺省时），写入 ConnectorLease.traceId 与 AuditLog.traceId
 *   - approvalSnapshotId：高风险场景创建 ApprovalCheckpoint 后回填
 *   - policySnapshotVersion：策略快照版本（缺省 "1.0.0"）
 */
import { withRBAC } from "@/lib/server/api-handler";
import type { WorkspaceContext } from "@/lib/workspace";
import type { RiskLevel } from "@orrix/agent-os/event-contracts";
import { ApiResponse } from "@/lib/server/api-response";
import {
  getActiveLease,
  listLeases,
  acquireLease,
  revokeAllLeases,
  releaseLease,
} from "@/lib/server/connectors";
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import { createApprovalCheckpoint } from "@/lib/server/approval";
import crypto from "crypto";

// 高风险阈值：maxRiskLevel 在这两个值时进入审批中流程
const HIGH_RISK_LEVELS = new Set(["high", "critical"]);

/** GET — 获取租约（?history=true 获取历史列表，默认返回当前活跃租约） */
export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  const workspaceId = ctx.workspaceId;

  const url = new URL(req.url);
  const segments = url.pathname.split("/");
  const id = segments[segments.indexOf("connectors") + 1];
  if (!id) return ApiResponse.apiError("缺少连接器 ID", 400);

  const history = url.searchParams.get("history") === "true";
  const limit = Math.min(
    Math.max(parseInt(url.searchParams.get("limit") || "10", 10) || 10, 1),
    50,
  );

  try {
    if (history) {
      const leases = await listLeases(workspaceId, id, limit);
      return ApiResponse.ok({ leases });
    }

    const activeLease = await getActiveLease(workspaceId, id);
    return ApiResponse.ok({ lease: activeLease });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取租约失败",
      500,
    );
  }
}, "VIEWER");

/** POST — 申请租约（需 ADMIN 权限，高风险连接器需 confirm=true） */
export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext & { actor?: string }) => {
  const workspaceId = ctx.workspaceId;
  const actor = ctx.actor || "system";

  const url = new URL(req.url);
  const segments = url.pathname.split("/");
  const id = segments[segments.indexOf("connectors") + 1];
  if (!id) return ApiResponse.apiError("缺少连接器 ID", 400);

  // 请求体解析：声明最小字段契约（字段均为可选，缺省值在解构处补齐），保留原透传语义
  let body: {
    taskId?: string
    runtimeId?: string
    scope?: string[]
    maxRiskLevel?: string
    ttlMinutes?: number
    confirm?: boolean
    traceId?: string
    approvalSnapshotId?: string
    policySnapshotVersion?: string
  };
  try {
    body = await req.json();
  } catch {
    return ApiResponse.apiError("请求体格式错误", 400);
  }

  const {
    taskId,
    runtimeId,
    scope = ["read"],
    maxRiskLevel = "medium",
    ttlMinutes = 60,
    confirm = false,
    // M11.1 新增治理字段（v0.2 契约）
    traceId: traceIdInput,
    approvalSnapshotId: approvalSnapshotIdInput,
    policySnapshotVersion = "1.0.0",
  } = body;

  // 统一 traceId：客户端未传则路由层生成（端到端可查）
  const traceId =
    typeof traceIdInput === "string" && traceIdInput.length > 0
      ? traceIdInput
      : `trace_${crypto.randomUUID()}`;

  // 高风险作用域需二次确认
  const hasWriteScope = (scope as string[]).some((s) =>
    ["write", "send", "create", "modify", "delete"].includes(s.toLowerCase()),
  );
  if (hasWriteScope && !confirm) {
    return ApiResponse.apiError(
      "申请写权限租约需要二次确认（设置 confirm: true）。租约将授予写操作权限。",
      400,
    );
  }

  // M11.1 高风险走审批联动：maxRiskLevel 为 high/critical 时创建 ApprovalCheckpoint
  // 租约先以 status=pending_approval 写入；审批通过后由 approval.ts 联动 update 为 active
  const isHighRisk = HIGH_RISK_LEVELS.has(maxRiskLevel);
  let resolvedApprovalSnapshotId: string | null = approvalSnapshotIdInput ?? null;
  let resolvedStatus: "active" | "pending_approval" = "active";

  if (isHighRisk) {
    try {
      const checkpoint = await createApprovalCheckpoint({
        workspaceId,
        taskId: taskId ?? undefined,
        triggerReason: maxRiskLevel === "critical" ? "risk.level.critical" : "risk.level.high",
        riskLevel: maxRiskLevel as RiskLevel,
        automationLevel: "L3",
        actionSummary: `ConnectorLease acquire for ${id} (scope=${(scope as string[]).join(",")}, ttl=${ttlMinutes}m)`,
        inputSnapshot: {
          connectorId: id,
          scope,
          ttlMinutes,
          runtimeId: runtimeId ?? undefined,
          traceId,
        },
        policySnapshotVersion,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        creator: actor,
      });
      resolvedApprovalSnapshotId = checkpoint.checkpointId;
      resolvedStatus = "pending_approval";
    } catch (approvalErr) {
      // 审批创建失败 → 写审计 + 返回 500（不允许无审批的高风险租约）
      await writeAuditLog({
        actor,
        action: "connector.lease.approval_failed",
        targetType: "Connector",
        targetId: id,
        workspaceId,
        riskLevel: "high",
        traceId,
        detail: `高风险租约审批创建失败：${approvalErr instanceof Error ? approvalErr.message : "未知错误"}`,
      });
      return ApiResponse.apiError(
        approvalErr instanceof Error ? approvalErr.message : "审批创建失败",
        500,
      );
    }
  }

  try {
    const lease = await acquireLease({
      workspaceId,
      connectorId: id,
      taskId: taskId || undefined,
      runtimeId: runtimeId || undefined,
      scope: scope as string[],
      maxRiskLevel: maxRiskLevel as string,
      ttlMinutes: ttlMinutes as number,
      traceId,
      approvalSnapshotId: resolvedApprovalSnapshotId ?? undefined,
      policySnapshotVersion,
      status: resolvedStatus,
    });

    // 审计日志（成功）— 写入 traceId 顶层字段
    const scopeStr = (scope as string[]).join(",");
    const ttlStr = `${ttlMinutes}min`;
    await writeAuditLog({
      action: "connector.lease.acquired",
      actor,
      targetId: id,
      targetType: "Connector",
      workspaceId,
      traceId,
      detail: `租约 ${lease.leaseId} 已颁发（作用域: ${scopeStr}，风险: ${maxRiskLevel}，TTL: ${ttlStr}，状态: ${resolvedStatus}）`,
      contextSnapshot: {
        leaseId: lease.leaseId,
        scope,
        maxRiskLevel,
        ttlMinutes,
        taskId: taskId || null,
        expiresAt: lease.expiresAt,
        approvalSnapshotId: resolvedApprovalSnapshotId,
        policySnapshotVersion,
      },
    });

    return ApiResponse.ok({ lease, auditTraceId: traceId });
  } catch (error) {
    // 审计日志（失败）— 仍带 traceId 以便查询失败链路
    await writeAuditLog({
      action: "connector.lease.acquired",
      actor,
      targetId: id,
      targetType: "Connector",
      workspaceId,
      traceId,
      detail: error instanceof Error ? error.message : "租约申请失败",
    });

    return ApiResponse.apiError(
      error instanceof Error ? error.message : "租约申请失败",
      500,
    );
  }
}, "ADMIN");

/** DELETE — 吊销所有活跃租约（需 ADMIN 权限 + confirm=true） */
export const DELETE = withRBAC(async (req: Request, ctx: WorkspaceContext & { actor?: string }) => {
  const workspaceId = ctx.workspaceId;
  const actor = ctx.actor || "system";

  const url = new URL(req.url);
  const segments = url.pathname.split("/");
  const id = segments[segments.indexOf("connectors") + 1];
  if (!id) return ApiResponse.apiError("缺少连接器 ID", 400);

  const confirm = url.searchParams.get("confirm") === "true";
  const leaseId = url.searchParams.get("leaseId"); // 吊销单个租约

  if (!confirm) {
    return ApiResponse.apiError(
      "吊销租约需要二次确认（?confirm=true）。此操作将立即终止连接器访问权限。",
      400,
    );
  }

  try {
    if (leaseId) {
      // 2026-08-10 安全加固：吊销单租约前先校验租约归属当前 workspace，
      // 防止 ADMIN 凭他租户的 leaseId 越权吊销他人租约。
      // 原实现直接 releaseLease(leaseId) 仅按 leaseId 查，无 workspace 校验。
      const owned = await prisma.connectorLease.findFirst({
        where: { leaseId, workspaceId },
        select: { leaseId: true },
      });
      if (!owned) {
        return ApiResponse.apiError("租约不存在或无权访问", 404);
      }

      // 吊销单个租约
      const lease = await releaseLease(leaseId);
      if (!lease) {
        return ApiResponse.apiError("租约不存在", 404);
      }

      await writeAuditLog({
        action: "connector.lease.revoked",
        actor,
        targetId: id,
        targetType: "Connector",
        workspaceId,
        traceId: lease.traceId ?? undefined,
        detail: `租约 ${leaseId} 已吊销`,
        contextSnapshot: { leaseId },
      });

      return ApiResponse.ok({ lease, message: "租约已吊销" });
    }

    // 吊销所有活跃租约
    const count = await revokeAllLeases(workspaceId, id);

    await writeAuditLog({
      action: "connector.lease.revoked",
      actor,
      targetId: id,
      targetType: "Connector",
      workspaceId,
      detail: `已吊销 ${count} 个活跃租约`,
    });

    return ApiResponse.ok({ revokedCount: count, message: `已吊销 ${count} 个活跃租约` });
  } catch (error) {
    await writeAuditLog({
      action: "connector.lease.revoked",
      actor,
      targetId: id,
      targetType: "Connector",
      workspaceId,
      detail: error instanceof Error ? error.message : "吊销租约失败",
    });

    return ApiResponse.apiError(
      error instanceof Error ? error.message : "吊销租约失败",
      500,
    );
  }
}, "ADMIN");
