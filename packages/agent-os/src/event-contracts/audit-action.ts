/**
 * AuditLog Action 枚举 —— HermesClaw 审计动作唯一真相源
 *
 * AGENTS.md §6.2 要求所有写 AuditLog 的 action 字段必须可治理检索。
 * 本文件收拢全部 action 字面量，禁止在业务代码中自由拼接 action 字符串。
 *
 * 使用方式：
 *   import { AuditAction } from "./"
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
  /** 聊天意图分类完成（answer/deliverable 判定留痕）— Phase 1 */
  TASK_INTENT_CLASSIFIED: "task.intent.classified",
  /** 交付型请求已发起（仅 deliverable，派发前留痕）— Phase 1 */
  CHAT_DELIVERY_REQUESTED: "chat.delivery.requested",

  // ─── 交付计划生命周期（Phase 2 阶段 2）─────────────────
  /** 交付计划已生成（Hermes 裁定，创建 DeliveryPlan 记录） */
  DELIVERY_PLAN_CREATED: "delivery.plan.created",
  /** 交付计划已修订（产生新版本，旧版本 superseded） */
  DELIVERY_PLAN_REVISED: "delivery.plan.revised",
  /** 交付计划已派发到 WorkflowRun（approved 后恢复同 runId） */
  DELIVERY_PLAN_DISPATCHED: "delivery.plan.dispatched",

  // ─── 交付记录与完成裁定（Phase 2 阶段 3）─────────────────
  /** 交付记录已创建（evaluateDelivery 每次留痕） */
  DELIVERY_RECORD_CREATED: "delivery.record.created",
  /** 交付完成裁定（status=completed 时写） */
  DELIVERY_COMPLETED: "delivery.completed",
  /** 验收标准通过 */
  DELIVERY_ACCEPTANCE_VERIFIED: "delivery.acceptance.verified",
  /** 验收标准失败 */
  DELIVERY_ACCEPTANCE_FAILED: "delivery.acceptance.failed",

  // ─── 交付回滚生命周期（Phase 4 阶段 4）─────────────────
  /** 交付回滚已请求（创建 RollbackRecord，关联 task/workflow/traceId） */
  DELIVERY_ROLLBACK_REQUESTED: "delivery.rollback.requested",
  /** 交付回滚开始执行（harness-snapshot 自动恢复 或 delivery-manual 人工执行） */
  DELIVERY_ROLLBACK_STARTED: "delivery.rollback.started",
  /** 交付回滚完成（restoredArtifacts 证据已记录） */
  DELIVERY_ROLLBACK_COMPLETED: "delivery.rollback.completed",
  /** 交付回滚失败（errorMessage 记录原因） */
  DELIVERY_ROLLBACK_FAILED: "delivery.rollback.failed",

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
  /** 连接器绑定提案创建（进入审批流；连接器绑定提案服务） */
  CONNECTOR_BIND_PROPOSAL: "connector.bind.proposal",
  /** 审批通过后连接器绑定落盘 Agent.bindConnectors（审批→应用闭环审计） */
  CONNECTOR_BINDING_APPLIED: "connector.binding.applied",
  EMAIL_SENT: "email.sent",
  EMAIL_FAILED: "email.failed",
  EMAIL_TEMPLATE_WARNING: "email.template.warning",
  /** Zoho Mail（OAuth2 REST 执行器）发信成功 */
  ZOHO_MAIL_SENT: "zoho_mail.sent",
  /** Zoho Mail（OAuth2 REST 执行器）发信失败 */
  ZOHO_MAIL_FAILED: "zoho_mail.failed",
  /** Zoho access_token 自动刷新（401 重试链；Mail/CRM 共用凭据层，中性命名） */
  ZOHO_TOKEN_REFRESHED: "zoho.token.refreshed",
  /** WhatsApp Cloud API 执行器发信成功 */
  WHATSAPP_SENT: "whatsapp.sent",
  /** WhatsApp Cloud API 执行器发信失败 */
  WHATSAPP_FAILED: "whatsapp.failed",
  /** Gmail REST 执行器发信成功 */
  GMAIL_SENT: "gmail.sent",
  /** Gmail REST 执行器发信失败 */
  GMAIL_FAILED: "gmail.failed",
  /** Outlook Graph 执行器发信成功 */
  OUTLOOK_SENT: "outlook.sent",
  /** Outlook Graph 执行器发信失败 */
  OUTLOOK_FAILED: "outlook.failed",
  /** SendGrid v3 执行器发信成功 */
  SENDGRID_SENT: "sendgrid.sent",
  /** SendGrid v3 执行器发信失败 */
  SENDGRID_FAILED: "sendgrid.failed",
  /** Slack 执行器消息发送成功 */
  SLACK_MESSAGE_SENT: "slack.message.sent",
  /** Slack 执行器消息发送失败 */
  SLACK_MESSAGE_FAILED: "slack.message.failed",
  /** @deprecated 2026-10-31 由 ZOHO_TOKEN_REFRESHED 取代（Mail/CRM 共用凭据层），保留字面量维持既有审计检索链 */
  ZOHO_MAIL_TOKEN_REFRESHED: "zoho_mail.token.refreshed",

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

  // ─── 记忆策略治理 ──────────────────────────────────
  /** MemoryPolicy 审批通过后落盘 Workspace.memoryPolicy（审批→应用闭环审计） */
  MEMORY_POLICY_APPLIED: "memory.policy.applied",

  /** 智能体资料字段直写审计（name/role/description/memoryPermission，PATCH /api/agents/[id]） */
  AGENT_PROFILE_UPDATED: "agent.profile.updated",

  // ─── 行业包生命周期 ────────────────────────────────
  INDUSTRY_PACK_INSTALL: "industry.pack.install",
  INDUSTRY_PACK_ACTIVATE: "industry.pack.activate",
  PACK_INSTALL_STARTED: "pack.install.started",
  PACK_INSTALL_WARNING: "pack.install.warning",
  // ─── 行业包 Runtime 轨（Phase 3，docs/pack-runtime-context-design.md §6.5）───
  /** Runtime 轨 effect 挂载成功（含 packId/effectType/effectIndex/traceId） */
  PACK_RUNTIME_MOUNTED: "pack.runtime.mounted",
  /** Runtime 轨 effect 卸载成功（含 packId/effectIndex/traceId） */
  PACK_RUNTIME_UNMOUNTED: "pack.runtime.unmounted",
  /** Runtime 轨 effect 挂载失败（mounter 已逆序回滚，含底层原因与 traceId） */
  PACK_RUNTIME_MOUNT_FAILED: "pack.runtime.mount.failed",
  /** 通用 pack-runtime 操作调用（B3.1：/api/pack-runtime/[packId]/[operation]；自 orrix-os 分支对齐 2026-10-25） */
  PACK_RUNTIME_INVOKED: "pack.runtime.invoke",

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

  // ─── Profile 治理（PR-4：ResearchReportProfile / Harness 灰度回滚） ───
  /** 行业 profile 提案已创建 */
  HARNESS_PROFILE_PROPOSED: "harness.profile.proposed",
  /** 行业 profile 提案已审批(canary 启动前) */
  HARNESS_PROFILE_APPROVED: "harness.profile.approved",
  /** Profile 灰度启动(canary) */
  HARNESS_PROFILE_CANARY_STARTED: "harness.profile.canary.started",
  /** Profile canary 越界,自动回滚 */
  HARNESS_PROFILE_CANARY_FAILED: "harness.profile.canary.failed",
  /** Profile snapshot 升级为 active */
  HARNESS_PROFILE_ACTIVATED: "harness.profile.activated",
  /** Profile 已回滚到上一 snapshot */
  HARNESS_PROFILE_ROLLED_BACK: "harness.profile.rolledback",
  /** Profile 解析失败/降级时告警（不阻断请求） */
  HARNESS_PROFILE_WARNING: "harness.profile.warning",
  /** Prompt 版本变更 */
  HARNESS_PROFILE_PROMPT_CHANGED: "harness.profile.prompt.changed",
  /** Evaluator 阈值变更 */
  HARNESS_PROFILE_EVALUATOR_CHANGED: "harness.profile.evaluator.changed",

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
  // 历史裸字符串收拢（2026-10-15，§6.2.1 注册表补登随首个 PR）
  PROJECT_SOFT_DELETED: "project.soft_deleted",
  PROJECT_CONTEXT_UPDATED: "project.context.updated",
  PROJECT_CONTEXT_INJECTED: "project.context.injected",
  PROJECT_SKILL_BOUND: "project.skill.bound",
  PROJECT_SKILL_UNBOUND: "project.skill.unbound",
  PROJECT_SKILL_BINDING_APPROVED: "project.skill.binding.approved",
  PROJECT_SKILL_BINDING_REJECTED: "project.skill.binding.rejected",
  PROJECT_FILE_ADDED: "project.file.added",
  PROJECT_FILE_REMOVED: "project.file.removed",
  PROJECT_CONNECTOR_ADDED: "project.connector.added",
  PROJECT_CONNECTOR_REMOVED: "project.connector.removed",
  SKILL_BINDING_ROLLBACK: "skill.binding.rollback",
  CHAT_PROJECT_ACCESS_DENIED: "chat.project.access_denied",
  // 项目成员与讨论（2026-10-15 项目多用户协作）
  PROJECT_MEMBER_BACKFILL: "project.member.backfill",
  PROJECT_MEMBER_ADDED: "project.member.added",
  PROJECT_MEMBER_REMOVED: "project.member.removed",
  PROJECT_MEMBER_ROLE_CHANGED: "project.member.role.changed",
  PROJECT_DISCUSSION_STARTED: "project.discussion.started",
  PROJECT_DISCUSSION_CONCLUDED: "project.discussion.concluded",
  PROJECT_DISCUSSION_ABORTED: "project.discussion.aborted",
  // 聊天多智能体协作（chat-swarm，2026-11-12 复核补登 §6.2.1；
  // 此前复用 project.discussion.* 导致审计检索断链，现独立注册）
  CHAT_SWARM_STARTED: "chat.swarm.started",
  CHAT_SWARM_CONCLUDED: "chat.swarm.concluded",
  CHAT_SWARM_FAILED: "chat.swarm.failed",
  CHAT_SWARM_ABORTED: "chat.swarm.aborted",

  // ─── 文件 ──────────────────────────────────────────
  FILE_UPLOAD: "file.upload",
  /** 图片上传后经图像识别插件（OCR/Vision）完成内容提取 */
  FILE_IMAGE_RECOGNIZED: "file.image.recognized",

  // ─── 评估 ──────────────────────────────────────────
  EVAL_STARTED: "EvalStarted",
  EVAL_COMPLETED: "EvalCompleted",
  EVAL_ANOMALY_DETECTED: "EvalAnomalyDetected",
  EVAL_PROPOSAL_TRIGGERED: "EvalProposalTriggered",
  EVAL_PROPOSAL_FAILED: "EvalProposalFailed",

  // ─── knowledge gap ─────────────────────────────────
  KNOWLEDGE_GAP_CREATED: "knowledge_gap.created",

  // ─── 企业知识库（Knowledge Evidence Plane，KB 系列）───
  // P1 审计枚举收口（2026-10-23）：store.ts 历史自由字符串全部收拢至此，
  // 字面量保持不变（AuditLog 检索不断链，e2e 断言兼容）。
  KNOWLEDGE_ASSET_CREATE: "knowledge.asset.create",
  KNOWLEDGE_ASSET_PARSE: "knowledge.asset.parse",
  KNOWLEDGE_ASSET_INDEX: "knowledge.asset.index",
  KNOWLEDGE_ASSET_APPROVE: "knowledge.asset.approve",
  KNOWLEDGE_ASSET_EVALUATE: "knowledge.asset.evaluate",
  KNOWLEDGE_ASSET_REVOKE: "knowledge.asset.revoke",
  KNOWLEDGE_ASSET_UPDATE: "knowledge.asset.update",
  KNOWLEDGE_CONNECTOR_SYNC: "knowledge.connector.sync",
  KNOWLEDGE_CONNECTOR_SYNC_SCHEDULED_ERROR: "knowledge.connector.sync.scheduled.error",
  KNOWLEDGE_EVALUATION_PROPOSAL: "knowledge.evaluation.proposal",
  KNOWLEDGE_EVALUATION_RUN: "knowledge.evaluation.run",
  KNOWLEDGE_EVIDENCE_GENERATE: "knowledge.evidence.generate",
  KNOWLEDGE_GRAPH_BUILD: "knowledge.graph.build",
  KNOWLEDGE_GRAPH_PROMOTE: "knowledge.graph.promote",
  KNOWLEDGE_GRAPH_ROLLBACK: "knowledge.graph.rollback",
  KNOWLEDGE_INDEX_SNAPSHOT_PROMOTE: "knowledge.index_snapshot.promote",
  KNOWLEDGE_INDEX_SNAPSHOT_ROLLBACK: "knowledge.index_snapshot.rollback",
  KNOWLEDGE_INDEX_SNAPSHOT_ROLLBACK_PROPOSAL: "knowledge.index_snapshot.rollback_proposal",
  KNOWLEDGE_QUERY: "knowledge.query",
  KNOWLEDGE_ACCESS_DENIED: "knowledge.access.denied",
  /** 项目文件自动入库知识中心（FileRecord → KnowledgeAsset 桥接，P1） */
  KNOWLEDGE_FILE_INGESTED: "knowledge.file.ingested",
  /** P4 知识域 taxonomy：默认域懒播种（每 workspace 一次，幂等） */
  KNOWLEDGE_DOMAIN_SEED: "knowledge.domain.seed",
  /** P4 知识域 taxonomy：新建域 */
  KNOWLEDGE_DOMAIN_CREATE: "knowledge.domain.create",
  /** P4 知识域 taxonomy：弃用域（软治理，不物理删除） */
  KNOWLEDGE_DOMAIN_DEPRECATE: "knowledge.domain.deprecate",
  /** P4 合规核查：保留期巡检完成（maintenance.* 命名规范，§3.5） */
  MAINTENANCE_KNOWLEDGE_RETENTION_COMPLETED: "maintenance.knowledge-retention.completed",
  /** P4 合规核查：保留期巡检失败 */
  MAINTENANCE_KNOWLEDGE_RETENTION_FAILED: "maintenance.knowledge-retention.failed",
  /** P4 图谱构建：LLM 实体抽取落图谱候选快照 */
  KNOWLEDGE_GRAPH_EXTRACT: "knowledge.graph.extract",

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
  /** 讨论超时巡检（2026-10-15 项目讨论引擎，闸#8） */
  MAINTENANCE_DISCUSSION_TIMEOUT_COMPLETED: "maintenance.discussion-timeout.completed",
  MAINTENANCE_DISCUSSION_TIMEOUT_FAILED: "maintenance.discussion-timeout.failed",
  // 配置医生修复复检（2026-11-11 PR-3）：到期 repaired 的复检与自动回滚
  MAINTENANCE_CONFIG_DOCTOR_POSTCHECK_COMPLETED: "maintenance.config-doctor-postcheck.completed",
  MAINTENANCE_CONFIG_DOCTOR_POSTCHECK_FAILED: "maintenance.config-doctor-postcheck.failed",

  // ─── 业务操作 ──────────────────────────────────────
  // 注：行业特定审计动作（如询盘/报价创建）由应用层或行业包声明，
  // 底座契约仅收拢跨行业通用动作。
  QUOTATION_CREATE: "quotation.create",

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
  INVITE_CAMPAIGN_REJECT: "invite.campaign.reject",
  INVITE_CAMPAIGN_REJECT_FAILED: "invite.campaign.reject.failed",
  INVITE_CAMPAIGN_CLOSE: "invite.campaign.close",
  // I-P1-1 修复：延长有效期专用审计动作（原误用 CLOSE）
  INVITE_CAMPAIGN_EXTEND: "invite.campaign.extend",
  // 2026-10-25：过期/关闭活动重开 —— 状态拨回 ACTIVE 并联动恢复使用权
  // （批量 resume 已暂停绑定 + 为历史兑换用户补建绑定），高危门禁 + confirm
  INVITE_CAMPAIGN_REOPEN: "invite.campaign.reopen",
  INVITE_CAMPAIGN_ARCHIVE: "invite.campaign.archive",
  INVITE_CAMPAIGN_RESTORE: "invite.campaign.restore",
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
  // 账户级暂停 / 恢复（P2 治理管控，docs/invite-governance-closure-hardening.md §B）
  TESTER_ACCOUNT_SUSPEND: "tester.account.suspend",
  TESTER_ACCOUNT_RESUME: "tester.account.resume",
  // 场景放弃
  SCENARIO_ABANDONED: "scenario.abandoned",

  // ─── 用户级定时任务（schedule.* 事件族）───────────────────────────────
  // 治理域：USER_SCHEDULE
  // 每条审计 targetType="userSchedule"，targetId=schedule.id，
  // 至少包含 workspaceId/contextSnapshot:{executionId?,cronExpression?,triggerType?}
  // 实现：apps/web/src/app/api/schedules/* + apps/web/src/lib/server/scheduler/user-cron-runner.ts
  // ─── 诊断罗盘（compass.* 事件族）───────────────────────────────────
  // 治理域：GLOBAL_DIAGNOSTIC_COMPASS
  // 诊断方案将成为项目定制系统的规则核心附件：生成/变更/删除/推送全程留痕。
  // 每条审计 targetType="compassProposal"，targetId=proposal.id，
  // contextSnapshot 至少包含 { country, packageMode, engine, projectId? }
  // 实现：apps/web/src/app/api/diagnosis/*
  /** 诊断方案已生成并落库（POST /api/diagnosis/generate-plan 流式完成） */
  COMPASS_PROPOSAL_GENERATED: "compass.proposal.generated",
  /** 诊断方案已重命名（PATCH /api/diagnosis/proposals/[id]） */
  COMPASS_PROPOSAL_RENAMED: "compass.proposal.renamed",
  /** 诊断方案已删除（DELETE /api/diagnosis/proposals/[id]） */
  COMPASS_PROPOSAL_DELETED: "compass.proposal.deleted",
  /** 诊断方案已推送为项目规则附件 / Harness 交付提案（POST /api/diagnosis/proposals/[id]/promote） */
  COMPASS_PROPOSAL_PROMOTED: "compass.proposal.promoted",

  /** 次要级审批批量决策汇总留痕（2026-10-17 审批流简化；逐项审计由单条 decide 链路独立完成） */
  APPROVAL_BATCH_DECIDED: "approval.batch.decided",

  // ─── 标准编队（fleet.* 事件族，2026-10-17 套餐对齐）──────────────────
  // 治理域：STANDARD_FLEET
  // 套餐编队（4+X / 6+X / AI知识库）一键部署的主/子 Agent 资产事件。
  // 每条审计 targetType="fleet"，targetId=packageMode，
  // contextSnapshot 至少包含 { packageMode, createdMainCount, createdSubCount, reusedCount }
  // 实现：apps/web/src/lib/server/fleet-service.ts + apps/web/src/app/api/brain/fleet/deploy
  /** 标准编队已部署/补齐（POST /api/brain/fleet/deploy，幂等，缺啥补啥） */
  FLEET_DEPLOYED: "fleet.deployed",

  /** 定时任务已创建（POST /api/schedules 或对话中创建） */
  SCHEDULE_CREATED: "schedule.created",
  /** 定时任务元数据已更新（PATCH /api/schedules/[id] 非 enabled 字段） */
  SCHEDULE_UPDATED: "schedule.updated",
  /** 定时任务已启用（PATCH /api/schedules/[id] enabled=true） */
  SCHEDULE_ENABLED: "schedule.enabled",
  /** 定时任务已停用（PATCH /api/schedules/[id] enabled=false） */
  SCHEDULE_DISABLED: "schedule.disabled",
  /** 定时任务已删除（DELETE /api/schedules/[id]） */
  SCHEDULE_DELETED: "schedule.deleted",
  /** cron tick 触发执行开始（user-cron-runner.ts） */
  SCHEDULE_EXECUTION_STARTED: "schedule.execution.started",
  /** 定时任务执行完成（cron tick 或手动触发） */
  SCHEDULE_EXECUTION_COMPLETED: "schedule.execution.completed",
  /** 定时任务执行失败 */
  SCHEDULE_EXECUTION_FAILED: "schedule.execution.failed",
  /** 定时任务被跳过（如 cron 表达式无效） */
  SCHEDULE_EXECUTION_SKIPPED: "schedule.execution.skipped",
  /** 定时任务被手动触发（POST /api/schedules/[id]/trigger，triggerType=manual） */
  SCHEDULE_EXECUTION_TRIGGERED: "schedule.execution.triggered",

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

  // ─── 回答组合生命周期（HermesClaw V3 第 1 批）───────────────────
  // 域：Hermes（Answer Composition 控制层）
  // 每条审计 targetType="answer"，targetId=answerId，至少包含 traceId/riskLevel/
  // contextSnapshot:{conversationId,messageId,intent,answerMode,status,qualityScores,fallbackApplied,issueCount}
  /** 回答组合已开始（Orchestrator 入口，answerId/messageId/traceId 已生成） */
  ANSWER_COMPOSITION_STARTED: "answer.composition.started",
  /** 回答组合已完成（AnswerViewModel 通过 schema + 质量通过，status=completed） */
  ANSWER_COMPOSITION_COMPLETED: "answer.composition.completed",
  /** 回答组合降级（fallback / 强断言无证据 / 阻断场景，status=partial） */
  ANSWER_COMPOSITION_PARTIAL: "answer.composition.partial",
  /** 回答组合失败（无法安全生成最小回答，status=failed） */
  ANSWER_COMPOSITION_FAILED: "answer.composition.failed",
  /** Evidence 已附加（evidence[] 非空时记录） */
  ANSWER_EVIDENCE_ATTACHED: "answer.evidence.attached",
  /** 回答质量已评估（evaluateAnswerCandidate 完成） */
  ANSWER_QUALITY_EVALUATED: "answer.quality.evaluated",
  /** 回答重试已请求（模型首次失败触发安全重试） */
  ANSWER_RETRY_REQUESTED: "answer.retry.requested",

  // ─── 回答组合生命周期（HermesClaw V3 第 2 批新增）───────────────────
  // 域：Hermes（结构化回答运行时 / SSE 流协议 / 质量门 / 安全降级）
  /** 模型路由决策已完成（selectModel 返回后，记录 provider/model/reason） */
  ANSWER_MODEL_ROUTED: "answer.model.routed",
  /** 模型响应无效（LLM 输出未通过 AnswerCandidateSchema 校验） */
  ANSWER_MODEL_RESPONSE_INVALID: "answer.model.response.invalid",
  /** 回答流已取消（客户端断开 / AbortSignal 触发） */
  ANSWER_STREAM_CANCELLED: "answer.stream.cancelled",
  /** 幂等重放（requestId 命中已有快照，直接返回持久化结果） */
  ANSWER_IDEMPOTENCY_REPLAYED: "answer.idempotency.replayed",

  // ─── 执行提案生命周期（HermesClaw V3 第 4 批）───────────────────
  // 域：Hermes（ExecutionProposal / Dispatch）
  // 每条审计 targetType="proposal"，targetId=proposalId，至少包含 traceId/riskLevel/
  // contextSnapshot:{answerId,conversationId,automationLevel,status}
  /** 执行提案已请求（createExecutionProposal 入口） */
  ANSWER_EXECUTION_PROPOSAL_REQUESTED: "answer.execution_proposal.requested",
  /** 执行提案已创建（proposal 创建成功） */
  ANSWER_EXECUTION_PROPOSAL_CREATED: "answer.execution_proposal.created",
  /** 执行提案已阻断（gate 阻断或 capability mapping 缺失） */
  ANSWER_EXECUTION_PROPOSAL_BLOCKED: "answer.execution_proposal.blocked",
  /** 执行提案需审批（创建 ApprovalCheckpoint） */
  ANSWER_EXECUTION_PROPOSAL_APPROVAL_REQUESTED: "answer.execution_proposal.approval_requested",
  /** 执行提案调度已请求（dispatchExecutionProposal 入口） */
  ANSWER_EXECUTION_PROPOSAL_DISPATCH_REQUESTED: "answer.execution_proposal.dispatch_requested",
  /** 执行提案调度失败（dispatch rejected 或异常） */
  ANSWER_EXECUTION_PROPOSAL_FAILED: "answer.execution_proposal.failed",
  /** 执行提案取消已请求（cancelExecutionProposal 入口，第 4 批-4.3） */
  ANSWER_EXECUTION_PROPOSAL_CANCEL_REQUESTED: "answer.execution_proposal.cancel_requested",
  /** 执行提案回滚已请求（requestRollback 入口，第 4 批-4.3） */
  ANSWER_EXECUTION_PROPOSAL_ROLLBACK_REQUESTED: "answer.execution_proposal.rollback_requested",

  // ─── OpenClaw 执行边界（第 4 批-4.2）──────────────────
  /** ConnectorLease 已获取（adapter 校验通过） */
  OPENCLAW_LEASE_ACQUIRED: "openclaw.lease.acquired",
  /** ConnectorLease 被拒绝（expired/revoked/workspace 不匹配/scope 不足/risk 不足） */
  OPENCLAW_LEASE_REJECTED: "openclaw.lease.rejected",
  /** ExecutionEvent 已接收并持久化（internal callback） */
  OPENCLAW_EVENT_INGESTED: "openclaw.event.ingested",
  /** ExecutionEvent 接收失败（校验失败或异常） */
  OPENCLAW_EVENT_INGEST_FAILED: "openclaw.event.ingest_failed",
  /** ActionReceipt 已接收并持久化（internal callback） */
  OPENCLAW_RECEIPT_INGESTED: "openclaw.receipt.ingested",
  /** ActionReceipt 接收失败（校验失败或异常） */
  OPENCLAW_RECEIPT_INGEST_FAILED: "openclaw.receipt.ingest_failed",
  /** ActionReceipt 持久化失败（receipt store 写入失败） */
  OPENCLAW_RECEIPT_STORE_FAILED: "openclaw.receipt.store_failed",
  /** ExecutionSummary 已生成（Hermes 裁决终态） */
  EXECUTION_SUMMARY_CREATED: "execution.summary.created",
  /** Answer 执行投影已更新（eventStreamStatus/receiptCompleteness 回填） */
  ANSWER_EXECUTION_PROJECTION_UPDATED: "answer.execution_projection.updated",
  /** 执行提案需回滚（可补偿失败触发） */
  PROPOSAL_ROLLBACK_REQUIRED: "proposal.rollback_required",

  // ─── 深度研究报告（PR-1 / ResearchReportV2）─────────────
  /** 研究报告已持久化（V1/V2 落库共用 — PR-1 / SEARCH-P2-#102） */
  RESEARCH_REPORT_PERSISTED: "research.report.persisted",
  /** 研究报告解析/展示降级（marker 命中但 schema 失败 — PR-1 任务强制不静默降级） */
  RESEARCH_REPORT_PRESENTATION_DEGRADED: "research.report.presentation.degraded",

  // PR-3：Hermes 研究报告工作流 8 节点（任务清单§8 — 每节点必须留痕）
  /** 用户提交 ResearchRequestInput；workflow 尚未创建 */
  RESEARCH_REQUESTED: "research.requested",
  /** WorkflowRun 已创建；任务进入 DAG 调度 */
  RESEARCH_WORKFLOW_CREATED: "research.workflow.created",
  /** research.plan.create 节点产出 ResearchPlan */
  RESEARCH_PLAN_GENERATED: "research.plan.generated",
  /** OpenClaw 返回 receipt + EvidencePack（HTTPS search engine / browser / web search） */
  RESEARCH_EVIDENCE_RECEIVED: "research.evidence.received",
  /** OpenClaw evidence 采集失败（receipt outcome=failure / exception / 超时） */
  RESEARCH_EVIDENCE_FAILED: "research.evidence.failed",
  /** research.report.compose 节点成功产出 V2 JSON 草稿 */
  RESEARCH_REPORT_COMPOSED: "research.report.composed",
  /** Deterministic Validator 失败：evidenceId 不在 EvidencePack / chart 不齐 / raw HTML / 等 */
  RESEARCH_REPORT_VALIDATION_FAILED: "research.report.validation.failed",
  /** Hermes Semantic Evaluator 输出 score + issues + status */
  RESEARCH_REPORT_QUALITY_EVALUATED: "research.report.quality.evaluated",
  /** rewrite 决策被提出（仍未执行）— rewriteCount<1 时才出现 */
  RESEARCH_REPORT_REWRITE_PROPOSED: "research.report.rewrite.proposed",
  /** rewrite 已执行（最多 1 次；context.rewriteAttempted === true） */
  RESEARCH_REPORT_REWRITE_EXECUTED: "research.report.rewrite.executed",
  /** WorkflowRun.run.completed — 至少 EvaluationReport + ExecutionSummary 写入 */
  RESEARCH_RUN_COMPLETED: "research.run.completed",
  /** WorkflowRun.run.failed — 任一节点 throw 不可恢复 */
  RESEARCH_RUN_FAILED: "research.run.failed",

  // ─── PR-4A：Artifact 生命周期审计（用户规范 §E）─────────────────
  // Hermes 域：访问策略与治理决策
  /** Hermes 收到 artifact 生成请求（关联 taskId / workflowRunId / policy snapshot / trace） */
  ARTIFACT_CREATE_REQUESTED: "artifact.create.requested",
  /** Hermes 收到预览请求（actor / workspace / trace / policy decision） */
  ARTIFACT_PREVIEW_REQUESTED: "artifact.preview.requested",
  /** Hermes 授权预览（policy reason code / approval checkpoint 如有） */
  ARTIFACT_PREVIEW_GRANTED: "artifact.preview.granted",
  /** Hermes 拒绝预览（policy reason code） */
  ARTIFACT_PREVIEW_DENIED: "artifact.preview.denied",
  /** Hermes 收到下载请求（actor / purpose / workspace / trace） */
  ARTIFACT_DOWNLOAD_REQUESTED: "artifact.download.requested",
  /** Hermes 授权下载（signed-access issuance ID，不记实际 URL） */
  ARTIFACT_DOWNLOAD_GRANTED: "artifact.download.granted",
  /** Hermes 拒绝下载（deny reason code） */
  ARTIFACT_DOWNLOAD_DENIED: "artifact.download.denied",
  /** PR-4B: 收到 access 请求（使用已签发 grant 获取 bytes，actor / grantId / trace） */
  ARTIFACT_ACCESS_REQUESTED: "artifact.access.requested",
  /** PR-4B: access 授权通过（grant 验证成功，尚未消费） */
  ARTIFACT_ACCESS_GRANTED: "artifact.access.granted",
  /** PR-4B: access 被拒绝（grant 无效 / 过期 / 已消费 / workspace 不匹配） */
  ARTIFACT_ACCESS_DENIED: "artifact.access.denied",
  /** PR-4B: access 完整性校验失败（expected/actual hash 摘要，触发 quarantine） */
  ARTIFACT_ACCESS_INTEGRITY_FAILED: "artifact.access.integrity_failed",
  /** PR-4B: grant 已消费（bytes 成功读取且 hash 验证通过后，一次性消费） */
  ARTIFACT_ACCESS_CONSUMED: "artifact.access.consumed",
  /** PR-4B: 投影读取（conversation projection GET 调用审计 — 与 preview/download 语义区分） */
  ARTIFACT_PROJECTION_READ: "artifact.projection.read",
  /** PR-4B: 投影读取被拒绝（跨 workspace / not found，非枚举性拒绝留痕） */
  ARTIFACT_PROJECTION_DENIED: "artifact.projection.denied",
  /** Hermes 检测到 hash 不匹配 / quarantine 决策（expected/actual hash 摘要） */
  ARTIFACT_INTEGRITY_FAILED: "artifact.integrity.failed",
  /** Artifact 过期（retention 到期，storage bytes 删除/封存） */
  ARTIFACT_EXPIRED: "artifact.expired",
  /** Artifact 被隔离（安全原因码 / trace） */
  ARTIFACT_QUARANTINED: "artifact.quarantined",

  // ─── P0 上下文安全边界（第二批架构修复）─────────────────
  // 治理域：CONTEXT_SECURITY
  // 每条审计 targetType="context"，targetId=requestId/capsuleId，
  // 至少包含 traceId/riskLevel/contextSnapshot:{tenantId,projectId,classificationCeiling,purpose,policyVersion}
  // 共 9 类事件，覆盖 ContextRequest → 策略评估 → 检索 → 脱敏 → Prompt 装配 →
  //          模型输出扫描 → 外部动作 → 回执 → 泄露事件 完整链路
  /** ContextRequest 已接收（Broker 入口，requestId/actor/purpose 已校验） */
  CONTEXT_REQUEST_RECEIVED: "context.request.received",
  /** 策略评估已完成（classificationCeiling/capability/dataSelector 裁决） */
  CONTEXT_POLICY_EVALUATED: "context.policy.evaluated",
  /** 受控检索已完成（resourceType/resourceId/provenanceHash） */
  CONTEXT_RETRIEVED: "context.retrieved",
  /** 内容已脱敏（命中规则/脱敏条目数/原长度与脱敏后长度） */
  CONTEXT_REDACTED: "context.redacted",
  /** Prompt 已装配（capsuleId/组装后长度/allowedUse 计数，不记 prompt 原文） */
  PROMPT_ASSEMBLED: "prompt.assembled",
  /** 模型输出已扫描（OutputDecision.status/riskLevel/findingIds） */
  MODEL_OUTPUT_SCANNED: "model.output.scanned",
  /** 外部动作已请求（connectorId/capability/leaseId/riskLevel） */
  EXTERNAL_ACTION_REQUESTED: "external.action.requested",
  /** ActionReceipt 已记录（receiptHash/outcome/与 ExecutionEvent 关联） */
  ACTION_RECEIPT_RECORDED: "action.receipt.recorded",
  /** 泄露事件已触发（L4 风险 / 熔断器联动 / LeakIncident ID） */
  LEAK_INCIDENT_RAISED: "leak.incident.raised",

  // ─── Growth Pack（行业包审计动作由 pack 声明）─────────────────
  /** ICP 画像创建 */
  GROWTH_ICP_CREATE: "growth.icp.create",
  /** ICP 画像更新 */
  GROWTH_ICP_UPDATE: "growth.icp.update",
  /** ICP 画像删除 */
  GROWTH_ICP_DELETE: "growth.icp.delete",
  /** 线索导入（去重 + 字段最小化 + 来源证据） */
  GROWTH_PROSPECT_IMPORT: "growth.prospect.import",
  /** 线索可解释评分 */
  GROWTH_PROSPECT_SCORE: "growth.prospect.score",

  // ─── Content Factory（内容工厂，Prompt 0 声明 — 审计动作全集，R3：禁止万能枚举）───
  /** 营销活动创建 */
  GROWTH_CAMPAIGN_CREATE: "growth.campaign.create",
  /** 营销活动更新 */
  GROWTH_CAMPAIGN_UPDATE: "growth.campaign.update",
  /** Brief 生成（活动 → 创作简报） */
  GROWTH_BRIEF_GENERATE: "growth.brief.generate",
  /** Brief 人工编辑（M2-B：草案字段修订） */
  GROWTH_BRIEF_UPDATE: "growth.brief.update",
  /** 促销脚本生成（卖点证据引用；M3-A 起 content-factory 域接线） */
  GROWTH_SCRIPT_GENERATE: "growth.script.generate",
  /** 脚本人工编辑（M3-A：草案字段修订，版本递增） */
  GROWTH_SCRIPT_UPDATE: "growth.script.update",
  /** 脚本整体批准（M3-A：ensure-then-decide，checkpoint acp-script-{id}） */
  GROWTH_SCRIPT_APPROVE: "growth.script.approve",
  /** 分镜更新 */
  GROWTH_STORYBOARD_UPDATE: "growth.storyboard.update",
  /** 分镜审批通过 */
  GROWTH_STORYBOARD_APPROVE: "growth.storyboard.approve",
  /** 参考内容解析（M3-A：仅结构化摘要/字幕输入，输出含防复刻 adaptationConstraints） */
  GROWTH_REFERENCE_ANALYZE: "growth.reference.analyze",
  /** 媒体任务派发（OpenClaw 工单） */
  GROWTH_JOB_DISPATCH: "growth.job.dispatch",
  /** 媒体任务成功 */
  GROWTH_JOB_SUCCEED: "growth.job.succeed",
  /** 媒体任务失败（结构化 failureReason） */
  GROWTH_JOB_FAIL: "growth.job.fail",
  /** 媒体任务取消 */
  GROWTH_JOB_CANCEL: "growth.job.cancel",
  /** 媒体任务重试 */
  GROWTH_JOB_RETRY: "growth.job.retry",
  /** 图像生成（Mock-first Provider Adapter） */
  GROWTH_IMAGE_GENERATE: "growth.image.generate",
  /** 素材入库 */
  GROWTH_ASSET_UPLOAD: "growth.asset.upload",
  /** 素材更新（M1 品牌上下文层：授权声明等） */
  GROWTH_ASSET_UPDATE: "growth.asset.update",
  /** 素材归档 */
  GROWTH_ASSET_ARCHIVE: "growth.asset.archive",
  /** Product Card 创建（M1 品牌上下文层） */
  GROWTH_PRODUCT_CREATE: "growth.product.create",
  /** 商品快照导入/解析 */
  GROWTH_PRODUCT_IMPORT: "growth.product.import",
  /** 商品快照更新 */
  GROWTH_PRODUCT_UPDATE: "growth.product.update",
  /** Product Card 归档（M1 品牌上下文层） */
  GROWTH_PRODUCT_ARCHIVE: "growth.product.archive",
  /** BrandKit 创建（M1 品牌上下文层） */
  GROWTH_BRANDKIT_CREATE: "growth.brandkit.create",
  /** BrandKit 更新（品牌资产包） */
  GROWTH_BRANDKIT_UPDATE: "growth.brandkit.update",
  /** BrandKit 归档（软删除） */
  GROWTH_BRANDKIT_ARCHIVE: "growth.brandkit.archive",
  /** 创意模板创建（M2-A 模板合同层） */
  GROWTH_TEMPLATE_CREATE: "growth.template.create",
  /** 创意模板更新（M2-A：仅 draft 可改） */
  GROWTH_TEMPLATE_UPDATE: "growth.template.update",
  /** 模板发布 */
  GROWTH_TEMPLATE_PUBLISH: "growth.template.publish",
  /** 模板归档 */
  GROWTH_TEMPLATE_ARCHIVE: "growth.template.archive",
  /** 审批请求创建（ApprovalCheckpoint 预记录） */
  GROWTH_APPROVAL_REQUEST: "growth.approval.request",
  /** 审批裁决（通过/驳回，含理由） */
  GROWTH_APPROVAL_DECIDE: "growth.approval.decide",
  /** 内容发布（渠道投递） */
  GROWTH_PUBLISH: "growth.publish",
  // ─── M4 波扩展（2026-09-17）：PublishTask 状态机全流转审计（对齐 growth.job.* 命名先例）───
  /** PublishTask 创建（含三件套门禁结果快照） */
  GROWTH_PUBLISH_TASK_CREATE: "growth.publish.task.create",
  /** PublishTask 内容编辑（仅 DRAFT 可改） */
  GROWTH_PUBLISH_TASK_UPDATE: "growth.publish.task.update",
  /** PublishTask 状态流转（assertTransition 唯一写入口；detail 记 from → to 与触发原因） */
  GROWTH_PUBLISH_TASK_TRANSITION: "growth.publish.task.transition",
  /** PublishTask 排期（READY → SCHEDULED，审批 approved 门禁） */
  GROWTH_PUBLISH_TASK_SCHEDULE: "growth.publish.task.schedule",
  /** PublishTask 发布成功（SCHEDULED → PUBLISHED，含回执摘要） */
  GROWTH_PUBLISH_TASK_SUCCEED: "growth.publish.task.succeed",
  /** PublishTask 发布失败（SCHEDULED → FAILED，结构化 failureReason） */
  GROWTH_PUBLISH_TASK_FAIL: "growth.publish.task.fail",
  /** PublishTask 失败重试（FAILED → SCHEDULED） */
  GROWTH_PUBLISH_TASK_RETRY: "growth.publish.task.retry",
  /** PublishTask 取消 */
  GROWTH_PUBLISH_TASK_CANCEL: "growth.publish.task.cancel",
  /** M4：Mock Publisher 提交发布（提交动作独立于回执落库审计） */
  GROWTH_PUBLISH_TASK_SUBMIT: "growth.publish.task.submit",
  /** M4：Export Package 打包落库（区别于通用 growth.export） */
  GROWTH_EXPORT_PACKAGE_CREATE: "growth.export.package.create",
  // ─── M5 波扩展（2026-09-17）：数据回流、实验与复盘（复用既有 growth.metrics.import /
  // growth.experiment.create / growth.experiment.conclude，R3 禁止万能枚举故动作分立）───
  /** M5：DeterministicMockMetricsProvider 指标同步（区别于人工 CSV 导入，source=mock） */
  GROWTH_METRICS_MOCK_SYNC: "growth.metrics.mock.sync",
  /** M5：覆盖导入（显式 confirmOverwrite，旧值记入 metadata） */
  GROWTH_METRICS_OVERWRITE: "growth.metrics.overwrite",
  /** M5：实验复盘 → 一键下一轮（新建 Round N Campaign + generateBriefs 注入复盘信号） */
  GROWTH_EXPERIMENT_NEXT_ROUND: "growth.experiment.next.round",
  /** 内容导出 */
  GROWTH_EXPORT: "growth.export",
  /** 表现数据导入（投放回流指标） */
  GROWTH_METRICS_IMPORT: "growth.metrics.import",
  /** 实验创建（A/B） */
  GROWTH_EXPERIMENT_CREATE: "growth.experiment.create",
  /** 实验结论 */
  GROWTH_EXPERIMENT_CONCLUDE: "growth.experiment.conclude",
  // ─── P11 营销工作室波扩展（2026-09-18）：Auto-Pilot 编排事件（用户裁决"做减法：
  // Agent 决策非关键环节"，编排链内部动作仍走各域既有枚举，此处仅记编排级事件）───
  /** 营销工作室：一键复刻 Run 创建（Campaign/Brief/Script/分镜自动编排完成） */
  GROWTH_STUDIO_RUN_CREATE: "growth.studio.run.create",
  /** 营销工作室：「生成」键（脚本整体审批 + 全镜头入队，关键决策①） */
  GROWTH_STUDIO_GENERATE: "growth.studio.run.generate",
  // ─── 配置医生 Config Doctor（2026-11-11，PR-1 只读诊断）───
  // 契约：§6.2.1「未注册即禁止调用」。修复类动作
  // （proposed / applied / failed / rolled_back）在 PR-3 注册后再调用。
  /** 对话内配置体检完成（只读，不产生任何配置写） */
  CONFIG_DOCTOR_DIAGNOSED: "config.doctor.diagnosed",
  // ─── 配置医生修复闭环（2026-11-11 PR-3，§6.5.1 单点审批例外）───
  /** 修复计划已生成并进入沙盒校验（未写活表） */
  CONFIG_DOCTOR_REPAIR_PROPOSED: "config.doctor.repair.proposed",
  /** 沙盒候选配置通过零写校验 */
  CONFIG_DOCTOR_SANDBOX_VERIFIED: "config.doctor.sandbox.verified",
  /** 用户确认风险并批准（单人审批，决策记录） */
  CONFIG_DOCTOR_REPAIR_ACKNOWLEDGED: "config.doctor.repair.acknowledged",
  /** 修复已应用到活表 */
  CONFIG_DOCTOR_REPAIR_APPLIED: "config.doctor.repair.applied",
  /** 修复应用失败（已补偿或待补偿） */
  CONFIG_DOCTOR_REPAIR_FAILED: "config.doctor.repair.failed",
  /** 修复被回滚（手动或 postcheck 自动） */
  CONFIG_DOCTOR_REPAIR_ROLLED_BACK: "config.doctor.repair.rolled_back",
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
  // PR-1：研究报告治理动作（V1/V2 落库与降级）— 与 §8.1 留痕义务一致
  AuditAction.RESEARCH_REPORT_PERSISTED,
  AuditAction.RESEARCH_REPORT_PRESENTATION_DEGRADED,
  // PR-3：研究报告工作流 8 节点 — 任一失败可由 task.force 追踪
  AuditAction.RESEARCH_REQUESTED,
  AuditAction.RESEARCH_WORKFLOW_CREATED,
  AuditAction.RESEARCH_PLAN_GENERATED,
  AuditAction.RESEARCH_EVIDENCE_RECEIVED,
  AuditAction.RESEARCH_EVIDENCE_FAILED,
  AuditAction.RESEARCH_REPORT_COMPOSED,
  AuditAction.RESEARCH_REPORT_VALIDATION_FAILED,
  AuditAction.RESEARCH_REPORT_QUALITY_EVALUATED,
  AuditAction.RESEARCH_REPORT_REWRITE_PROPOSED,
  AuditAction.RESEARCH_REPORT_REWRITE_EXECUTED,
  AuditAction.RESEARCH_RUN_COMPLETED,
  AuditAction.RESEARCH_RUN_FAILED,
  // PR-4：ResearchReportProfile / Harness 灰度回滚治理 — §8.1 留痕义务
  AuditAction.HARNESS_PROFILE_PROPOSED,
  AuditAction.HARNESS_PROFILE_APPROVED,
  AuditAction.HARNESS_PROFILE_CANARY_STARTED,
  AuditAction.HARNESS_PROFILE_CANARY_FAILED,
  AuditAction.HARNESS_PROFILE_ACTIVATED,
  AuditAction.HARNESS_PROFILE_ROLLED_BACK,
  AuditAction.HARNESS_PROFILE_WARNING,
  AuditAction.HARNESS_PROFILE_PROMPT_CHANGED,
  AuditAction.HARNESS_PROFILE_EVALUATOR_CHANGED,
] as const
