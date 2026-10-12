/**
 * 连接器自动化等级解析与高危审批门禁
 *
 * 三域归属：OpenClaw Execution Runtime（执行层风险判定）+ Hermes（治理契约）
 *
 * 职责：
 * 1. 统一解析 Connector.requiredAutomationLevel（DB 优先 + 启发式 fallback）
 * 2. 判定连接器激活/写入操作是否需要走审批门禁（CLAUDE.md §5.2 高危必须审批）
 * 3. 提供与 /api/connectors/[id]/leases 一致的「pending_approval」联动路径
 *
 * UIRR 决策（§16）：
 *   L3 OpenClaw 上游 — 已实现 high/critical 走 ApprovalCheckpoint（leases 端点）
 *   L5 既有 adapter — resolveAutomationLevel 与 createApprovalCheckpoint 均已存在
 *   结论：仅抽取 + 复用，不自研
 *
 * @module apps/web
 */

import { prisma } from "@/lib/prisma";
import { createApprovalCheckpoint } from "@/lib/server/approval";
import { writeAuditLog } from "@/lib/server/audit";
import { ApiResponse } from "@/lib/server/api-response";
import type { AutomationLevel } from "@orrix/agent-os/event-contracts";

// =====================================================================
// 自动化等级解析（与 lib/server/connectors.ts 保持一致，避免分裂）
// =====================================================================

/**
 * 等级推导规则（M11.2 #5 + §16.3.4 单一真相源）
 * 1. DB 字段 `connector.requiredAutomationLevel` 非默认值 → 以 DB 为准
 * 2. 否则按 category × source 启发式推导
 */
function inferRequiredAutomationLevel(
  category: string,
  source: string,
): AutomationLevel {
  if (source === "builtin" && (category === "email" || category === "api")) {
    return "L3";
  }
  if (
    category === "email" ||
    category === "api" ||
    category === "erp" ||
    category === "crm"
  ) {
    return "L2";
  }
  return "L1";
}

/** DB 优先 + 启发式 fallback（导出供其他模块复用） */
export function resolveAutomationLevel(
  dbValue: string | null | undefined,
  category: string,
  source: string,
): AutomationLevel {
  if (dbValue && ["L1", "L2", "L3", "L4"].includes(dbValue)) {
    return dbValue as AutomationLevel;
  }
  return inferRequiredAutomationLevel(category, source);
}

// =====================================================================
// 健康状态映射（统一 health 枚举 §5.9 修复）
// =====================================================================

import type { ConnectorHealth } from "@/types";

/**
 * Connector.health 字段统一为 4 档：
 *   active | degraded | disabled | error
 *
 * 来自多个数据源的归一化入口：
 *   - DB connector.health（schema.prisma 注释 healthy/degraded/down/unknown）
 *   - /api/connectors/[id]/health/route.ts 返回 healthy/degraded/unreachable/unconfigured
 *   - ConnectorSetup.status
 *   - 用户主动停用（status=available）
 *
 * @see CLAUDE.md §16.3.4 单一真相源
 */
export function normalizeConnectorHealth(
  raw: string | null | undefined,
  fallback?: { status?: string; missingEnvVars?: number },
): ConnectorHealth {
  const v = (raw || "").toLowerCase().trim();
  // 直接命中 4 档
  if (v === "active" || v === "degraded" || v === "disabled" || v === "error") {
    return v;
  }
  // 来自 health 路由（4 档：healthy/degraded/unreachable/unconfigured）
  if (v === "healthy") return "active";
  if (v === "degraded") return "degraded";
  if (v === "unreachable") return "error";
  if (v === "unconfigured") {
    return (fallback?.missingEnvVars ?? 0) > 0 ? "disabled" : "degraded";
  }
  // 来自 schema 注释老数据（healthy/degraded/down/unknown）
  if (v === "down") return "error";
  if (v === "unknown") {
    if (fallback?.status === "error") return "error";
    if (fallback?.status === "available") return "disabled";
    return "active"; // 未采集过心跳视为可工作（保守）
  }
  // fallback：根据 connector.status 推断
  if (fallback?.status === "available") return "disabled";
  if (fallback?.status === "error") return "error";
  return "active";
}

// =====================================================================
// 高危审批门禁
// =====================================================================

/** 是否需要审批门禁（L3/L4 即高危，写入/激活操作需 ApprovalCheckpoint） */
export function requiresApproval(automationLevel: AutomationLevel): boolean {
  return automationLevel === "L3" || automationLevel === "L4";
}

/** 高危审批风险等级（与 leases 端点保持一致） */
function riskLevelFromAutomation(
  automationLevel: AutomationLevel,
): "high" | "critical" {
  return automationLevel === "L4" ? "critical" : "high";
}

