import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { AppException } from "@/lib/server/exceptions";
import type { Prisma } from "@/generated/prisma-v3/client";
import { isCheckpointExpired } from "@orrix/agent-os/event-contracts";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import type {
  HumanApprovalCheckpoint,
  ApprovalDecision,
  ApprovalTriggerReason,
} from "@orrix/agent-os/event-contracts";
import type { RiskLevel, AutomationLevel } from "@orrix/agent-os/event-contracts";

// 超时时间顶层常量（AGENTS.md / 硬约束要求不得硬编码）
export const PROPOSAL_APPROVAL_EXPIRY_MS = 72 * 60 * 60 * 1000; // 72 小时
export const HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 小时
// 顶层常量：风险等级到审计风险等级的映射（去除重复逻辑）
export const RISK_LEVEL_MAP: Record<string, 'low' | 'medium' | 'high'> = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  critical: 'high',
};

export interface AuditInput {
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  detail?: string;
  riskLevel?: 'low' | 'medium' | 'high';
  workspaceId: string;
  contextSnapshot?: Record<string, unknown>;
  /** AGENTS.md §v3.28 四层日志链顶层关联约定：必须作为顶层字段传递，不得仅隐藏在 contextSnapshot 中 */
  workflowRunId?: string;
  /** M11.1 发现#3：端到端 traceId（与 ConnectorLease.traceId 对齐；贯穿 lease→approval→AuditLog） */
  traceId?: string;
}

export interface ApprovalDeps {
  writeAuditLog: (input: AuditInput) => Promise<void>;
  // P1-B 实现：提案执行放行后调用 canary 灰度
  triggerCanary?: (proposalId: string) => Promise<void>;
  // P1-A 实现：approval 通过后立即触发快照
  recordProposalSnapshot?: (proposalId: string) => Promise<void>;
  /**
   * v3.44.x：L3/L4 二次确认门禁。
   * - 注入后，`decideApprovalCheckpoint` 在校验完存在/已决/过期/越权后、写 DB 之前会调用一次。
   * - 返回 `{ ok: false, response }` 时抛 `ApprovalConfirmationRequiredError`，调用方需 catch 并把 `response` 原样返回给前端。
   * - 未注入时视为「已确认」（向后兼容；旧测试与脚本无需修改）。
   */
  runL3Gate?: (input: {
    automationLevel: string;
    riskLevel: string;
    confirmed: boolean;
    actionName: string;
  }) => Promise<{ ok: true } | { ok: false; response: Response }>;
  /**
   * AI 安全自动审批钩子（可选）。
   * 注入后，createApprovalCheckpoint 在创建 pending 记录前会先调用此钩子。
   * - verdict='auto-approved'：直接写入 'auto-approved' 状态，跳过 pending（L3 以下 + 过渡性审批）
   * - verdict='escalate'：写入 'pending' 状态，等人类审批（L4/critical 由 ai-safety 硬门禁拒绝）
   *
   * 安全保障（ai-safety 模块）：
   * - L4 / critical / 不可逆动作绝对禁止 AI 自动审批
   * - 所有 AI 自动审批记录审计日志（actor='ai-safety'）
   * - 人类始终保留 override 能力
   */
  tryAiSafetyAutoApprove?: (input: {
    triggerReason: ApprovalTriggerReason;
    riskLevel: RiskLevel;
    automationLevel: string;
    actionSummary: string;
    workspaceId: string;
  }) => Promise<{
    verdict: "auto-approved" | "escalate";
    reason: string;
    assessedAt: string;
    assessor: string;
  }>;
}

const defaultDeps: ApprovalDeps = {
  writeAuditLog: async (input) => {
    const { writeAuditLog } = await import("./audit");
    await writeAuditLog(input);
  },
  // AI 安全自动审批钩子（v3.44.x：简化审批流程，L3以下+过渡性审批由 AI 安全机制审批）
  // —— lazy import 避免循环依赖；生产路径所有未显式覆盖 deps 的 createApprovalCheckpoint
  //    调用点都会启用 AI 自动审批；L4/critical 由 auto-approve-policy 硬门禁拒绝。
  // —— 测试路径通过 vi.mock 替换整个 approval 模块或显式传入 deps 覆盖，不受影响。
  tryAiSafetyAutoApprove: async (input) => {
    const { tryAiSafetyAutoApprove } = await import("./ai-safety");
    return tryAiSafetyAutoApprove(input);
  },
};

// ==============================
// 异常类型定义
// ==============================

export class ApprovalNotFoundError extends Error {
  constructor(checkpointId: string) {
    super(`ApprovalCheckpoint not found: ${checkpointId}`);
    this.name = 'ApprovalNotFoundError';
  }
}

// 2026-10-17 审批流简化：终态异常改继承 AppException —— 此前为裸 Error，
// 被 withRBAC 兜底成 500「服务器内部错误」，前端无法区分「已处理/已过期」，
// 用户只能反复重试。现按语义状态码透出（409 已处理 / 410 已过期 / 403 非授权签字人），
// 且 message 用中文直达原因（审批中心正则 `超时|过期|已决定` 可命中显示「立即刷新」）。

export class ApprovalAlreadyDecidedError extends AppException {
  constructor(checkpointId: string, currentDecision: string) {
    super(
      'APPROVAL_ALREADY_DECIDED',
      `该审批已被处理（当前状态：${currentDecision}），无需重复决策`,
      409,
      { checkpointId, currentDecision },
    );
    this.name = 'ApprovalAlreadyDecidedError';
  }
}

export class ApprovalExpiredError extends AppException {
  constructor(checkpointId: string) {
    super(
      'APPROVAL_EXPIRED',
      '该审批已超时过期，请刷新列表查看最新状态',
      410,
      { checkpointId },
    );
    this.name = 'ApprovalExpiredError';
  }
}

export class UnauthorizedSignerError extends AppException {
  constructor(checkpointId: string, signer: string) {
    super(
      'APPROVAL_UNAUTHORIZED_SIGNER',
      '当前账户不在该审批的授权签字人名单中',
      403,
      { checkpointId, signer },
    );
    this.name = 'UnauthorizedSignerError';
  }
}

