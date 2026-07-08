/**
 * 前端证据映射辅助服务
 *
 * 统一计算各类实体在治理、审计、运行时可追溯字段：
 * - riskLevel            风险等级（Agent / WorkflowRun）
 * - policySnapshotVersion 策略快照版本（Agent / WorkflowRun / Approval / Connector）
 * - auditTraceId         审计追踪 ID（跨实体）
 * - leaseStatus          运行时租约状态（Agent / WorkflowRun / Connector）
 * - runtimeHealth        Runtime 实例健康度（Agent / WorkflowRun / IndustryIntel）
 *
 * 三域归属：Hermes Control Kernel（治理与审计真相源） + OpenClaw Execution Runtime（租约与健康）
 */
import { prisma } from "@/lib/prisma";

/** Agent 风险等级 */
export type AgentRiskLevel = "low" | "medium" | "high";

/** 通用运行时健康状态 */
export type RuntimeHealthStatus = "healthy" | "degraded" | "down" | "unknown";

/** 租约状态 */
export type LeaseStatus = "active" | "expired" | "revoked" | "none";

/** Agent 证据字段 */
export interface AgentEvidence {
  riskLevel: AgentRiskLevel;
  policySnapshotVersion: string | null;
  auditTraceId: string | null;
  leaseStatus: LeaseStatus;
  runtimeHealth: RuntimeHealthStatus;
}

/** WorkflowRun 证据字段 */
export interface WorkflowRunEvidence {
  automationLevel: string | null;
  riskLevel: AgentRiskLevel;
  policySnapshotVersion: string | null;
  auditTraceId: string | null;
  leaseStatus: LeaseStatus;
  runtimeHealth: RuntimeHealthStatus;
}

/** ApprovalCheckpoint 证据字段 */
export interface ApprovalEvidence {
  policySnapshotVersion: string | null;
  auditTraceId: string | null;
}

/** Connector 证据字段 */
export interface ConnectorEvidence {
  auditTraceId: string | null;
  policySnapshotVersion: string | null;
}

/** 工作空间级 Runtime 健康摘要 */
export interface WorkspaceRuntimeHealth {
  status: RuntimeHealthStatus;
  lastHeartbeatAt: string | null;
  instanceCount: number;
  healthyCount: number;
}

/** 自动化等级 → 风险等级映射 */
function automationToRiskLevel(automationLevel?: string | null): AgentRiskLevel {
  if (automationLevel === "L3" || automationLevel === "L4") return "high";
  if (automationLevel === "L2") return "medium";
  return "low";
}

/** 合并多个可能的风险信号，取最高风险 */
function mergeRiskLevels(...levels: Array<AgentRiskLevel | null | undefined>): AgentRiskLevel {
  if (levels.includes("high")) return "high";
  if (levels.includes("medium")) return "medium";
  return "low";
}

/** 获取工作空间级 Runtime 健康摘要 */
export async function getWorkspaceRuntimeHealth(
  workspaceId: string,
): Promise<WorkspaceRuntimeHealth> {
  const instances = await prisma.runtimeInstance.findMany({
    where: { workspaceId },
    select: { status: true, lastHeartbeatAt: true },
    orderBy: { lastHeartbeatAt: "desc" },
    take: 20,
  });

  if (instances.length === 0) {
    return { status: "unknown", lastHeartbeatAt: null, instanceCount: 0, healthyCount: 0 };
  }

  const healthyCount = instances.filter(
    (i) => i.status === "healthy" || i.status === "starting",
  ).length;
  const degradedCount = instances.filter((i) => i.status === "degraded").length;
  const downCount = instances.filter((i) => i.status === "dead" || i.status === "draining").length;
  const lastHeartbeatAt = instances[0]?.lastHeartbeatAt?.toISOString() ?? null;

  let status: RuntimeHealthStatus = "unknown";
  if (downCount > 0 && downCount === instances.length) {
    status = "down";
  } else if (degradedCount > 0 || downCount > 0) {
    status = "degraded";
  } else if (healthyCount > 0) {
    status = "healthy";
  }

  return { status, lastHeartbeatAt, instanceCount: instances.length, healthyCount };
}

