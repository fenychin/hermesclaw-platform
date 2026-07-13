/**
 * AuditLog Action 枚举 —— HermesClaw 审计动作唯一真相源
 *
 * AGENTS.md §6.2 要求所有写 AuditLog 的 action 字段必须可治理检索。
 * 本文件收拢全部 action 字面量，禁止在业务代码中自由拼接 action 字符串。
 *
 * 使用方式：
 *   import { AuditAction } from "@hermesclaw/event-contracts"
 *   await writeAuditLog({ ..., action: AuditAction.TASK_DISPATCH })
 */
export const AuditAction = {
  // ─── 任务生命周期 ──────────────────────────────────
  TASK_CREATE: "task.create",
  TASK_DISPATCH: "task.dispatch",
  TASK_DISPATCH_BLOCKED: "task.dispatch.blocked",
  TASK_DISPATCHED: "task.dispatched",
  TASK_CANCEL: "task.cancel",
  TASK_UPDATE: "task.update",

  // ─── 工作流生命周期 ────────────────────────────────
  WORKFLOW_GENERATE: "workflow.generate",
  WORKFLOW_RUN: "workflow.run",
  WORKFLOW_STARTED: "workflow.started",
  WORKFLOW_RUN_STARTED: "workflow.run.started",
  WORKFLOW_RUN_COMPLETED: "workflow.run.completed",
  WORKFLOW_RUN_ERROR: "workflow.run.error",
  WORKFLOW_RUN_FAIL: "workflow.run.fail",
  STEP_RETRY: "step.retry",
  RUN_COMPLETED: "run.completed",

  // ─── 模型路由 ──────────────────────────────────────
  MODEL_ROUTE: "model.route",

  // ─── 连接器执行 ────────────────────────────────────
  CONNECTOR_EXECUTE: "connector.execute",
  CONNECTOR_CREATE: "connector.create",
  CONNECTOR_DELETE: "delete.connector",
  CONNECTOR_TEST: "connector.test",
  CONNECTOR_AUTHORIZE: "connector.authorize",
  CONNECTOR_INITIALIZED: "connector.initialized",
  CONNECTOR_LEASE_ACQUIRED: "connector.lease.acquired",
  CONNECTOR_LEASE_REVOKED: "connector.lease.revoked",
  CONNECTOR_EMAIL_SYNC: "connector.email.sync",
  CONNECTOR_EMAIL_SYNC_FAILED: "connector.email.sync.failed",
  EMAIL_SENT: "email.sent",
  EMAIL_FAILED: "email.failed",
  EMAIL_TEMPLATE_WARNING: "email.template.warning",

  // ─── 提案生命周期 ──────────────────────────────────
  PROPOSAL_CREATE: "proposal.create",
  PROPOSAL_APPROVE: "proposal.approve",
  PROPOSAL_REJECT: "proposal.reject",
  PROPOSAL_ROLLBACK: "proposal.rollback",
  PROPOSAL_VIEW: "proposal.view",
  PROPOSAL_GENERATION_FALLBACK: "proposal.generation.fallback",
  EVOLUTION_LOG_FAIL: "evolution.log.fail",
  EVOLUTION_PROPOSAL_ADOPTED: "evolution.proposal.adopted",
  EVOLUTION_PROPOSAL_REJECTED: "evolution.proposal.rejected",

  // ─── 审批生命周期 ──────────────────────────────────
  APPROVAL_REQUESTED: "approval.requested",
  APPROVAL_GRANTED: "approval.granted",
  APPROVAL_REJECTED: "approval.rejected",
  APPROVAL_EXPIRED: "approval.expired",
  APPROVAL_SIGNED: "approval.signed",
  APPROVAL_VERIFIED: "approval.verified",
  /** 审批检查点最终决策审计（high/critical 风险强写） */
  APPROVAL_DECISION: "approval.decision",
  /** 审批通过后 WorkflowRun 唤醒失败的兜底审计 */
  WORKFLOW_RESUME_FAILED: "workflow.resume.failed",

  // ─── 自动化级别变更 ────────────────────────────────
  AUTOMATION_LEVEL_CHANGE: "automation.level.change",

  // ─── 行业包生命周期 ────────────────────────────────
  INDUSTRY_PACK_INSTALL: "industry.pack.install",
  INDUSTRY_PACK_ACTIVATE: "industry.pack.activate",
  PACK_INSTALL_STARTED: "pack.install.started",
  PACK_INSTALL_WARNING: "pack.install.warning",

  // ─── 灰度 / Canary ──────────────────────────────────
  CANARY_STARTED: "canary.started",
  CANARY_PROMOTED: "canary.promoted",
  CANARY_ABORTED: "canary.aborted",
  CANARY_AMBIGUOUS: "canary.ambiguous",
  /** Canary 启动失败兜底审计（如 ProposalNotApprovedError / Snapshot 缺失等） */
  CANARY_START_FAILED: "canary.start.failed",
  /** Canary 启动被跳过（如 proposal 不存在 / snapshot==null / ProposalAlreadyApproved 等前置条件不满足） */
  CANARY_SKIPPED: "canary.skipped",
  HARNESS_CANARY_STARTED: "harness.canary.started",
  HARNESS_CANARY_ACTIVATED: "harness.canary.activated",

  // ─── 回滚 ──────────────────────────────────────────
  HARNESS_ROLLBACK_STARTED: "harness.rollback.started",
  HARNESS_ROLLBACK_EXECUTED: "harness.rollback.executed",
  HARNESS_ROLLBACK_COMPLETED: "harness.rollback.completed",
  HARNESS_ROLLBACK_FAILED: "harness.rollback.failed",
  ROLLBACK_PROPOSAL: "rollback.proposal",

  // ─── 快照 ──────────────────────────────────────────
  HARNESS_SNAPSHOT_CREATED: "harness.snapshot.created",
  HARNESS_SNAPSHOT_RESTORED: "harness.snapshot.restored",

  // ─── 能力注册 ──────────────────────────────────────
  CAPABILITY_REGISTERED: "capability.registered",
  CAPABILITY_HEALTH_DEGRADED: "capability.health.degraded",
  CAPABILITY_WARNING: "capability.warning",
  CAPABILITY_YANKED: "capability.yanked",
  CAPABILITY_BOUND: "capability.bound",
  CAPABILITY_BINDING_NOT_FOUND: "capability.binding.not_found",

  // ─── 智能体 ────────────────────────────────────────
  AGENT_CREATE: "agent.create",
  AGENT_CREATED: "agent.created",
  AGENT_EXECUTE: "agent.execute",
  AGENT_WIZARD_INTENT_PARSED: "wizard.intent.parsed",
  AGENT_PROPOSE: "agent.propose",
  AGENT_DELETE: "delete.agent",
  AGENT_BOUNDARY_VIOLATION: "agent.boundary_violation",
  AGENT_BOUNDARY_UPDATE: "update.agent.boundary",

  // ─── 技能 ──────────────────────────────────────────
  SKILL_CREATE: "skill.create",
  SKILL_DELETE: "skill.delete",
  SKILL_UPDATE: "skill.update",
  SKILL_INSTALL: "skill.install",
  SKILL_TEST: "skill.test",
  SKILL_BIND_PROPOSAL: "skill.bind.proposal",

  // ─── 工具注册 ──────────────────────────────────────
  REGISTER_TOOL: "register.tool",
  GRANT_TOOL: "grant.tool",

  // ─── 记忆 ──────────────────────────────────────────
  CREATE_MEMORY: "create.memory",
  DELETE_MEMORY: "delete.memory",
  UPDATE_MEMORY: "update.memory",
  MERGE_MEMORY: "merge.memory",
  MEMORY_CREATED: "memory.created",
  MEMORY_DELETED: "memory.deleted",
  MEMORY_UPDATED: "memory.updated",
  MEMORY_ARCHIVED: "memory.archived",
  COMPRESS_MEMORY: "compress.memory",

  // ─── 会话 ──────────────────────────────────────────
  CHAT_STARTED: "chat.started",
  CONVERSATION_CREATE: "conversation.create",
  CONVERSATION_MESSAGE: "conversation.message",
  CONVERSATION_UPDATE: "conversation.update",

  // ─── 项目 ──────────────────────────────────────────
  PROJECT_CREATED: "project.created",
  PROJECT_UPDATE: "project.update",
  PROJECT_DELETE: "project.delete",

  // ─── 文件 ──────────────────────────────────────────
  FILE_UPLOAD: "file.upload",

  // ─── 评估 ──────────────────────────────────────────
  EVAL_STARTED: "EvalStarted",
  EVAL_COMPLETED: "EvalCompleted",
  EVAL_ANOMALY_DETECTED: "EvalAnomalyDetected",
  EVAL_PROPOSAL_TRIGGERED: "EvalProposalTriggered",
  EVAL_PROPOSAL_FAILED: "EvalProposalFailed",

  // ─── knowledge gap ─────────────────────────────────
  KNOWLEDGE_GAP_CREATED: "knowledge_gap.created",

  // ─── 报告 ──────────────────────────────────────────
  REPORT_GENERATE: "report.generate",

  // ─── 成员管理 ──────────────────────────────────────
  MEMBER_INVITE: "member.invite",
  MEMBER_REMOVE: "member.remove",
  MEMBER_ROLE_CHANGE: "member.role.change",

  // ─── 密钥管理 ──────────────────────────────────────
  API_KEY_CREATED: "api_key.created",
  API_KEY_DELETED: "api_key.deleted",
  SECRET_CREATED: "secret.created",
  SECRET_DELETED: "secret.deleted",

  // ─── 安全 / 权限 ───────────────────────────────────
  RBAC_DENIED: "RBAC_DENIED",
  GUARDRAIL_VIOLATION: "guardrail.violation",
  PASSWORD_CHANGED: "password.changed",

  // ─── 仪表板 ────────────────────────────────────────
  DASHBOARD_FEED_READ: "dashboard.feed.read",
  DASHBOARD_REPORTS_READ: "dashboard.reports.read",
  DASHBOARD_SILENCE_ALERTS_READ: "dashboard.silence-alerts.read",

  // ─── 激励 ──────────────────────────────────────────
  REWARD_TASK_COMPLETED: "reward.task.completed",

  // ─── 沙盒 ──────────────────────────────────────────
  SANDBOX_SUBMIT: "sandbox.submit",

  // ─── 维护 ──────────────────────────────────────────
  MAINTENANCE_CLEANUP_STARTED: "maintenance.cleanup.started",

  // ─── 业务操作 ──────────────────────────────────────
  QUOTATION_CREATE: "quotation.create",
  INQUIRY_CREATE: "inquiry.create",

  // ─── 充值 ──────────────────────────────────────────
  CREDITS_PURCHASED: "credits.purchased",

  // ─── 编排 ──────────────────────────────────────────
  ORCHESTRATION_SUBAGENT_FAILED: "orchestration.subagent.failed",

  // ─── 模型路由 (别名) ───────────────────────────────
  UPDATE_MODEL_ROUTING: "update.model-routing",

  // ─── 邀约治理（Stage 1 P0 新增）───────────────────────────────
  // 治理域：BUDGET_POLICY / INVITE_CAMPAIGN / INVITE_TOKEN /
  //         TESTER_WORKSPACE / TESTER_BINDING / BUDGET_CHECK
  BUDGET_POLICY_CREATE: "budget.policy.create",
  INVITE_CAMPAIGN_CREATE: "invite.campaign.create",
  INVITE_CAMPAIGN_ACTIVATE: "invite.campaign.activate",
  INVITE_CAMPAIGN_ACTIVATE_NOOP: "invite.campaign.activate.noop",
  INVITE_CAMPAIGN_ACTIVATE_SKIPPED: "invite.campaign.activate.skipped",
  INVITE_CAMPAIGN_ACTIVATE_FAILED: "invite.campaign.activate.failed",
  INVITE_CAMPAIGN_REJECT_FAILED: "invite.campaign.reject.failed",
  INVITE_CAMPAIGN_CLOSE: "invite.campaign.close",
  INVITE_TOKEN_ISSUE: "invite.token.issue",
  INVITE_TOKEN_REDEEM: "invite.token.redeem",
  INVITE_TOKEN_REVOKE: "invite.token.revoke",
  INVITE_TOKEN_EXPIRED: "invite.token.expired",
  // 重新取回 redeemUrl（Stage 1 P1.x 增量）：授权人按需触发，
  // 用于分享/补发场景；与兑换（REDEEM）语义区分
  INVITE_TOKEN_RESURFACE: "invite.token.resurface",
  TESTER_WORKSPACE_CREATE: "tester.workspace.create",
  TESTER_BINDING_CREATE: "tester.binding.create",
  BUDGET_CHECK_DEGRADED: "budget.check.degraded",

  // ─── 邀约治理（Stage 1 P1 新增）───────────────────────────────
  // 治理域：ScenarioPack / InviteEmailOutbox / Onboarding Scenario

  // ScenarioPack 解析 / 校验
  SCENARIO_PACK_RESOLVED: "scenario.pack.resolved",
  SCENARIO_PACK_VALIDATION_FAILED: "scenario.pack.validation_failed",
  SCENARIO_PACK_VERSION_PINNED: "scenario.pack.version_pinned",

  // Campaign 场景校验
  INVITE_CAMPAIGN_SCENARIOS_VALIDATED: "invite.campaign.scenarios.validated",
  INVITE_CAMPAIGN_ACTIVATION_BLOCKED: "invite.campaign.activation.blocked",

  // 邮件投递 outbox 生命周期
  INVITE_EMAIL_OUTBOX_CREATED: "invite.email.outbox.created",
  INVITE_EMAIL_OUTBOX_CLAIMED: "invite.email.outbox.claimed",
  INVITE_EMAIL_OUTBOX_DISPATCHED: "invite.email.outbox.dispatched",
  INVITE_EMAIL_OUTBOX_COMPLETED: "invite.email.outbox.completed",
  INVITE_EMAIL_OUTBOX_FAILED: "invite.email.outbox.failed",
  INVITE_EMAIL_OUTBOX_RETRY_SCHEDULED: "invite.email.outbox.retry_scheduled",
  INVITE_EMAIL_OUTBOX_CANCELLED: "invite.email.outbox.cancelled",

  // 基于 ScenarioPack 的 Onboarding
  INVITE_ONBOARDING_SCENARIO_STARTED: "invite.onboarding.scenario.started",
  INVITE_ONBOARDING_SCENARIO_COMPLETED: "invite.onboarding.scenario.completed",
  INVITE_ONBOARDING_SCENARIO_FAILED: "invite.onboarding.scenario.failed",
  INVITE_ONBOARDING_APPROVAL_REQUESTED: "invite.onboarding.approval_requested",
  INVITE_ONBOARDING_BUDGET_BLOCKED: "invite.onboarding.budget_blocked",

  // ─── 邀约治理（P0-P2 补齐）───────────────────────────────
  // 预算检查结果
  BUDGET_CHECK_PASSED: "budget.check.passed",
  BUDGET_EXHAUSTED: "budget.exhausted",
  // Binding 撤销
  TESTER_BINDING_REVOKE: "tester.binding.revoke",
  // 场景放弃
  SCENARIO_ABANDONED: "scenario.abandoned",

  // ─── 性能优化（v3.45 性能基线与批次治理新增）───────────────
  // 与 packages/event-contracts/src/perf-event.ts 配合使用。
  // AuditLog.action 字段本就是 String（schema.prisma 744-771 行），
  // 此处仅约定字面量集合，禁止在业务代码中自由拼接字符串。
  PERF_OPTIMIZATION_START: "performance.optimization.start",
  PERF_BASELINE_WRITE: "performance.baseline.write",
  PERF_CACHE_INVALIDATE: "performance.cache.invalidate",
  PERF_DB_MIGRATION: "performance.db.migration",
  PERF_DB_EXPLAIN: "performance.db.explain",
  PERF_FLAG_TOGGLE: "performance.flag.toggle",
  PERF_SSE_THROTTLE: "performance.sse.throttle",
  PERF_WEBGL_DISPOSE_ERROR: "performance.webgl.dispose_error",
  PERF_CLEANUP_EXECUTE: "performance.cleanup.execute",
  PERF_REPORT_WRITE: "performance.report.write",
} as const

export type AuditAction = (typeof AuditAction)[keyof typeof AuditAction]

/** §8.1 清单 — 发布审查时必须覆盖的核心审计动作集合 */
export const AUDIT_REQUIRED_ACTIONS = [
  AuditAction.WORKFLOW_GENERATE,
  AuditAction.TASK_DISPATCH,
  AuditAction.TASK_CANCEL,
  AuditAction.MODEL_ROUTE,
  AuditAction.CONNECTOR_EXECUTE,
  AuditAction.PROPOSAL_CREATE,
  AuditAction.PROPOSAL_APPROVE,
  AuditAction.PROPOSAL_ROLLBACK,
  AuditAction.INDUSTRY_PACK_INSTALL,
  AuditAction.INDUSTRY_PACK_ACTIVATE,
  AuditAction.AUTOMATION_LEVEL_CHANGE,
] as const