/**
 * v3.44.x：L3 高风险动作未携带 confirm=true 时抛出。
 * 路由层 catch 后直接将 `response` 原样返回给客户端（与 `checkAutomationGate` 的 409+requiresConfirmation 形态保持一致）。
 */
export class ApprovalConfirmationRequiredError extends Error {
  readonly response: Response;
  constructor(response: Response) {
    super('需要二次确认');
    this.name = 'ApprovalConfirmationRequiredError';
    this.response = response;
  }
}

// ==============================
// 辅助类型转换函数
// ==============================

interface DbApprovalCheckpoint {
  checkpointId: string;
  taskId?: string | null;
  workflowRunId?: string | null;
  proposalId?: string | null;
  workspaceId: string;
  decision: string;
  triggerReason: string;
  requestedAt: Date;
  decidedAt?: Date | null;
  decidedBy?: string | null;
  expiresAt: Date;
  riskLevel: string;
  automationLevel: string;
  actionSummary: string;
  inputSnapshot: unknown;
  policySnapshotVersion: string;
  requiredSigners?: string | null;
  signedList?: string | null;
  // M4 content-factory 域扩展列（全可空）
  entityType?: string | null;
  entityId?: string | null;
  requestedBy?: string | null;
  reviewComment?: string | null;
  checklist?: unknown;
}

function mapDbToCheckpoint(dbRecord: DbApprovalCheckpoint): HumanApprovalCheckpoint {
  let requiredSigners: string[] | undefined = undefined;
  let signedList: string[] | undefined = undefined;
  try {
    if (dbRecord.requiredSigners) {
      requiredSigners = JSON.parse(dbRecord.requiredSigners);
    }
    if (dbRecord.signedList) {
      signedList = JSON.parse(dbRecord.signedList);
    }
  } catch {}

  return {
    checkpointId: dbRecord.checkpointId,
    taskId: dbRecord.taskId ?? undefined,
    workflowRunId: dbRecord.workflowRunId ?? undefined,
    proposalId: dbRecord.proposalId ?? undefined,
    workspaceId: dbRecord.workspaceId,
    decision: dbRecord.decision as ApprovalDecision,
    triggerReason: dbRecord.triggerReason as ApprovalTriggerReason,
    requestedAt: dbRecord.requestedAt,
    decidedAt: dbRecord.decidedAt ?? undefined,
    decidedBy: dbRecord.decidedBy ?? undefined,
    expiresAt: dbRecord.expiresAt,
    riskLevel: dbRecord.riskLevel as RiskLevel,
    automationLevel: dbRecord.automationLevel as AutomationLevel,
    actionSummary: dbRecord.actionSummary,
    inputSnapshot: dbRecord.inputSnapshot as Record<string, unknown>,
    policySnapshotVersion: dbRecord.policySnapshotVersion,
    requiredSigners,
    signedList,
    // M4 扩展列映射（checklist 为 Json 列，驱动层已反序列化为对象）
    entityType: dbRecord.entityType ?? undefined,
    entityId: dbRecord.entityId ?? undefined,
    requestedBy: dbRecord.requestedBy ?? undefined,
    reviewComment: dbRecord.reviewComment ?? undefined,
    checklist: Array.isArray(dbRecord.checklist)
      ? (dbRecord.checklist as HumanApprovalCheckpoint['checklist'])
      : undefined,
  };
}

// ==============================
// 核心审批函数实现
// ==============================

export interface CreateApprovalCheckpointInput extends Omit<HumanApprovalCheckpoint, 'checkpointId' | 'requestedAt' | 'decision' | 'taskId' | 'workflowRunId' | 'proposalId'> {
  creator?: string;
  /** 可选自定义 checkpointId（幂等查重，如 SkillDraft 关联的 acp- 前缀 ID） */
  checkpointId?: string;
  /** 关联任务 ID（与 DB 列一致，允许显式 null） */
  taskId?: string | null;
  /** 关联工作流运行 ID（与 DB 列一致，允许显式 null） */
  workflowRunId?: string | null;
  /** 关联提案 ID（与 DB 列一致，允许显式 null） */
  proposalId?: string | null;
}

/**
 * 创建人工审批检查点
 */