/** 根据 workflowRunId 查询关联租约状态 */
async function getLeaseStatusByWorkflowRunId(
  workspaceId: string,
  workflowRunId: string,
): Promise<LeaseStatus> {
  const activeLease = await prisma.runtimeLease.findFirst({
    where: {
      workspaceId,
      workflowRunId,
      status: { in: ["granted", "active"] },
      expiresAt: { gt: new Date() },
    },
    orderBy: { expiresAt: "desc" },
  });
  if (activeLease) return "active";

  const expiredLease = await prisma.runtimeLease.findFirst({
    where: { workspaceId, workflowRunId, status: "expired" },
    orderBy: { expiresAt: "desc" },
  });
  if (expiredLease) return "expired";

  const rejectedLease = await prisma.runtimeLease.findFirst({
    where: { workspaceId, workflowRunId, status: "rejected" },
  });
  if (rejectedLease) return "revoked";

  return "none";
}

/** 根据 Agent 最新运行记录推断租约状态 */
async function getLeaseStatusByAgentId(
  workspaceId: string,
  agentId: string,
): Promise<LeaseStatus> {
  const latestRun = await prisma.workflowRun.findFirst({
    where: { workspaceId, agentId },
    orderBy: { createdAt: "desc" },
    select: { runId: true },
  });
  if (latestRun?.runId) {
    return getLeaseStatusByWorkflowRunId(workspaceId, latestRun.runId);
  }

  // fallback：检查是否有以 agentId 作为 taskId/sessionId 的租约
  const activeLease = await prisma.runtimeLease.findFirst({
    where: {
      workspaceId,
      OR: [{ taskId: agentId }, { sessionId: agentId }],
      status: { in: ["granted", "active"] },
      expiresAt: { gt: new Date() },
    },
    orderBy: { expiresAt: "desc" },
  });
  if (activeLease) return "active";

  return "none";
}

/** 获取 Agent 的治理证据字段 */
export async function getAgentEvidence(
  workspaceId: string,
  agentId: string,
): Promise<AgentEvidence> {
  // 先查 Agent 关联的 WorkflowRun IDs（用于关联 ApprovalCheckpoint）
  const agentRuns = await prisma.workflowRun.findMany({
    where: { workspaceId, agentId },
    select: { runId: true },
  });
  const agentRunIds = agentRuns.map((r) => r.runId);

  const [agent, latestLog, latestAudit, latestCheckpoint, runtimeHealth] = await Promise.all([
    prisma.agent.findUnique({
      where: { id: agentId },
      select: { automationLevel: true },
    }),
    prisma.agentLog.findFirst({
      where: { workspaceId, agentId },
      orderBy: { createdAt: "desc" },
      select: { riskLevel: true },
    }),
    prisma.auditLog.findFirst({
      where: {
        workspaceId,
        targetType: "agent",
        targetId: agentId,
      },
      orderBy: { createdAt: "desc" },
      select: { traceId: true },
    }),
    agentRunIds.length > 0
      ? prisma.approvalCheckpoint.findFirst({
          where: { workspaceId, workflowRunId: { in: agentRunIds } },
          orderBy: { createdAt: "desc" },
          select: { policySnapshotVersion: true },
        })
      : Promise.resolve(null),
    getWorkspaceRuntimeHealth(workspaceId),
  ]);

  const automationLevel = agent?.automationLevel ?? "L2";
  const logRisk = latestLog?.riskLevel as AgentRiskLevel | null | undefined;
  const riskLevel = mergeRiskLevels(logRisk, automationToRiskLevel(automationLevel));

  const leaseStatus = await getLeaseStatusByAgentId(workspaceId, agentId);

  return {
    riskLevel,
    policySnapshotVersion: latestCheckpoint?.policySnapshotVersion ?? null,
    auditTraceId: latestAudit?.traceId ?? null,
    leaseStatus,
    runtimeHealth: runtimeHealth.status,
  };
}