/**
 * 验证激活请求是否已通过审批门禁
 *
 * 路径：
 * 1. L1/L2 → 直接放行
 * 2. L3/L4 → 校验客户端传入的 approvalCheckpointId：
 *    - DB 中必须存在
 *    - decision = 'approved'
 *    - 未过期（expiresAt > now）
 *    - automationLevel 与本连接器一致
 * 3. 不通过 → 写审计 + 返回 403 业务消息
 *
 * @returns ok=true 通过；ok=false 返回 ApiResponse 可直接 res.json
 */
export async function checkConnectorActivationGate(input: {
  workspaceId: string;
  connectorId: string;
  connectorName: string;
  category: string;
  source: string;
  dbAutomationLevel: string | null | undefined;
  approvalCheckpointId?: string;
  actor: string;
}): Promise<
  | { ok: true; automationLevel: AutomationLevel }
  | { ok: false; response: Response; automationLevel: AutomationLevel }
> {
  const automationLevel = resolveAutomationLevel(
    input.dbAutomationLevel,
    input.category,
    input.source,
  );

  // L1/L2 直接放行
  if (!requiresApproval(automationLevel)) {
    return { ok: true, automationLevel };
  }

  // L3/L4 必须有有效审批 checkpoint
  if (!input.approvalCheckpointId) {
    await writeAuditLog({
      actor: input.actor,
      action: "connector.activate.rejected",
      targetType: "Connector",
      targetId: input.connectorId,
      riskLevel: "high",
      workspaceId: input.workspaceId,
      detail: `${input.connectorName}（${automationLevel}）激活被拒：缺少审批 checkpoint`,
      contextSnapshot: { requiredAutomationLevel: automationLevel },
    });
    return {
      ok: false,
      automationLevel,
      response: ApiResponse.apiError(
        `${input.connectorName} 需要 ${automationLevel} 级别审批才能激活。请先在审批中心完成审批，并在请求中携带 approvalCheckpointId。`,
        403,
        "APPROVAL_REQUIRED",
      ),
    };
  }

  const checkpoint = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId: input.approvalCheckpointId },
    select: {
      workspaceId: true,
      decision: true,
      expiresAt: true,
      automationLevel: true,
      riskLevel: true,
    },
  });

  const now = new Date();
  const isValid =
    checkpoint &&
    checkpoint.workspaceId === input.workspaceId &&
    checkpoint.decision === "approved" &&
    checkpoint.expiresAt > now &&
    checkpoint.automationLevel === automationLevel;

  if (!isValid) {
    const reason = !checkpoint
      ? "审批 checkpoint 不存在"
      : checkpoint.workspaceId !== input.workspaceId
        ? "审批 checkpoint 跨工作空间"
        : checkpoint.decision !== "approved"
          ? `审批未通过（decision=${checkpoint.decision ?? "pending"}）`
          : checkpoint.expiresAt <= now
            ? "审批已过期"
            : `审批级别不匹配（需要 ${automationLevel}，实际 ${checkpoint.automationLevel}）`;

    await writeAuditLog({
      actor: input.actor,
      action: "connector.activate.rejected",
      targetType: "Connector",
      targetId: input.connectorId,
      riskLevel: "high",
      workspaceId: input.workspaceId,
      detail: `${input.connectorName}（${automationLevel}）激活被拒：${reason}`,
      contextSnapshot: {
        requiredAutomationLevel: automationLevel,
        approvalCheckpointId: input.approvalCheckpointId,
        checkpointDecision: checkpoint?.decision,
        checkpointExpiresAt: checkpoint?.expiresAt,
      },
    });
    return {
      ok: false,
      automationLevel,
      response: ApiResponse.apiError(
        `${input.connectorName} 激活被拒：${reason}`,
        403,
        "APPROVAL_INVALID",
      ),
    };
  }

  return { ok: true, automationLevel };
}

/**
 * 为高危连接器激活请求创建审批 checkpoint（前端可调用此端点预创建）
 *
 * 设计：与 /api/connectors/[id]/leases 的高危路径对齐，
 * ApprovalCheckpoint 落地后由前端再次提交 PATCH 并携带 checkpointId。
 */
export async function requestConnectorActivationApproval(input: {
  workspaceId: string;
  connectorId: string;
  connectorName: string;
  category: string;
  automationLevel: AutomationLevel;
  policySnapshotVersion?: string;
  traceId?: string;
  creator: string;
}) {
  const riskLevel = riskLevelFromAutomation(input.automationLevel);
  return createApprovalCheckpoint({
    workspaceId: input.workspaceId,
    triggerReason:
      input.automationLevel === "L4"
        ? "risk.level.critical"
        : "risk.level.high",
    riskLevel,
    automationLevel: input.automationLevel,
    actionSummary: `Connector activate: ${input.connectorName} (${input.category})`,
    inputSnapshot: {
      connectorId: input.connectorId,
      connectorName: input.connectorName,
      category: input.category,
      automationLevel: input.automationLevel,
      traceId: input.traceId,
    },
    policySnapshotVersion: input.policySnapshotVersion ?? "1.0.0",
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    creator: input.creator,
  });
}