export async function createApprovalCheckpoint(
  input: CreateApprovalCheckpointInput,
  deps?: ApprovalDeps
): Promise<HumanApprovalCheckpoint> {
  const activeDeps = { ...defaultDeps, ...deps };
  
  // 支持在 input 中传递自定义的 checkpointId，方便幂等查重
  const checkpointId = input.checkpointId || `acp-${crypto.randomUUID()}`;

  // 0. 幂等查重：若 checkpointId 已存在且匹配，则直接返回
  const existing = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId }
  });
  if (existing) {
    return mapDbToCheckpoint(existing);
  }

  // 0.5. AI 安全自动审批尝试（L3 以下 + 过渡性审批可由 AI 自动审批，L4/critical 留给人类）
  if (activeDeps.tryAiSafetyAutoApprove) {
    const aiDecision = await activeDeps.tryAiSafetyAutoApprove({
      triggerReason: input.triggerReason,
      riskLevel: input.riskLevel,
      automationLevel: input.automationLevel,
      actionSummary: input.actionSummary,
      workspaceId: input.workspaceId,
    });
    if (aiDecision.verdict === "auto-approved") {
      // 直接写入 'auto-approved' 状态，跳过 pending
      const aiRecord = await prisma.approvalCheckpoint.create({
        data: {
          checkpointId,
          workspaceId: input.workspaceId,
          taskId: input.taskId ?? null,
          workflowRunId: input.workflowRunId ?? null,
          proposalId: input.proposalId ?? null,
          decision: 'auto-approved',
          decidedAt: new Date(),
          decidedBy: 'ai-safety',
          triggerReason: input.triggerReason,
          riskLevel: input.riskLevel,
          automationLevel: input.automationLevel,
          actionSummary: input.actionSummary,
          inputSnapshot: input.inputSnapshot as Prisma.InputJsonValue,
          policySnapshotVersion: input.policySnapshotVersion,
          expiresAt: input.expiresAt,
          requiredSigners: input.requiredSigners ? JSON.stringify(input.requiredSigners) : null,
          signedList: input.requiredSigners ? JSON.stringify([]) : null,
          // M4 扩展列落库
          entityType: input.entityType ?? null,
          entityId: input.entityId ?? null,
          requestedBy: input.requestedBy ?? input.creator ?? null,
          checklist: (input.checklist as Prisma.InputJsonValue) ?? null,
        },
      });
      // 写入审计日志（使用 APPROVAL_GRANTED + actor='ai-safety'，记录 AI 决策上下文）
      await activeDeps.writeAuditLog({
        actor: 'ai-safety',
        action: AuditAction.APPROVAL_GRANTED,
        targetType: 'approval',
        targetId: checkpointId,
        detail: `AI 安全机制自动审批通过: ${input.actionSummary}（原因: ${aiDecision.reason}）`,
        riskLevel: RISK_LEVEL_MAP[input.riskLevel] || 'medium',
        workspaceId: input.workspaceId,
        workflowRunId: input.workflowRunId ?? undefined,
        contextSnapshot: {
          checkpointId,
          riskLevel: input.riskLevel,
          actionType: input.actionSummary,
          aiSafetyDecision: aiDecision,
        },
      });
      return mapDbToCheckpoint(aiRecord);
    }
    // verdict='escalate' → 继续走 pending 流程（人类审批）
  }

  // 1. 写入数据库记录
  const dbRecord = await prisma.approvalCheckpoint.create({
    data: {
      checkpointId,
      workspaceId: input.workspaceId,
      taskId: input.taskId ?? null,
      workflowRunId: input.workflowRunId ?? null,
      proposalId: input.proposalId ?? null,
      decision: 'pending',
      triggerReason: input.triggerReason,
      riskLevel: input.riskLevel,
      automationLevel: input.automationLevel,
      actionSummary: input.actionSummary,
      inputSnapshot: input.inputSnapshot as Prisma.InputJsonValue,
      policySnapshotVersion: input.policySnapshotVersion,
      expiresAt: input.expiresAt,
      requiredSigners: input.requiredSigners ? JSON.stringify(input.requiredSigners) : null,
      signedList: input.requiredSigners ? JSON.stringify([]) : null,
      // M4 扩展列落库
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      requestedBy: input.requestedBy ?? input.creator ?? null,
      checklist: (input.checklist as Prisma.InputJsonValue) ?? null,
    },
  });

  // 2. 写入审计日志 (action: AuditAction.APPROVAL_REQUESTED)
  await activeDeps.writeAuditLog({
    actor: input.creator || 'system',
    action: AuditAction.APPROVAL_REQUESTED,
    targetType: 'approval',
    targetId: checkpointId,
    detail: input.actionSummary,
    riskLevel: RISK_LEVEL_MAP[input.riskLevel] || 'medium',
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId ?? undefined,
    contextSnapshot: { checkpointId, riskLevel: input.riskLevel, actionType: input.actionSummary }
  });

  return mapDbToCheckpoint(dbRecord);
}

/**
 * 审批人做出决策
 */