/** 解析 TaskEnvelope 快照中的字段 */
function parseEnvelopeSnapshot(envelopeSnapshot: unknown): {
  automationLevel?: string | null;
  riskLevel?: string | null;
  policySnapshotVersion?: string | null;
} {
  if (typeof envelopeSnapshot !== "object" || envelopeSnapshot === null) return {};
  const env = envelopeSnapshot as Record<string, unknown>;
  return {
    automationLevel: typeof env.automationLevel === "string" ? env.automationLevel : null,
    riskLevel: typeof env.riskLevel === "string" ? env.riskLevel : null,
    policySnapshotVersion:
      typeof env.policySnapshotVersion === "string" ? env.policySnapshotVersion : null,
  };
}

/** 获取 WorkflowRun 的治理证据字段 */
export async function getWorkflowRunEvidence(
  workspaceId: string,
  workflowRunId: string,
): Promise<WorkflowRunEvidence> {
  const [run, latestAudit, latestCheckpoint, runtimeHealth] = await Promise.all([
    prisma.workflowRun.findUnique({
      where: { runId: workflowRunId, workspaceId },
      select: { envelopeSnapshot: true, agentId: true },
    }),
    prisma.auditLog.findFirst({
      where: { workspaceId, workflowRunId },
      orderBy: { createdAt: "desc" },
      select: { traceId: true },
    }),
    prisma.approvalCheckpoint.findFirst({
      where: { workspaceId, workflowRunId },
      orderBy: { createdAt: "desc" },
      select: { policySnapshotVersion: true, riskLevel: true, automationLevel: true },
    }),
    getWorkspaceRuntimeHealth(workspaceId),
  ]);

  const envelope = parseEnvelopeSnapshot(run?.envelopeSnapshot);
  const checkpointRisk = latestCheckpoint?.riskLevel as AgentRiskLevel | null | undefined;
  const envelopeRisk = envelope.riskLevel as AgentRiskLevel | null | undefined;

  let automationLevel: string | null = null;
  if (envelope.automationLevel) automationLevel = envelope.automationLevel;
  else if (latestCheckpoint?.automationLevel) automationLevel = latestCheckpoint.automationLevel;

  const riskLevel = mergeRiskLevels(
    checkpointRisk,
    envelopeRisk,
    automationToRiskLevel(automationLevel),
  );

  const policySnapshotVersion =
    envelope.policySnapshotVersion ?? latestCheckpoint?.policySnapshotVersion ?? null;

  const [leaseStatus] = await Promise.all([
    getLeaseStatusByWorkflowRunId(workspaceId, workflowRunId),
  ]);

  return {
    automationLevel,
    riskLevel,
    policySnapshotVersion,
    auditTraceId: latestAudit?.traceId ?? null,
    leaseStatus,
    runtimeHealth: runtimeHealth.status,
  };
}

