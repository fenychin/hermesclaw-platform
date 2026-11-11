/**
 * 配置医生修复执行器（PR-3）
 *
 * 流程（AGENTS.md §6.5.1）：
 *   propose → 零写沙盒校验 → 冻结 beforeSnapshot → 创建审批检查点
 *   apply   → 重新确认门禁/配额/熔断 → 指纹重算 → 单人风险确认审批 → 租约回校验 → 应用 → 即时复检
 *   postcheck → cron 窗口内复检 → 通过关闭 / 回归自动回滚
 *
 * 硬约束：
 * - 目标只能来自**服务端已落库的 finding**（客户端只传 findingId），防注入改目标；
 * - 候选 afterSnapshot 完全由 op 定义推导，不接受外部 payload；
 * - 应用前重算指纹，目标被他人改动则拒绝（防覆盖）；
 * - 任何失败都走补偿，不留下半应用状态；
 * - 所有写操作二阶段审计（pending → success/failed）。
 */
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts";
import {
  createApprovalCheckpoint,
  decideApprovalCheckpoint,
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS,
  PROPOSAL_APPROVAL_EXPIRY_MS,
} from "@/lib/server/approval";
import { verifyApprovalLease } from "@/lib/server/approval-lease";
import { hasMinRole, WORKSPACE_ROLES, type WorkspaceRole } from "@/lib/workspace-roles";
import {
  SANDBOX_TTL_MS,
  REPAIR_DAILY_QUOTA,
  REPAIR_FAILURE_CIRCUIT_THRESHOLD,
  REPAIR_FAILURE_WINDOW_MS,
  REPAIR_POSTCHECK_WINDOW_MS,
  assertRepairScope,
  evaluateRepairGate,
} from "./deployment-profile";
import {
  findOpForFaultCode,
  getRepairOp,
  type RepairFindingRef,
  type RepairPlan,
} from "./repair-ops";

export type RepairErrorCode =
  | "FEATURE_DISABLED"
  | "RBAC_DENIED"
  | "FINDING_NOT_FOUND"
  | "NO_OP"
  | "SANDBOX_INVALID"
  | "QUOTA_EXCEEDED"
  | "CIRCUIT_OPEN"
  | "STALE_PLAN"
  | "REPAIR_NOT_FOUND"
  | "REPAIR_STATE_INVALID"
  | "CONFIRM_REQUIRED"
  | "RISK_NOT_ACKNOWLEDGED"
  | "APPLY_FAILED";

export interface RepairResult<T> {
  ok: boolean;
  data?: T;
  errorCode?: RepairErrorCode;
  message?: string;
}

function normalizeRole(role?: string): WorkspaceRole {
  return (WORKSPACE_ROLES as readonly string[]).includes(role ?? "")
    ? (role as WorkspaceRole)
    : "VIEWER";
}

function fail<T>(errorCode: RepairErrorCode, message: string): RepairResult<T> {
  return { ok: false, errorCode, message };
}

function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

// ═══════════════════════════════════════════════════════════════
// 提案：零写沙盒 + 冻结快照 + 审批检查点
// ═══════════════════════════════════════════════════════════════

export interface ProposeRepairInput {
  workspaceId: string;
  userId: string;
  role?: string;
  findingId: string;
  traceId?: string;
}

export interface ProposeRepairData {
  repairId: string;
  sandboxId: string;
  checkpointId: string;
  opType: string;
  summary: string;
  risks: RepairPlan["risks"];
  riskLevel: RepairPlan["riskLevel"];
  executionMode: RepairPlan["executionMode"];
  expiresAt: string;
}