export async function decideApprovalCheckpoint(
  checkpointId: string,
  decision: 'approved' | 'rejected' | 'changes_requested',
  decidedBy: string,
  reasonOrDeps?: string | ApprovalDeps,
  deps?: ApprovalDeps,
  opts?: { confirmed?: boolean },
): Promise<HumanApprovalCheckpoint> {
  let reason: string | undefined = undefined;
  let activeDeps = defaultDeps;
  if (typeof reasonOrDeps === 'string') {
    reason = reasonOrDeps;
    if (deps) activeDeps = { ...defaultDeps, ...deps };
  } else if (reasonOrDeps && typeof reasonOrDeps === 'object') {
    activeDeps = { ...defaultDeps, ...reasonOrDeps };
  } else if (deps) {
    // reasonOrDeps 为 undefined，但第 5 参数 deps 仍然存在（如全票通过测试注入 hooks）
    activeDeps = { ...defaultDeps, ...deps };
  }

  // 1. 查询是否存在
  const record = await prisma.approvalCheckpoint.findUnique({
    where: { checkpointId },
  });

  if (!record) {
    throw new ApprovalNotFoundError(checkpointId);
  }

  // 2. 检查是否已经是已决状态
  if (record.decision !== 'pending') {
    if (record.decision === decision) {
      // 决策相同，幂等成功，直接返回，不抛错
      return mapDbToCheckpoint(record);
    }
    throw new ApprovalAlreadyDecidedError(checkpointId, record.decision);
  }

  // 3. 检查是否超时失效
  const checkpoint = mapDbToCheckpoint(record);
  if (isCheckpointExpired(checkpoint)) {
    // 更新为 expired 状态
    await prisma.approvalCheckpoint.update({
      where: { checkpointId },
      data: { decision: 'expired' },
    });

    await activeDeps.writeAuditLog({
      actor: 'system',
      action: AuditAction.APPROVAL_EXPIRED,
      targetType: 'approval',
      targetId: checkpointId,
      detail: `审批超时失效，已拒绝该审批决策: ${checkpoint.actionSummary}`,
      riskLevel: RISK_LEVEL_MAP[checkpoint.riskLevel] || 'medium',
      workspaceId: checkpoint.workspaceId,
      workflowRunId: checkpoint.workflowRunId ?? undefined,
    });

    throw new ApprovalExpiredError(checkpointId);
  }

  // 3.5 多签越权检查
  const requiredList: string[] = checkpoint.requiredSigners || [];
  const signed: string[] = checkpoint.signedList || [];
  if (requiredList.length > 0) {
    if (!requiredList.includes(decidedBy)) {
      throw new UnauthorizedSignerError(checkpointId, decidedBy);
    }
  }

  // 3.6 L3/L4 二次确认门禁（v3.44.x）
  // —— 必须在多签/已决/过期校验之后、DB 写之前。
  // —— 未注入 runL3Gate 时视为「已确认」（向后兼容），注入后未传 confirm=true 则 409。
  if (activeDeps.runL3Gate) {
    const gate = await activeDeps.runL3Gate({
      automationLevel: checkpoint.automationLevel,
      riskLevel: checkpoint.riskLevel,
      confirmed: !!opts?.confirmed,
      actionName: `审批决策：${checkpoint.actionSummary}`,
    });
    if (!gate.ok) {
      throw new ApprovalConfirmationRequiredError(gate.response);
    }
  }

  // 4. 一票否决分支：拒绝 (rejected) 直接终止
  if (decision === 'rejected') {
    const updatedRecord = await prisma.approvalCheckpoint.update({
      where: { checkpointId },
      data: {
        decision: 'rejected',
        decidedAt: new Date(),
        decidedBy,
        reviewComment: reason,
      },
    });

    await activeDeps.writeAuditLog({
      actor: decidedBy,
      action: AuditAction.APPROVAL_REJECTED,
      targetType: 'approval',
      targetId: checkpointId,
      detail: `审批决策: [rejected]。${reason ? `拒绝原因: ${reason}。` : ''}审批摘要: ${checkpoint.actionSummary}`,
      riskLevel: RISK_LEVEL_MAP[checkpoint.riskLevel] || 'medium',
      workspaceId: checkpoint.workspaceId,
      workflowRunId: checkpoint.workflowRunId ?? undefined,
      contextSnapshot: { checkpointId, decidedBy, reason }
    });

    // 联动工作流恢复执行：如果有关联的工作流运行，则拒绝并取消
    if (updatedRecord.workflowRunId) {
      const { resumeWorkflowRun } = await import('./workflow/runtime-engine')
      try {
        await resumeWorkflowRun(updatedRecord.workflowRunId, checkpoint.workspaceId, false, decidedBy)
      } catch (err) {
        const e = err as { name?: string; message?: string }
        if (e.name !== 'WorkflowRunNotFoundError' && !e.message?.includes('not found')) {
          throw err
        }
      }
    }

    // v3.44.03-dev: 联动拒绝 L4 SkillBinding（pending → rejected）
    await rejectSkillBindingByApproval(checkpointId, decidedBy);

    // M2-B: 联动同步 Brief 裁决状态（targetKind=brief → rejected）
    await syncBriefDecisionByApproval(checkpointId, decidedBy, 'rejected');

    // M4: 联动同步 PublishTask 发布审核状态（targetKind=publish → rejected）
    await syncPublishDecisionByApproval(checkpointId, decidedBy, 'rejected');

    return mapDbToCheckpoint(updatedRecord);
  }

  // 4.5 M4 退回修订分支：changes_requested（终态；发布审核等场景由审批人发起）
  // 语义：审批点以 changes_requested 终结，业务实体（如 PublishTask）由联动层回退到可修订状态
  if (decision === 'changes_requested') {
    const updatedRecord = await prisma.approvalCheckpoint.update({
      where: { checkpointId },
      data: {
        decision: 'changes_requested',
        decidedAt: new Date(),
        decidedBy,
        reviewComment: reason,
      },
    });

    await activeDeps.writeAuditLog({
      actor: decidedBy,
      action: AuditAction.APPROVAL_DECISION,
      targetType: 'approval',
      targetId: checkpointId,
      detail: `审批决策: [changes_requested]。${reason ? `修订意见: ${reason}。` : ''}审批摘要: ${checkpoint.actionSummary}`,
      riskLevel: RISK_LEVEL_MAP[checkpoint.riskLevel] || 'medium',
      workspaceId: checkpoint.workspaceId,
      workflowRunId: checkpoint.workflowRunId ?? undefined,
      contextSnapshot: { checkpointId, decidedBy, reason },
    });

    // M4: 联动同步 PublishTask 发布审核状态（targetKind=publish → changes_requested，任务回退 DRAFT）
    await syncPublishDecisionByApproval(checkpointId, decidedBy, 'changes_requested');

    return mapDbToCheckpoint(updatedRecord);
  }

  // 5. 同意分支 (approved)
  if (requiredList.length > 0) {
    // 多人串联审批流
    if (signed.includes(decidedBy)) {
      return checkpoint; // 已经签过字，直接幂等返回
    }

    const newSigned = [...signed, decidedBy];
    const allApproved = requiredList.every((signer) => newSigned.includes(signer));

    if (allApproved) {
      // 所有人已全部同意 → 完成决策
      const updatedRecord = await prisma.approvalCheckpoint.update({
        where: { checkpointId },
        data: {
          decision: 'approved',
          decidedAt: new Date(),
          decidedBy,
          signedList: JSON.stringify(newSigned),
          reviewComment: reason,
        },
      });

      await activeDeps.writeAuditLog({
        actor: decidedBy,
        action: AuditAction.APPROVAL_GRANTED,
        targetType: 'approval',
        targetId: checkpointId,
        detail: `审批决策: [approved] (多人全票通过)。审批摘要: ${checkpoint.actionSummary}`,
        riskLevel: RISK_LEVEL_MAP[checkpoint.riskLevel] || 'medium',
        workspaceId: checkpoint.workspaceId,
        workflowRunId: checkpoint.workflowRunId ?? undefined,
        contextSnapshot: { checkpointId, decidedBy, requiredSigners: requiredList, signedList: newSigned }
      });

      // 联动工作流恢复执行：如果是工作流审批，批准并恢复运行
      if (updatedRecord.workflowRunId) {
        const { resumeWorkflowRun } = await import('./workflow/runtime-engine')
        try {
          await resumeWorkflowRun(updatedRecord.workflowRunId, checkpoint.workspaceId, true, decidedBy)
        } catch (err) {
          const e = err as { name?: string; message?: string }
          if (e.name !== 'WorkflowRunNotFoundError' && !e.message?.includes('not found')) {
            throw err
          }
        }
      }

      // 触发快照与 canary 灰度
      if (updatedRecord.proposalId) {
        if (activeDeps.recordProposalSnapshot) {
          await activeDeps.recordProposalSnapshot(updatedRecord.proposalId);
        }
        if (activeDeps.triggerCanary) {
          await activeDeps.triggerCanary(updatedRecord.proposalId);
        }
      }

      // M11.1 发现#3：联动激活 pending_approval 状态的 ConnectorLease
      await activateConnectorLeaseByApproval(checkpointId, decidedBy, activeDeps);

      // P1-4: 联动执行已审批的 connector setup（恢复冻结的 intent）
      await executeApprovedConnectorSetupIfAny(checkpointId, checkpoint.workspaceId, decidedBy);

      // 2026-10-30: 联动激活「连接器激活审批单」（OAuth 授权后 / 新建连接器的 L3/L4 激活门禁）
      await activateConnectorByApproval(checkpointId, checkpoint.workspaceId, decidedBy);

      // v3.44.03-dev: 联动激活 L4 SkillBinding（pending → approved，恢复可调度）
      await activateSkillBindingByApproval(checkpointId, decidedBy);

      // v3.44.08-dev: 联动应用连接器绑定提案（connector_policy → Agent.bindConnectors）
      await applyConnectorBindingByApproval(checkpointId, decidedBy);

      // v3.44.08-dev: 联动落盘待审批的 MemoryPolicy（memory.policy.change → Workspace.memoryPolicy）
      await syncMemoryPolicyByApproval(checkpointId, decidedBy);

      // M2-B: 联动同步 Brief 裁决状态（targetKind=brief → approved）
      await syncBriefDecisionByApproval(checkpointId, decidedBy, 'approved');

      // M4: 联动同步 PublishTask 发布审核状态（targetKind=publish → approved）
      await syncPublishDecisionByApproval(checkpointId, decidedBy, 'approved');

      return mapDbToCheckpoint(updatedRecord);
    } else {
      // 还有人未签名 → 记录当前签名，保持 pending 状态
      const updatedRecord = await prisma.approvalCheckpoint.update({
        where: { checkpointId },
        data: {
          signedList: JSON.stringify(newSigned),
        },
      });

      await activeDeps.writeAuditLog({
        actor: decidedBy,
        action: AuditAction.APPROVAL_SIGNED,
        targetType: 'approval',
        targetId: checkpointId,
        detail: `审批人 ${decidedBy} 已签字同意，当前进度: [${newSigned.length}/${requiredList.length}]，等待其他人审批。`,
        riskLevel: RISK_LEVEL_MAP[checkpoint.riskLevel] || 'medium',
        workspaceId: checkpoint.workspaceId,
        workflowRunId: checkpoint.workflowRunId ?? undefined,
        contextSnapshot: { checkpointId, decidedBy, requiredSigners: requiredList, signedList: newSigned }
      });

      return mapDbToCheckpoint(updatedRecord);
    }
  } else {
    // 经典单人一键审批
    const updatedRecord = await prisma.approvalCheckpoint.update({
      where: { checkpointId },
      data: {
        decision: 'approved',
        decidedAt: new Date(),
        decidedBy,
        reviewComment: reason,
      },
    });

    await activeDeps.writeAuditLog({
      actor: decidedBy,
      action: AuditAction.APPROVAL_GRANTED,
      targetType: 'approval',
      targetId: checkpointId,
      detail: `审批决策: [approved]。审批摘要: ${checkpoint.actionSummary}`,
      riskLevel: RISK_LEVEL_MAP[checkpoint.riskLevel] || 'medium',
      workspaceId: checkpoint.workspaceId,
      workflowRunId: checkpoint.workflowRunId ?? undefined,
      contextSnapshot: { checkpointId, decidedBy }
    });

    // 联动工作流恢复执行：如果是工作流审批，批准并恢复运行
    if (updatedRecord.workflowRunId) {
      const { resumeWorkflowRun } = await import('./workflow/runtime-engine')
      try {
        await resumeWorkflowRun(updatedRecord.workflowRunId, checkpoint.workspaceId, true, decidedBy)
      } catch (err) {
        const e = err as { name?: string; message?: string }
        if (e.name !== 'WorkflowRunNotFoundError' && !e.message?.includes('not found')) {
          throw err
        }
      }
    }

    // 触发快照与 canary 灰度
    if (updatedRecord.proposalId) {
      if (activeDeps.recordProposalSnapshot) {
        await activeDeps.recordProposalSnapshot(updatedRecord.proposalId);
      }
      if (activeDeps.triggerCanary) {
        await activeDeps.triggerCanary(updatedRecord.proposalId);
      }
    }

    // M11.1 发现#3：联动激活 pending_approval 状态的 ConnectorLease
    await activateConnectorLeaseByApproval(checkpointId, decidedBy, activeDeps);

    // P1-4: 联动执行已审批的 connector setup（恢复冻结的 intent）
    await executeApprovedConnectorSetupIfAny(checkpointId, checkpoint.workspaceId, decidedBy);

    // 2026-10-30: 联动激活「连接器激活审批单」（OAuth 授权后 / 新建连接器的 L3/L4 激活门禁）
    await activateConnectorByApproval(checkpointId, checkpoint.workspaceId, decidedBy);

    // v3.44.03-dev: 联动激活 L4 SkillBinding（pending → approved，恢复可调度）
    await activateSkillBindingByApproval(checkpointId, decidedBy);

    // v3.44.08-dev: 联动应用连接器绑定提案（connector_policy → Agent.bindConnectors）
    await applyConnectorBindingByApproval(checkpointId, decidedBy);

    // v3.44.08-dev: 联动落盘待审批的 MemoryPolicy（memory.policy.change → Workspace.memoryPolicy）
    await syncMemoryPolicyByApproval(checkpointId, decidedBy);

    // M2-B: 联动同步 Brief 裁决状态（targetKind=brief → approved）
    await syncBriefDecisionByApproval(checkpointId, decidedBy, 'approved');

    // M4: 联动同步 PublishTask 发布审核状态（targetKind=publish → approved）
    await syncPublishDecisionByApproval(checkpointId, decidedBy, 'approved');

    return mapDbToCheckpoint(updatedRecord);
  }
}