/** 批量获取 WorkflowRun 证据字段（列表页性能优化） */
export async function getWorkflowRunEvidenceBatch(
  workspaceId: string,
  workflowRunIds: string[],
): Promise<Record<string, WorkflowRunEvidence>> {
  if (workflowRunIds.length === 0) return {};

  const [runs, audits, checkpoints, leases] = await Promise.all([
    prisma.workflowRun.findMany({
      where: { workspaceId, runId: { in: workflowRunIds } },
      select: { runId: true, envelopeSnapshot: true },
    }),
    prisma.auditLog.findMany({
      where: { workspaceId, workflowRunId: { in: workflowRunIds } },
      orderBy: { createdAt: "desc" },
      select: { workflowRunId: true, traceId: true },
    }),
    prisma.approvalCheckpoint.findMany({
      where: { workspaceId, workflowRunId: { in: workflowRunIds } },
      orderBy: { createdAt: "desc" },
      select: {
        workflowRunId: true,
        policySnapshotVersion: true,
        riskLevel: true,
        automationLevel: true,
      },
    }),
    prisma.runtimeLease.findMany({
      where: { workspaceId, workflowRunId: { in: workflowRunIds } },
      orderBy: { expiresAt: "desc" },
      select: { workflowRunId: true, status: true, expiresAt: true },
    }),
  ]);

  const runtimeHealth = await getWorkspaceRuntimeHealth(workspaceId);

  const auditMap = new Map<string, string>();
  for (const a of audits) {
    if (a.workflowRunId && !auditMap.has(a.workflowRunId)) {
      auditMap.set(a.workflowRunId, a.traceId ?? `audit-${a.workflowRunId}`);
    }
  }

  const checkpointMap = new Map<
    string,
    {
      policySnapshotVersion: string | null;
      riskLevel: AgentRiskLevel | null;
      automationLevel: string | null;
    }
  >();
  for (const cp of checkpoints) {
    if (cp.workflowRunId && !checkpointMap.has(cp.workflowRunId)) {
      checkpointMap.set(cp.workflowRunId, {
        policySnapshotVersion: cp.policySnapshotVersion,
        riskLevel: cp.riskLevel as AgentRiskLevel | null,
        automationLevel: cp.automationLevel,
      });
    }
  }

  const leaseMap = new Map<string, LeaseStatus>();
  for (const l of leases) {
    if (!l.workflowRunId) continue;
    const current = leaseMap.get(l.workflowRunId);
    if (current) continue; // 已按 expiresAt desc 取到最新
    if (l.status === "granted" || l.status === "active") {
      leaseMap.set(l.workflowRunId, l.expiresAt > new Date() ? "active" : "expired");
    } else if (l.status === "expired") {
      leaseMap.set(l.workflowRunId, "expired");
    } else if (l.status === "rejected") {
      leaseMap.set(l.workflowRunId, "revoked");
    }
  }

  const result: Record<string, WorkflowRunEvidence> = {};
  for (const runId of workflowRunIds) {
    const run = runs.find((r) => r.runId === runId);
    const envelope = parseEnvelopeSnapshot(run?.envelopeSnapshot);
    const cp = checkpointMap.get(runId);
    const automationLevel = envelope.automationLevel ?? cp?.automationLevel ?? null;
    const riskLevel = mergeRiskLevels(
      cp?.riskLevel,
      envelope.riskLevel as AgentRiskLevel | null,
      automationToRiskLevel(automationLevel),
    );

    const leaseStatus = leaseMap.get(runId) ?? "none";
    // 若无租约但 envelope 有 taskId，可视为潜在运行中状态
    if (leaseStatus === "none" && envelope.automationLevel) {
      // 保持 none，不伪造
    }

    result[runId] = {
      automationLevel,
      riskLevel,
      policySnapshotVersion: envelope.policySnapshotVersion ?? cp?.policySnapshotVersion ?? null,
      auditTraceId: auditMap.get(runId) ?? null,
      leaseStatus,
      runtimeHealth: runtimeHealth.status,
    };
  }

  return result;
}

/** 获取 ApprovalCheckpoint 的证据字段 */
export async function getApprovalEvidence(
  workspaceId: string,
  checkpointId: string,
): Promise<ApprovalEvidence> {
  const [checkpoint, audit] = await Promise.all([
    prisma.approvalCheckpoint.findUnique({
      where: { checkpointId, workspaceId },
      select: { policySnapshotVersion: true },
    }),
    prisma.auditLog.findFirst({
      where: {
        workspaceId,
        targetType: "approval_checkpoint",
        targetId: checkpointId,
      },
      orderBy: { createdAt: "desc" },
      select: { traceId: true },
    }),
  ]);

  return {
    policySnapshotVersion: checkpoint?.policySnapshotVersion ?? null,
    auditTraceId: audit?.traceId ?? null,
  };
}