export async function proposeRepair(
  input: ProposeRepairInput,
): Promise<RepairResult<ProposeRepairData>> {
  const gate = evaluateRepairGate();
  if (!gate.enabled) {
    return fail("FEATURE_DISABLED", `修复能力未开放（${gate.reason}）`);
  }
  if (!hasMinRole(normalizeRole(input.role), "ADMIN")) {
    return fail("RBAC_DENIED", "修复需要 ADMIN 或 OWNER 权限");
  }

  const finding = await prisma.configDoctorFinding.findUnique({
    where: { findingId: input.findingId },
  });
  if (!finding || finding.workspaceId !== input.workspaceId) {
    return fail("FINDING_NOT_FOUND", "诊断发现不存在或不属于当前工作区");
  }

  const op = findOpForFaultCode(finding.faultCode);
  if (!op) {
    return fail("NO_OP", "该问题没有可用的安全修复动作，请按建议手动处理");
  }

  const findingRef: RepairFindingRef = {
    findingId: finding.findingId,
    faultCode: finding.faultCode,
    domain: finding.domain,
    severity: finding.severity,
    state: finding.state,
    targetId: finding.targetId,
  };
  const ctx = { workspaceId: input.workspaceId, userId: input.userId, finding: findingRef };

  let plan: RepairPlan;
  try {
    plan = await op.buildPlan(ctx);
  } catch (error) {
    return fail("SANDBOX_INVALID", `修复计划生成失败：${(error as Error).message}`);
  }

  // 作用域硬校验（与部署形态正交）
  try {
    assertRepairScope(plan.targetId, input.workspaceId);
  } catch (error) {
    return fail("SANDBOX_INVALID", (error as Error).message);
  }

  // 零写沙盒校验：只对候选快照做纯函数校验，不触碰活表
  const errors = op.validate(plan);
  if (errors.length > 0) {
    return fail("SANDBOX_INVALID", `候选配置校验未通过：${errors.join("；")}`);
  }

  const repairId = `cf-fix-${randomUUID()}`;
  const sandboxId = `cf-sbx-${randomUUID()}`;
  const checkpointId = `acp-${randomUUID()}`;
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() +
      (plan.riskLevel === "high"
        ? HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS
        : PROPOSAL_APPROVAL_EXPIRY_MS),
  );

  // 冻结快照 + 建沙盒 + 建修复记录（单事务，全部为「提案态」，无活表改动）
  await prisma.$transaction([
    prisma.configDoctorSandbox.create({
      data: {
        sandboxId,
        workspaceId: input.workspaceId,
        userId: input.userId,
        findingIds: [finding.findingId],
        status: "verified",
        expiresAt: new Date(now.getTime() + SANDBOX_TTL_MS),
      },
    }),
    prisma.configDoctorRepair.create({
      data: {
        repairId,
        sandboxId,
        checkpointId,
        workspaceId: input.workspaceId,
        userId: input.userId,
        opType: op.opType,
        status: "pending",
        executionMode: plan.executionMode,
        planFingerprint: plan.planFingerprint,
      },
    }),
    prisma.configDoctorRepairOp.create({
      data: {
        opId: `cf-op-${randomUUID()}`,
        repairId,
        seq: 1,
        opType: op.opType,
        targetKind: plan.targetKind,
        targetId: plan.targetId,
        beforeSnapshot: plan.beforeSnapshot as object,
        afterSnapshot: plan.afterSnapshot as object,
        compensationStrategy: plan.compensationStrategy,
        status: "pending",
        idempotencyKey: `${repairId}:1`,
      },
    }),
  ]);

  await createApprovalCheckpoint({
    checkpointId,
    workspaceId: input.workspaceId,
    triggerReason: ApprovalTriggerReason.CONFIG_DOCTOR_REPAIR,
    expiresAt,
    riskLevel: plan.riskLevel,
    automationLevel: "L2",
    actionSummary: `[配置医生] ${op.label}（${plan.summary}）`,
    requestedBy: input.userId,
    policySnapshotVersion: "config-doctor-pr3",
    inputSnapshot: {
      targetKind: "config-doctor-repair",
      repairId,
      sandboxId,
      opType: op.opType,
      planFingerprint: plan.planFingerprint,
      risks: plan.risks,
      findingId: finding.findingId,
      faultCode: finding.faultCode,
      // 冻结目标 ID：apply 阶段据此重建 findingRef（不回读可能被清理的 finding 行）
      targetId: finding.targetId,
      executionMode: plan.executionMode,
      triggerSource: "chat",
    },
  });

  await writeAuditLog({
    actor: input.userId,
    action: AuditAction.CONFIG_DOCTOR_SANDBOX_VERIFIED,
    targetType: "config_doctor_repair",
    targetId: repairId,
    detail: `沙盒零写校验通过：${op.label}`,
    riskLevel: "low",
    workspaceId: input.workspaceId,
    traceId: input.traceId,
    contextSnapshot: { repairId, sandboxId, opType: op.opType, planFingerprint: plan.planFingerprint },
  });

  await writeAuditLog({
    actor: input.userId,
    action: AuditAction.CONFIG_DOCTOR_REPAIR_PROPOSED,
    targetType: "config_doctor_repair",
    targetId: repairId,
    detail: `修复提案已生成（待风险确认）：${op.label}`,
    riskLevel: "medium",
    workspaceId: input.workspaceId,
    traceId: input.traceId,
    contextSnapshot: {
      repairId,
      checkpointId,
      opType: op.opType,
      findingId: finding.findingId,
      risks: plan.risks.map((r) => r.code),
    },
  });

  return {
    ok: true,
    data: {
      repairId,
      sandboxId,
      checkpointId,
      opType: op.opType,
      summary: plan.summary,
      risks: plan.risks,
      riskLevel: plan.riskLevel,
      executionMode: plan.executionMode,
      expiresAt: expiresAt.toISOString(),
    },
  };
}