/**
 * M11.1 发现#3：审批通过后激活关联的 pending_approval ConnectorLease
 *
 * - 仅作用于 approvalSnapshotId === checkpointId 且 status === 'pending_approval' 的 lease
 * - 写一条 connector.lease.activated 审计，traceId 透传 ConnectorLease.traceId
 * - 0 个命中是合法的（审批流可能与 ConnectorLease 无关）
 */
async function activateConnectorLeaseByApproval(
  checkpointId: string,
  decidedBy: string,
  deps: ApprovalDeps,
): Promise<void> {
  const pendingLeases = await prisma.connectorLease.findMany({
    where: {
      approvalSnapshotId: checkpointId,
      status: 'pending_approval',
    },
    select: {
      leaseId: true,
      traceId: true,
      workspaceId: true,
    },
  });

  if (pendingLeases.length === 0) return;

  await prisma.connectorLease.updateMany({
    where: {
      approvalSnapshotId: checkpointId,
      status: 'pending_approval',
    },
    data: { status: 'active' },
  });

  for (const lease of pendingLeases) {
    await deps.writeAuditLog({
      actor: decidedBy,
      action: 'connector.lease.activated',
      targetType: 'ConnectorLease',
      targetId: lease.leaseId,
      workspaceId: lease.workspaceId,
      traceId: lease.traceId ?? undefined,
      detail: `审批 ${checkpointId} 通过后，租约 ${lease.leaseId} 从 pending_approval 激活为 active`,
      contextSnapshot: {
        approvalSnapshotId: checkpointId,
        leaseId: lease.leaseId,
        traceId: lease.traceId ?? null,
      },
    });
  }
}