/** 批量获取 ApprovalCheckpoint 证据字段 */
export async function getApprovalEvidenceBatch(
  workspaceId: string,
  checkpointIds: string[],
): Promise<Record<string, ApprovalEvidence>> {
  if (checkpointIds.length === 0) return {};

  const [checkpoints, audits] = await Promise.all([
    prisma.approvalCheckpoint.findMany({
      where: { workspaceId, checkpointId: { in: checkpointIds } },
      select: { checkpointId: true, policySnapshotVersion: true },
    }),
    prisma.auditLog.findMany({
      where: {
        workspaceId,
        targetType: "approval_checkpoint",
        targetId: { in: checkpointIds },
      },
      orderBy: { createdAt: "desc" },
      select: { targetId: true, traceId: true },
    }),
  ]);

  const auditMap = new Map<string, string>();
  for (const a of audits) {
    if (a.targetId && !auditMap.has(a.targetId)) {
      auditMap.set(a.targetId, a.traceId ?? `audit-${a.targetId}`);
    }
  }

  const result: Record<string, ApprovalEvidence> = {};
  for (const cp of checkpoints) {
    result[cp.checkpointId] = {
      policySnapshotVersion: cp.policySnapshotVersion,
      auditTraceId: auditMap.get(cp.checkpointId) ?? null,
    };
  }
  return result;
}

/** 获取 Connector 的证据字段 */
export async function getConnectorEvidence(
  workspaceId: string,
  connectorId: string,
): Promise<ConnectorEvidence> {
  const [latestAudit, latestCheckpoint] = await Promise.all([
    prisma.auditLog.findFirst({
      where: {
        workspaceId,
        targetType: "Connector",
        targetId: connectorId,
      },
      orderBy: { createdAt: "desc" },
      select: { traceId: true },
    }),
    prisma.approvalCheckpoint.findFirst({
      where: { workspaceId, actionSummary: { contains: connectorId } },
      orderBy: { createdAt: "desc" },
      select: { policySnapshotVersion: true },
    }),
  ]);

  return {
    auditTraceId: latestAudit?.traceId ?? null,
    policySnapshotVersion: latestCheckpoint?.policySnapshotVersion ?? null,
  };
}

/** 批量获取 Connector 证据字段 */
export async function getConnectorEvidenceBatch(
  workspaceId: string,
  connectorIds: string[],
): Promise<Record<string, ConnectorEvidence>> {
  if (connectorIds.length === 0) return {};

  const [audits, checkpoints] = await Promise.all([
    prisma.auditLog.findMany({
      where: {
        workspaceId,
        targetType: "Connector",
        targetId: { in: connectorIds },
      },
      orderBy: { createdAt: "desc" },
      select: { targetId: true, traceId: true },
    }),
    prisma.approvalCheckpoint.findMany({
      where: {
        workspaceId,
        OR: connectorIds.map((id) => ({ actionSummary: { contains: id } })),
      },
      orderBy: { createdAt: "desc" },
      select: { actionSummary: true, policySnapshotVersion: true },
    }),
  ]);

  const auditMap = new Map<string, string>();
  for (const a of audits) {
    if (a.targetId && !auditMap.has(a.targetId)) {
      auditMap.set(a.targetId, a.traceId ?? `audit-${a.targetId}`);
    }
  }

  const cpMap = new Map<string, string>();
  for (const cp of checkpoints) {
    if (!cp.policySnapshotVersion) continue;
    for (const id of connectorIds) {
      if ((cp.actionSummary ?? "").includes(id) && !cpMap.has(id)) {
        cpMap.set(id, cp.policySnapshotVersion);
      }
    }
  }

  const result: Record<string, ConnectorEvidence> = {};
  for (const id of connectorIds) {
    result[id] = {
      auditTraceId: auditMap.get(id) ?? null,
      policySnapshotVersion: cpMap.get(id) ?? null,
    };
  }
  return result;
}

/** 获取行业情报中心的 Runtime 与审计证据 */
export async function getIndustryIntelEvidence(workspaceId: string): Promise<{
  runtimeHealth: WorkspaceRuntimeHealth;
  auditTraceId: string | null;
}> {
  const [runtimeHealth, latestAudit] = await Promise.all([
    getWorkspaceRuntimeHealth(workspaceId),
    prisma.auditLog.findFirst({
      where: {
        workspaceId,
        action: { startsWith: "intel." },
      },
      orderBy: { createdAt: "desc" },
      select: { traceId: true },
    }),
  ]);

  return {
    runtimeHealth,
    auditTraceId: latestAudit?.traceId ?? null,
  };
}