// ═══════════════════════════════════════════════════════════════
// 应用：确认 → 门禁 → 指纹 → 审批 → 租约 → 应用 → 复检
// ═══════════════════════════════════════════════════════════════

export interface ApplyRepairInput {
  workspaceId: string;
  userId: string;
  role?: string;
  repairId: string;
  confirm: boolean;
  acknowledgedRisks: string[];
  traceId?: string;
}

export interface ApplyRepairData {
  repairId: string;
  status: string;
  verifyUntil: string;
}

export async function applyRepair(
  input: ApplyRepairInput,
): Promise<RepairResult<ApplyRepairData>> {
  const gate = evaluateRepairGate();
  if (!gate.enabled) {
    return fail("FEATURE_DISABLED", `修复能力未开放（${gate.reason}）`);
  }
  if (!hasMinRole(normalizeRole(input.role), "ADMIN")) {
    return fail("RBAC_DENIED", "修复需要 ADMIN 或 OWNER 权限");
  }
  if (input.confirm !== true) {
    return fail("CONFIRM_REQUIRED", "必须显式确认（confirm=true）后才能执行修复");
  }

  const repair = await prisma.configDoctorRepair.findUnique({
    where: { repairId: input.repairId },
    include: { ops: { orderBy: { seq: "asc" } } },
  });
  if (!repair || repair.workspaceId !== input.workspaceId) {
    return fail("REPAIR_NOT_FOUND", "修复记录不存在或不属于当前工作区");
  }
  if (repair.status !== "pending") {
    return fail("REPAIR_STATE_INVALID", `修复当前状态为 ${repair.status}，不可重复执行`);
  }

  const sandbox = await prisma.configDoctorSandbox.findUnique({
    where: { sandboxId: repair.sandboxId },
  });
  if (!sandbox || sandbox.status !== "verified" || sandbox.userId !== input.userId) {
    return fail("REPAIR_STATE_INVALID", "沙盒未通过校验或不属于当前用户");
  }
  if (sandbox.expiresAt.getTime() < Date.now()) {
    await prisma.configDoctorSandbox.update({
      where: { sandboxId: sandbox.sandboxId },
      data: { status: "expired" },
    });
    return fail("REPAIR_STATE_INVALID", "沙盒已过期，请重新发起体检");
  }

  // 配额与熔断
  const [todayCount, recentFailures] = await Promise.all([
    prisma.configDoctorRepair.count({
      where: { workspaceId: input.workspaceId, createdAt: { gte: startOfToday() } },
    }),
    prisma.configDoctorRepair.count({
      where: {
        workspaceId: input.workspaceId,
        status: { in: ["failed", "auto_rolled_back"] },
        createdAt: { gte: new Date(Date.now() - REPAIR_FAILURE_WINDOW_MS) },
      },
    }),
  ]);
  if (todayCount > REPAIR_DAILY_QUOTA) {
    return fail("QUOTA_EXCEEDED", `今日修复次数已达上限（${REPAIR_DAILY_QUOTA} 次）`);
  }
  if (recentFailures >= REPAIR_FAILURE_CIRCUIT_THRESHOLD) {
    return fail("CIRCUIT_OPEN", "近期修复失败过多，已暂停修复，请先人工排查");
  }

  // 风险确认：必须覆盖计划声明的全部风险码
  const checkpoint = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId: repair.checkpointId },
  });
  const snapshot = (checkpoint?.inputSnapshot ?? {}) as Record<string, unknown>;
  const declaredRisks = Array.isArray(snapshot.risks)
    ? (snapshot.risks as Array<{ code?: string }>).map((r) => r.code).filter(Boolean)
    : [];
  const acked = new Set(input.acknowledgedRisks ?? []);
  const missing = declaredRisks.filter((code) => !acked.has(code as string));
  if (missing.length > 0) {
    return fail(
      "RISK_NOT_ACKNOWLEDGED",
      `必须确认全部风险项：${missing.join("、")}`,
    );
  }

  const op = getRepairOp(repair.opType);
  const opRow = repair.ops[0];
  if (!op || !opRow) {
    return fail("REPAIR_STATE_INVALID", "修复动作定义缺失");
  }

  const findingRef: RepairFindingRef = {
    findingId: String(snapshot.findingId ?? ""),
    faultCode: String(snapshot.faultCode ?? ""),
    domain: "",
    severity: "",
    state: "",
    targetId: typeof snapshot.targetId === "string" ? snapshot.targetId : null,
  };
  const ctx = { workspaceId: input.workspaceId, userId: input.userId, finding: findingRef };

  // 指纹重算：目标被他人修改 → 拒绝（防覆盖）
  let currentPlan: RepairPlan;
  try {
    currentPlan = await op.buildPlan(ctx);
  } catch (error) {
    return fail("APPLY_FAILED", `修复前重新生成计划失败：${(error as Error).message}`);
  }
  if (currentPlan.planFingerprint !== repair.planFingerprint) {
    await prisma.configDoctorRepair.update({
      where: { repairId: repair.repairId },
      data: { status: "failed", lastError: "STALE_PLAN" },
    });
    return fail("STALE_PLAN", "目标配置在审批后已发生变化，请重新体检后再修复");
  }

  // CAS：只有从 pending 抢到 promote 权的调用者才能继续（防双击/重放）
  const cas = await prisma.configDoctorRepair.updateMany({
    where: { repairId: repair.repairId, status: "pending" },
    data: { status: "promoted", appliedAt: new Date() },
  });
  if (cas.count !== 1) {
    return fail("REPAIR_STATE_INVALID", "修复已被其他请求处理");
  }

  const auditEntry = await createAuditEntry({
    actor: input.userId,
    action: AuditAction.CONFIG_DOCTOR_REPAIR_APPLIED,
    targetType: "config_doctor_repair",
    targetId: repair.repairId,
    detail: `[配置医生] 应用修复：${op.label}`,
    riskLevel: "medium",
    workspaceId: input.workspaceId,
    traceId: input.traceId,
    contextSnapshot: { repairId: repair.repairId, opType: op.opType },
  });

  try {
    // 单人审批：记录风险确认 + 批准
    await decideApprovalCheckpoint(
      repair.checkpointId,
      "approved",
      input.userId,
      "配置医生单点审批（风险已逐项确认，见 §6.5.1）",
      {
        writeAuditLog: async (auditInput) => {
          await writeAuditLog(auditInput);
        },
      },
    );

    await writeAuditLog({
      actor: input.userId,
      action: AuditAction.CONFIG_DOCTOR_REPAIR_ACKNOWLEDGED,
      targetType: "config_doctor_repair",
      targetId: repair.repairId,
      detail: `风险已确认：${(input.acknowledgedRisks ?? []).join("、")}`,
      riskLevel: "medium",
      workspaceId: input.workspaceId,
      traceId: input.traceId,
      contextSnapshot: { repairId: repair.repairId, acknowledgedRisks: input.acknowledgedRisks },
    });

    // §6.6：物理回校验审批租约
    await verifyApprovalLease(repair.checkpointId, input.workspaceId, {
      actor: input.userId,
      traceId: input.traceId,
      targetType: "approval",
    });

    // 作用域硬校验放在最内层（紧邻写操作）
    assertRepairScope(opRow.targetId, input.workspaceId);
    await op.apply(currentPlan, ctx);

    await prisma.configDoctorRepairOp.updateMany({
      where: { repairId: repair.repairId, seq: 1 },
      data: { status: "applied" },
    });

    const verifyUntil = new Date(Date.now() + REPAIR_POSTCHECK_WINDOW_MS);
    await prisma.configDoctorRepair.update({
      where: { repairId: repair.repairId },
      data: { status: "promoted", verifyUntil },
    });

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `[配置医生] 修复已应用，进入 ${Math.round(REPAIR_POSTCHECK_WINDOW_MS / 60000)} 分钟自动复检窗口`,
    });

    // 即时复检：不通过立即回滚
    const healthy = await op.verify(currentPlan, ctx).catch(() => false);
    if (!healthy) {
      await rollbackRepair({
        repairId: repair.repairId,
        workspaceId: input.workspaceId,
        actor: input.userId,
        reason: "即时复检未通过",
        trigger: "auto",
        traceId: input.traceId,
      });
      return fail("APPLY_FAILED", "修复后复检未通过，已自动回滚");
    }

    return {
      ok: true,
      data: {
        repairId: repair.repairId,
        status: "promoted",
        verifyUntil: verifyUntil.toISOString(),
      },
    };
  } catch (error) {
    logger.warn("[config-doctor] 修复应用失败，开始补偿", {
      repairId: repair.repairId,
      errorMessage: (error as Error).message,
    });
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: `[配置医生] 修复应用失败：${(error as Error).message}`,
    });
    await rollbackRepair({
      repairId: repair.repairId,
      workspaceId: input.workspaceId,
      actor: input.userId,
      reason: (error as Error).message,
      trigger: "auto",
      traceId: input.traceId,
    });
    await writeAuditLog({
      actor: input.userId,
      action: AuditAction.CONFIG_DOCTOR_REPAIR_FAILED,
      targetType: "config_doctor_repair",
      targetId: repair.repairId,
      detail: `修复失败：${(error as Error).message}`,
      riskLevel: "high",
      workspaceId: input.workspaceId,
      traceId: input.traceId,
    });
    return fail("APPLY_FAILED", `修复失败：${(error as Error).message}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// 回滚
// ═══════════════════════════════════════════════════════════════

export interface RollbackInput {
  repairId: string;
  workspaceId: string;
  actor: string;
  reason: string;
  trigger: "auto" | "manual";
  traceId?: string;
}

export async function rollbackRepair(
  input: RollbackInput,
): Promise<RepairResult<{ repairId: string; status: string }>> {
  const repair = await prisma.configDoctorRepair.findUnique({
    where: { repairId: input.repairId },
    include: { ops: { orderBy: { seq: "desc" } } },
  });
  if (!repair || repair.workspaceId !== input.workspaceId) {
    return fail("REPAIR_NOT_FOUND", "修复记录不存在或不属于当前工作区");
  }
  if (repair.status === "closed" || repair.status === "auto_rolled_back") {
    return { ok: true, data: { repairId: repair.repairId, status: repair.status } };
  }

  const op = getRepairOp(repair.opType);
  if (!op) {
    return fail("REPAIR_STATE_INVALID", "修复动作定义缺失");
  }

  const findingRef: RepairFindingRef = {
    findingId: "",
    faultCode: "",
    domain: "",
    severity: "",
    state: "",
  };
  const ctx = { workspaceId: input.workspaceId, userId: input.actor, finding: findingRef };

  for (const row of repair.ops) {
    if (row.status !== "applied") continue;
    const plan = {
      opType: row.opType,
      executionMode: repair.executionMode as RepairPlan["executionMode"],
      targetKind: row.targetKind,
      targetId: row.targetId,
      riskLevel: "medium" as const,
      beforeSnapshot: row.beforeSnapshot as Record<string, unknown>,
      afterSnapshot: row.afterSnapshot as Record<string, unknown>,
      compensationStrategy: row.compensationStrategy,
      planFingerprint: repair.planFingerprint,
      risks: [],
      summary: "",
    };
    try {
      await op.rollback(plan, ctx);
      await prisma.configDoctorRepairOp.update({
        where: { opId: row.opId },
        data: { status: "compensated" },
      });
    } catch (error) {
      await prisma.configDoctorRepairOp.update({
        where: { opId: row.opId },
        data: { status: "failed", errorCode: "ROLLBACK_FAILED" },
      });
      logger.error("[config-doctor] 回滚失败", {
        repairId: repair.repairId,
        opId: row.opId,
        errorMessage: (error as Error).message,
      });
    }
  }

  const status = input.trigger === "auto" ? "auto_rolled_back" : "closed";
  await prisma.configDoctorRepair.update({
    where: { repairId: repair.repairId },
    data: { status, closedAt: new Date(), lastError: input.reason.slice(0, 300) },
  });

  await writeAuditLog({
    actor: input.actor,
    action: AuditAction.CONFIG_DOCTOR_REPAIR_ROLLED_BACK,
    targetType: "config_doctor_repair",
    targetId: repair.repairId,
    detail: `修复已回滚（${input.trigger}）：${input.reason}`,
    riskLevel: "medium",
    workspaceId: input.workspaceId,
    traceId: input.traceId,
    contextSnapshot: { repairId: repair.repairId, trigger: input.trigger },
  });

  return { ok: true, data: { repairId: repair.repairId, status } };
}

// ═══════════════════════════════════════════════════════════════
// postcheck 巡检（cron 驱动，§3.5：不得用应用内定时器）
// ═══════════════════════════════════════════════════════════════

export interface PostcheckSummary {
  scanned: number;
  closed: number;
  rolledBack: number;
}

export async function runRepairPostcheck(limit = 50): Promise<PostcheckSummary> {
  const due = await prisma.configDoctorRepair.findMany({
    where: {
      status: "promoted",
      verifyUntil: { lt: new Date() },
    },
    orderBy: { verifyUntil: "asc" },
    take: limit,
    include: { ops: { orderBy: { seq: "desc" } } },
  });

  const summary: PostcheckSummary = { scanned: due.length, closed: 0, rolledBack: 0 };

  for (const repair of due) {
    const op = getRepairOp(repair.opType);
    const appliedOp = repair.ops.find((o) => o.status === "applied");
    if (!op || !appliedOp) {
      await prisma.configDoctorRepair.update({
        where: { repairId: repair.repairId },
        data: { status: "failed", lastError: "POSTCHECK_NO_OP" },
      });
      continue;
    }

    const plan = {
      opType: appliedOp.opType,
      executionMode: repair.executionMode as RepairPlan["executionMode"],
      targetKind: appliedOp.targetKind,
      targetId: appliedOp.targetId,
      riskLevel: "medium" as const,
      beforeSnapshot: appliedOp.beforeSnapshot as Record<string, unknown>,
      afterSnapshot: appliedOp.afterSnapshot as Record<string, unknown>,
      compensationStrategy: appliedOp.compensationStrategy,
      planFingerprint: repair.planFingerprint,
      risks: [],
      summary: "",
    };

    const healthy = await op
      .verify(plan, {
        workspaceId: repair.workspaceId,
        userId: repair.userId,
        finding: { findingId: "", faultCode: "", domain: "", severity: "", state: "" },
      })
      .catch(() => false);

    if (healthy) {
      await prisma.configDoctorRepair.update({
        where: { repairId: repair.repairId },
        data: { status: "closed", closedAt: new Date() },
      });
      summary.closed += 1;
    } else {
      const result = await rollbackRepair({
        repairId: repair.repairId,
        workspaceId: repair.workspaceId,
        actor: "cron.config-doctor-postcheck",
        reason: "postcheck 复检未通过",
        trigger: "auto",
      });
      if (result.ok) summary.rolledBack += 1;
    }
  }

  return summary;
}