/**
 * v3.44.03-dev: 审批通过后激活关联的 pending SkillBinding（L4 状态机）。
 * v3.44.08-dev: 升级为批量激活，从关联的 HarnessProposal 中取出 finalSkillIds，
 *               用于 PUT /skill-bindings 产生的多技能变更提案。
 *
 * - 仅作用于 approvalCheckpointId === checkpointId 且 approvalStatus === 'pending' 的 SkillBinding
 * - 调用 SkillBindingService.approveBindingsByCheckpoint 批量激活并同步 Agent.bindSkills
 * - 0 个命中是合法的（审批流可能与 SkillBinding 无关）
 * - 任何错误不阻断审批主流程（仅 warn 日志）
 */
async function activateSkillBindingByApproval(
  checkpointId: string,
  decidedBy: string,
): Promise<void> {
  try {
    const { SkillBindingService } = await import('./skill-binding-service')

    // v3.44.08-dev: 从关联的 HarnessProposal 中获取 finalSkillIds
    // checkpoint.inputSnapshot 包含 { proposalId, agentId, proposedSkills }
    const checkpoint = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
      select: { inputSnapshot: true },
    })
    const inputSnapshot = checkpoint?.inputSnapshot as Record<string, unknown> | null
    const proposalId = inputSnapshot?.proposalId as string | undefined

    let finalSkillIds: string[] = []
    if (proposalId) {
      const proposal = await prisma.harnessProposal.findUnique({
        where: { id: proposalId },
        select: { proposedChange: true, proposalType: true },
      })
      // v3.44.10-dev 类型守卫（P0 破坏性副作用修复）：本钩子对每个批准的 checkpoint 都会
      // 执行，但非 skill_binding 提案（connector_policy/memory_policy/…）的 proposedChange
      // 中没有 skillBindings 字段 → finalSkillIds 退化为 []。0-pending 路径一旦落盘就会把
      // Agent.bindSkills 清空（实测连接器提案批准时清空了智能体全部技能）。因此非技能提案
      // 必须在此短路，绝不触碰 bindSkills。
      if (proposal && proposal.proposalType !== 'skill_binding') {
        return
      }
      if (proposal?.proposedChange) {
        try {
          const proposedChange = typeof proposal.proposedChange === 'string'
            ? JSON.parse(proposal.proposedChange)
            : proposal.proposedChange
          finalSkillIds = Array.isArray(proposedChange?.skillBindings)
            ? proposedChange.skillBindings
            : []
        } catch {
          finalSkillIds = []
        }
      }
    }

    await SkillBindingService.approveBindingsByCheckpoint(checkpointId, decidedBy, finalSkillIds)
  } catch (err) {
    // 未找到匹配的 pending SkillBinding 是合法的（不是所有审批都关联 SkillBinding）
    // 其他错误也不阻断审批主流程（best-effort 联动）
    if (!(err as { message?: string }).message?.includes('未找到')) {
      console.warn('[approval] activateSkillBindingByApproval failed (non-blocking)', {
        checkpointId,
        decidedBy,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
}

/**
 * v3.44.08-dev: 审批通过后应用连接器绑定提案（connector_policy → Agent.bindConnectors）。
 *
 * 修复「连接器绑定提案已提交并批准，但智能体绑定列表永不生效」的闭环断点：
 * 提案创建（createConnectorBindingProposal）只写 HarnessProposal + ApprovalCheckpoint，
 * 此前审批通过后没有任何代码把 proposedChange.connectorBindings 落盘。
 *
 * - 仅当 checkpoint.inputSnapshot.proposalId 指向 connector_policy 提案时生效
 * - 0 命中是合法的（绝大多数审批检查点与连接器绑定无关）
 * - 任何错误不阻断审批主流程（best-effort 联动，仅 warn 日志）
 */
async function applyConnectorBindingByApproval(
  checkpointId: string,
  decidedBy: string,
): Promise<void> {
  try {
    const checkpoint = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
      select: { workspaceId: true, inputSnapshot: true },
    })
    if (!checkpoint) return
    const inputSnapshot = checkpoint.inputSnapshot as Record<string, unknown> | null
    const proposalRef = inputSnapshot?.proposalId
    if (typeof proposalRef !== "string" || proposalRef.length === 0) return

    // 动态导入：connector-binding-proposal-service 静态依赖本模块（createApprovalCheckpoint），
    // 静态导入会形成循环依赖（与 activateSkillBindingByApproval 同款处理）
    const { applyConnectorBindingProposalDecision } = await import(
      './connector-binding-proposal-service'
    )
    await applyConnectorBindingProposalDecision(proposalRef, checkpoint.workspaceId, decidedBy)
  } catch (err) {
    console.warn('[approval] applyConnectorBindingByApproval failed (non-blocking)', {
      checkpointId,
      decidedBy,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * v3.44.08-dev: 审批通过后落盘待生效的 MemoryPolicy（memory.policy.change 检查点）。
 *
 * 修复「topK 超阈值变更在提交瞬间已写入 Workspace.memoryPolicy、审批形同虚设」的
 * 治理反转：updatePolicy 现已延迟落盘（pending_approval 不写库），本钩子在批准后
 * 调用 MemoryPolicyService.applyByApproval 完成实际应用。
 *
 * - 仅当检查点 triggerReason=memory.policy.change 时生效，0 命中是合法的
 * - 拒绝路径无需处理（策略从未被写入）
 * - 任何错误不阻断审批主流程（best-effort 联动，仅 warn 日志）
 */
async function syncMemoryPolicyByApproval(
  checkpointId: string,
  decidedBy: string,
): Promise<void> {
  try {
    const { MemoryPolicyService } = await import('./memory-policy-service')
    await MemoryPolicyService.applyByApproval(checkpointId, decidedBy)
  } catch (err) {
    console.warn('[approval] syncMemoryPolicyByApproval failed (non-blocking)', {
      checkpointId,
      decidedBy,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/**
 * v3.44.03-dev: 审批拒绝后将关联的 pending SkillBinding 标记为 rejected。
 *
 * - 仅作用于 approvalCheckpointId === checkpointId 且 approvalStatus === 'pending' 的 SkillBinding
 * - 调用 SkillBindingService.rejectBinding 将状态从 pending → rejected
 * - 0 个命中是合法的
 * - 任何错误不阻断审批主流程（仅 warn 日志）
 */
async function rejectSkillBindingByApproval(
  checkpointId: string,
  rejectedBy: string,
): Promise<void> {
  try {
    const { SkillBindingService } = await import('./skill-binding-service')
    await SkillBindingService.rejectBinding(checkpointId, rejectedBy)
  } catch (err) {
    if (!(err as { message?: string }).message?.includes('未找到')) {
      console.warn('[approval] rejectSkillBindingByApproval failed (non-blocking)', {
        checkpointId,
        rejectedBy,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
}

/**
 * M2-B: 审批落决后同步 Brief 裁决状态（targetKind=brief）。
 *
 * - 仅作用于 inputSnapshot.targetKind === 'brief' 且含 briefId 的 checkpoint
 * - approved → brief.status='approved'（保留）；rejected → brief.status='rejected'（驳回）
 * - 状态同步复用 content-factory 的 applyBriefDecision（幂等：同决返回 / 异决 409）
 * - 0 个命中是合法的（审批流可能与 Brief 无关）
 * - 任何错误不阻断审批主流程（仅 warn 日志；decideBriefViaApproval 有补偿兜底）
 */
async function syncBriefDecisionByApproval(
  checkpointId: string,
  decidedBy: string,
  decision: 'approved' | 'rejected',
): Promise<void> {
  try {
    const checkpoint = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
      select: { workspaceId: true, inputSnapshot: true },
    });
    const inputSnapshot = checkpoint?.inputSnapshot as Record<string, unknown> | null;
    if (!checkpoint || inputSnapshot?.targetKind !== 'brief') return;
    const briefId = inputSnapshot.briefId;
    if (typeof briefId !== 'string' || briefId.length === 0) return;

    const { applyBriefDecision } = await import('./content-factory/brief-service');
    await applyBriefDecision(checkpoint.workspaceId, briefId, decision);
  } catch (err) {
    console.warn('[approval] syncBriefDecisionByApproval failed (non-blocking)', {
      checkpointId,
      decidedBy,
      decision,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * M4: 审批落决后同步 PublishTask 发布审核状态（targetKind=publish）。
 *
 * - 仅作用于 inputSnapshot.targetKind === 'publish' 且含 publishTaskId 的 checkpoint
 * - approved → task.status='READY'（可排期）；rejected → 'CANCELLED'；changes_requested → 回退 'DRAFT'
 * - 状态同步复用 content-factory 的 applyPublishDecision（幂等：同决返回 / 非法流转 400）
 * - 0 个命中是合法的（审批流可能与 PublishTask 无关）
 * - 任何错误不阻断审批主流程（仅 warn 日志；decidePublishViaApproval 有补偿兜底）
 */
async function syncPublishDecisionByApproval(
  checkpointId: string,
  decidedBy: string,
  decision: 'approved' | 'rejected' | 'changes_requested',
): Promise<void> {
  try {
    const checkpoint = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
      select: { workspaceId: true, inputSnapshot: true },
    });
    const inputSnapshot = checkpoint?.inputSnapshot as Record<string, unknown> | null;
    if (!checkpoint || inputSnapshot?.targetKind !== 'publish') return;
    const publishTaskId = inputSnapshot.publishTaskId;
    if (typeof publishTaskId !== 'string' || publishTaskId.length === 0) return;

    const { applyPublishDecision } = await import('./content-factory/publish-service');
    await applyPublishDecision(checkpoint.workspaceId, publishTaskId, decision, decidedBy);
  } catch (err) {
    console.warn('[approval] syncPublishDecisionByApproval failed (non-blocking)', {
      checkpointId,
      decidedBy,
      decision,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * P1-4: 审批通过后，检查是否有关联的 connector setup 需要恢复执行。
 * 如果 checkpoint 的 taskId 以 "connector-setup-" 开头，则调用 executeApprovedConnectorSetup。
 * 0 个命中是合法的（审批流可能与 connector setup 无关）。
 */
async function executeApprovedConnectorSetupIfAny(
  checkpointId: string,
  workspaceId: string,
  decidedBy: string,
): Promise<void> {
  const checkpoint = await prisma.approvalCheckpoint.findFirst({
    where: { checkpointId, workspaceId },
    select: { taskId: true },
  });
  if (!checkpoint?.taskId || !checkpoint.taskId.startsWith("connector-setup-")) {
    return;
  }

  try {
    const { executeApprovedConnectorSetup } = await import("@/lib/server/connector-setup-execution-service");
    await executeApprovedConnectorSetup({
      checkpointId,
      workspaceId,
      decidedBy,
    });
  } catch (err) {
    // 执行失败不阻断审批决策本身，但写审计记录
    await deps_writeAuditLog_safe(workspaceId, decidedBy, "connector.setup.execution_failed", "connector", checkpointId, err);
  }
}

/**
 * 2026-10-30：联动激活「连接器激活审批单」通过后的目标连接器。
 *
 * 适配两类审批单（actionSummary 均以 "Connector activate" 开头，来自
 * requestConnectorActivationApproval）：
 *   - OAuth 一键授权回调为 L3/L4 连接器自动创建的激活审批单（凭据已加密入库）
 *   - 新建高危连接器 / activation-approval 端点创建的激活审批单
 * 审批通过后置 status=connected 并写 connector.activate.success 审计；
 * 与 executeApprovedConnectorSetupIfAny 同模式：联动失败不阻断审批决策本身。
 */
async function activateConnectorByApproval(
  checkpointId: string,
  workspaceId: string,
  decidedBy: string,
): Promise<void> {
  try {
    const checkpoint = await prisma.approvalCheckpoint.findFirst({
      where: { checkpointId, workspaceId },
      select: { actionSummary: true, inputSnapshot: true },
    });
    if (!checkpoint?.actionSummary?.startsWith("Connector activate")) {
      return;
    }
    const snapshot = checkpoint.inputSnapshot as Record<string, unknown> | null;
    const connectorId =
      typeof snapshot?.connectorId === "string" ? snapshot.connectorId : null;
    if (!connectorId) return;
    const connector = await prisma.connector.findUnique({
      where: { id: connectorId },
      select: { id: true, name: true, status: true, workspaceId: true },
    });
    if (!connector || connector.workspaceId !== workspaceId) return;
    if (connector.status === "connected") return; // 幂等：已激活直接短路
    await prisma.connector.update({
      where: { id: connectorId },
      data: { status: "connected", lastSync: new Date().toISOString() },
    });
    const { writeAuditLog } = await import("./audit");
    await writeAuditLog({
      actor: decidedBy,
      action: "connector.activate.success",
      targetType: "Connector",
      targetId: connectorId,
      workspaceId,
      riskLevel: "medium",
      detail: `连接器「${connector.name}」激活审批已通过，自动激活（checkpointId: ${checkpointId}）`,
      contextSnapshot: { checkpointId, decidedBy, via: "approval-hook" },
    });
  } catch (err) {
    console.error("[approval] 连接器激活联动失败（不阻断审批决策）", err);
  }
}

/** 安全写审计 helper（不抛错） */
async function deps_writeAuditLog_safe(
  workspaceId: string,
  actor: string,
  action: string,
  targetType: string,
  targetId: string,
  err: unknown,
): Promise<void> {
  try {
    const { writeAuditLog } = await import("./audit");
    await writeAuditLog({
      workspaceId,
      actor,
      action,
      targetType,
      targetId,
      detail: `连接器配置审批后执行失败: ${err instanceof Error ? err.message : String(err)}`,
      riskLevel: "high",
    });
  } catch {
    // 最终兜底
  }
}

/**
 * 批量过期超时未处理的 checkpoint
 */
export async function expireStaleCheckpoints(
  workspaceId?: string,
  deps?: ApprovalDeps
): Promise<{ expired: number }> {
  const activeDeps = { ...defaultDeps, ...deps };
  const now = new Date();

  // 1. 查询所有 pending 且已超时的记录
  const staleRecords = await prisma.approvalCheckpoint.findMany({
    where: {
      decision: 'pending',
      expiresAt: { lt: now },
      ...(workspaceId ? { workspaceId } : {}),
    },
  });

  if (staleRecords.length === 0) {
    return { expired: 0 };
  }

  const ids = staleRecords.map((r) => r.checkpointId);

  // 2. 批量更新为 expired
  await prisma.approvalCheckpoint.updateMany({
    where: { checkpointId: { in: ids } },
    data: { decision: 'expired' },
  });

  // 3. 写入审计日志
  for (const record of staleRecords) {
    await activeDeps.writeAuditLog({
      actor: 'system',
      action: AuditAction.APPROVAL_EXPIRED,
      targetType: 'approval',
      targetId: record.checkpointId,
      detail: `超时未审批，自动失效拒绝: ${record.actionSummary}`,
      riskLevel: RISK_LEVEL_MAP[record.riskLevel] || 'medium',
      workspaceId: record.workspaceId,
      workflowRunId: record.workflowRunId ?? undefined,
    });
  }

  return { expired: staleRecords.length };
}

/**
 * 读取单个 checkpoint
 */
export async function getApprovalCheckpoint(
  checkpointId: string,
  workspaceId: string
): Promise<HumanApprovalCheckpoint | null> {
  const record = await prisma.approvalCheckpoint.findFirst({
    where: { checkpointId, workspaceId },
  });

  if (!record) {
    return null;
  }

  return mapDbToCheckpoint(record);
}

/**
 * 列出待审批 checkpoint
 */
export async function listPendingCheckpoints(
  workspaceId: string,
  options?: {
    riskLevel?: RiskLevel;
    triggerReason?: ApprovalTriggerReason;
    page?: number;
    pageSize?: number;
  }
): Promise<{ checkpoints: HumanApprovalCheckpoint[]; total: number }> {
  const page = options?.page ?? 1;
  const pageSize = options?.pageSize ?? 10;
  const skip = (page - 1) * pageSize;

  const whereClause: Prisma.ApprovalCheckpointWhereInput = {
    workspaceId,
    decision: 'pending',
    ...(options?.riskLevel ? { riskLevel: options.riskLevel } : {}),
    ...(options?.triggerReason ? { triggerReason: options.triggerReason } : {}),
  };

  const [records, total] = await Promise.all([
    prisma.approvalCheckpoint.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
    }),
    prisma.approvalCheckpoint.count({
      where: whereClause,
    }),
  ]);

  return {
    checkpoints: records.map(mapDbToCheckpoint),
    total,
  };
}
