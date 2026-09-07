# 06 - 控制面：Agent、Harness 自演化与治理域

本文覆盖 HermesClaw 控制面（Hermes Control Kernel）的核心域：Agent 生命周期、Harness 自演化（评估→提案→审批→灰度→晋级/回滚）、能力注册表（Capability Registry）、OrrixCase 运行时、编排与工作流，以及"执行真相"证据链与答案组成。所有路径都遵守三条铁律：审计双写（预记录 + 终态更新）、workflowRunId / traceId 作为四层日志链的顶层关联键、fail-closed（查不到策略快照即拒绝执行）。

主要代码位置：[apps/web/src/lib/server](../../apps/web/src/lib/server)。数据库模型见 [prisma/schema.prisma](../../prisma/schema.prisma)（HarnessProposal L716、HarnessSnapshot L1690、HarnessCanary L1724、HarnessRollback L1765、EvolutionLog L1063、OrrixCase 系列 L3997 起）。事件契约类型来自 `@orrix/agent-os/event-contracts` 包（本仓库 packages/agent-os）。

## Agent 生命周期

### A-1 顶层服务文件

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [agent-mutations.ts](../../apps/web/src/lib/server/agent-mutations.ts) | Agent 变更与状态机治理：`patchAgent` 校验合法状态转移（`VALID_AGENT_STATUS_TRANSITIONS`，如 idle→running），边界变更（canDo/cannotDo）先过 `checkAutomationGate` + `checkConfirmValue` 二次确认；把状态置为 running 前要求 Harness 处于 active 或 none（由最新 HarnessProposal 状态派生）；`deleteAgent` 走审计 | `patchAgent`、`deleteAgent`、`AgentMutationError` |
| [agent-serializer.ts](../../apps/web/src/lib/server/agent-serializer.ts) | Agent 序列化白名单（B15 修复）：只输出 `AGENT_FIELDS_WHITELIST` 声明的业务字段，关系字段一律剥离；JSON 字段反序列化（category/bindSkills/bindConnectors/canDo/cannotDo/statsJson/harnessConfigJson） | `serializeAgent` |
| [agent-wizard-service.ts](../../apps/web/src/lib/server/agent-wizard-service.ts) | 向导式建 Agent 的完整编排（见 A 关键流程 1）：意图解析生成 TaskEnvelope，串联快照、门禁、审批/灰度、审计与回执 | `createAgentFromWizard`、`AgentWizardCreateResult`、`AgentWizardServiceError` |
| [agent-execute-service.ts](../../apps/web/src/lib/server/agent-execute-service.ts) | Agent 直接动作执行：`assertWithinBoundary` 越界即拦截（写 AgentLog + 审计），`selectModel`/`callLlmText` 调模型，`guardOutput` 过滤输出，`storeReceipt` 留痕。文件头标注 B14 技术债：未走 TaskEnvelope 契约、action 为自由字符串 | `executeAgentAction`、`AgentExecuteError` |
| [agent-harness-service.ts](../../apps/web/src/lib/server/agent-harness-service.ts) | 列表某 Agent 的 Harness 快照（最近 20 条），批量关联 canary（按 proposalId 一次查齐，B8 修复） | `listAgentHarnessSnapshots`、`SnapshotItem` |
| [agent-governance-service.ts](../../apps/web/src/lib/server/agent-governance-service.ts) | 聚合 Agent 治理视图（GovernanceBundle）：agent 摘要、harnessStatus/riskLevel、最新快照、activeCanary、近 5 提案、近审计、近 WorkflowRun、绑定摘要；供 `/api/agents/[id]/governance` 与 `/brain` 复用 | `getAgentGovernanceBundle`、`GovernanceBundle` |
| [agent-log.ts](../../apps/web/src/lib/server/agent-log.ts) | AgentLog 运行日志写入（AGENTS.md 4.4 闭环反馈的输入源）：`workspaceId` 缺失拒绝写入（P2-5 防 default 租户污染）；写失败静默不阻断 | `writeAgentLog`、`AgentLogSource` |
| [agents-md.ts](../../apps/web/src/lib/server/agents-md.ts) | 服务端加载仓库根 AGENTS.md 并缓存，裁剪治理摘要。P0 修复：治理条款全文属 RESTRICTED，`getGovernanceClause()` 不再向 LLM 注入 | `loadAgentsMd`、`getGovernanceClause` |

### A-2 运行端子目录 agent-runtime/

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [agent-runtime/agent-runner.ts](../../apps/web/src/lib/server/agent-runtime/agent-runner.ts) | 单个 Agent 的完整执行：加载 Industry Pack 资产取 templateId → `buildDagFromWorkflowTemplate` 组 DAG → 把 skill handler 映射为 `SKILL_EXEC_MAP` 执行器注入 → `runDag`（@orrix/agent-os/kernel/orchestration）→ 完成后 `emitAgentHeartbeat` + 写 AgentLog/WorkflowRun | `runAgent`、`AgentRunInput`、`AgentRunResult` |
| [agent-runtime/skill-executor.ts](../../apps/web/src/lib/server/agent-runtime/skill-executor.ts) | 各技能 handler 实现（雷达评分、政策 NLP 扫描、事件信号分类、市场流动 tick、实体图谱更新、假设解析、场景树构建、Harness 评估报告读取、提案草稿生成等），统一注册进 `SKILL_EXEC_MAP`；`emitAgentHeartbeat` 发 SSE | `SKILL_EXEC_MAP`、`emitAgentHeartbeat`、`SkillExecContext` |
| [agent-runtime/heartbeat-scheduler.ts](../../apps/web/src/lib/server/agent-runtime/heartbeat-scheduler.ts) | Agent 心跳调度器：按 manifest `agentBindings.heartbeatIntervalSec` 定时触发 `runAgent`；`heartbeatIntervalSec=0`（A4 类）永不自动触发；周期 10s 巡检，输出写 WorkflowRun.outputContext | `startHeartbeatScheduler`、`stopHeartbeatScheduler`、`dispatchHeartbeat` |

### A 关键流程

1. 向导建 Agent（agent-wizard-service）：`createAgentFromWizard` 先 `getWorkspaceActivePolicySnapshotVersion`（fail-closed，无 active 策略快照抛 400 `NO_ACTIVE_POLICY_SNAPSHOT`），再 `parseWizardIntent` 产出含真实 workflowRunId 的 TaskEnvelope，然后 `captureSnapshot` 拍 pre-canary 快照、`checkAutomationGate` 过门禁，低风险直接 `startCanary`、中高风险 `createApprovalCheckpoint`（24h 过期），全程 `withTraceStep` 记录 reasoning trace、`writeAuditLog` 预记录、`storeReceipt` 落回执，最终返回含 auditTraceId/executionSummary 的结果。

2. 心跳执行链（heartbeat-scheduler → agent-runner）：调度器每 10s 检查各 Agent 到期情况，到点调用 `runAgent`；执行器加载 manifest/agent 模板得到 templateId，组 DAG 并把 handler 逐一解析为 `SKILL_EXEC_MAP` 中的执行器（未匹配 handler 降级为 no-op 不中断 DAG），`runDag` 跑完后更新 WorkflowRun、写 AgentLog 并发 SSE 心跳；全程 try/catch，异常时兜底把 run 置为 failed。

3. 治理变更约束与视图：`patchAgent` 只允许白名单状态转移，且启动 Agent 需 Harness 已激活（`getAgentHarnessStatus` 读最新 HarnessProposal）；`getAgentGovernanceBundle` 一次性聚合快照、canary、提案、审计、run 五类信息，避免路由层散查询。

## Harness 自演化与治理

### B-1 评估引擎（harness-eval 是重导出壳，实现拆在 harness/ 子目录）

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [harness-eval.ts](../../apps/web/src/lib/server/harness-eval.ts) | 兼容层壳：re-export orchestrator/metrics/report-builder 的实现，并保留 EvalInput/EvalReport 类型与 `evaluateHarnessRun`（旧入口，可注入 deps） | `runHarnessEvaluation`、`evaluateHarnessRun`、`EvalReport` |
| [harness/orchestrator.ts](../../apps/web/src/lib/server/harness/orchestrator.ts) | 评估主编排（P2-3 拆分）：冷却限流（auto 触发 15 分钟）→ 读窗口日志 → 统计指标 → 触发判断 → 路由模型 → AI 分析 → 输出安检 → 提案落库 → 写 EvolutionLog | `runHarnessEvaluation`、`HarnessEvalDeps` |
| [harness/metrics.ts](../../apps/web/src/lib/server/harness/metrics.ts) | 纯函数指标：`EVAL_WINDOW_HOURS=72`、`ERROR_RATE_THRESHOLD=0.15`、`TREND_LOOKBACK=3`、`isTrendingUp`（连续上升）、`isErrorStatus`（兼容中英文失败写法）、`buildLogSummary`（按 agent 分组分层采样）、`computeMetrics` | `computeMetrics`、`buildLogSummary`、`isTrendingUp` |
| [harness/eval-window.ts](../../apps/web/src/lib/server/harness/eval-window.ts) | 评估窗口数据采集：拉取窗口内 AgentLog、历史错误率、零日志场景分类 | `loadEvalWindowLogs`、`fetchRecentErrorRates`、`classifyZeroLogScenario` |
| [harness/report-builder.ts](../../apps/web/src/lib/server/harness/report-builder.ts) | 组装评估报告、写 EvolutionLog、`scanProposalForSensitiveClaims` 对 AI 提案内容做安检（告警不阻断） | `buildEvaluationReport`、`writeEvolutionLog` |
| [harness-llm.ts](../../apps/web/src/lib/server/harness-llm.ts) | AI 分析：`analyzeHarnessLogs` 用结构化输出 JSON Schema（六组件枚举约束 targetComponent，限"任务边界/上下文供给/工具接入/反馈闭环/安全护栏/进化调度器"）产 `HarnessAnalysis{draft, provider, model}`；另提供容错 JSON 解析器 | `analyzeHarnessLogs`、`parseJsonLoose`、`repairLooseJson` |
| [harness/harness-spec-generator.ts](../../apps/web/src/lib/server/harness/harness-spec-generator.ts) | 由评估结论生成 Harness 规格/演进描述 | `generateHarnessSpec` |
| [harness/harness-rollback.ts](../../apps/web/src/lib/server/harness/harness-rollback.ts) | Harness 提案级回滚实现（顶层 rollback.ts 与 harness-proposal-rollback-service 亦关联，详见 12 文档） | `rollbackHarnessProposal` |

### B-2 提案、审批、灰度、回滚与守护

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [proposal-engine.ts](../../apps/web/src/lib/server/proposal-engine.ts) | 由评估报告生成升级提案：AI 分流（失败则按 errorRate>0.3/0.1 硬编码降级）；写 HarnessProposal（HEP- 编号、draft、triggerReason=EVAL_WINDOW_ADAPTIVE）；高/关键风险追加 `createApprovalCheckpoint`（72h），policySnapshotVersion 读取失败降级 'unknown' 并写审计 | `generateProposal` |
| [harness-proposal-service.ts](../../apps/web/src/lib/server/harness-proposal-service.ts) | 提案生命周期决策：`decideProposal`（approve/reject，带 confirm 校验）、`applyProposalChangesIfAny`（approved 后把变更落地到 Agent/SkillBinding）；头注释明确与 approval.ts 的分工：approval.ts 管高危动作执行前的人工审批门禁，本文件管 Agent 演化提案，两路径可串联 | `serializeProposal`、`findProposalByIdOrAlias`、`decideProposal` |
| [harness-proposal-rollback-service.ts](../../apps/web/src/lib/server/harness-proposal-rollback-service.ts) | 按提案回滚（zod 校验输入） | `rollbackHarnessProposalById` |
| [harness-snapshot.ts](../../apps/web/src/lib/server/harness-snapshot.ts) | Harness 快照：`captureSnapshot` 读 Agent 全配置 + WorkflowTemplate/Skill/Connector 绑定 + memoryPolicy + policySnapshotVersion，同一事务把旧 active 置 superseded 再建新快照并审计；类型 pre-canary/pre-active/manual/scheduled；状态 active/superseded/rolled-back-to | `captureSnapshot`、`getLatestSnapshot`、`listSnapshots`、`markSnapshotAsRestoredTo` |
| [approval.ts](../../apps/web/src/lib/server/approval.ts) | 人工审批门禁（ApprovalCheckpoint 表，schema L1433）：`createApprovalCheckpoint`（含 tryAiSafetyAutoApprove 钩子：低风险可 auto-approved 跳过 pending）、`decideApprovalCheckpoint`（L3/L4 二次确认 runL3Gate）、`expireStaleCheckpoints`、`listPendingCheckpoints`；过期常量 72h/24h | `createApprovalCheckpoint`、`decideApprovalCheckpoint`、`expireStaleCheckpoints` |
| [canary.ts](../../apps/web/src/lib/server/canary.ts) | 灰度（HarnessCanary 表，schema L1724）：`startCanary` 前置校验 proposal 必须 approved、同提案仅一 canary；同一事务建 canary(running) 并把 proposal 置 canary；workflowRunId 经 `resolveWorkflowRunId` 解析（P1-9）；阈值来自 @orrix/agent-os/kernel 的 `DEFAULT_CANARY_THRESHOLDS` | `startCanary`、`evaluateCanaryHealth`、`promoteCanary`、`abortCanary` |
| [rollback.ts](../../apps/web/src/lib/server/rollback.ts) | 回滚执行（HarnessRollback 表，schema L1765）：`executeRollback` 记录 restoredFields 字段级 diff 并恢复 Agent 到指定快照，5 分钟超时（`ROLLBACK_TIMEOUT_MS`）；triggerType auto/manual/emergency；配套 `retryFailedRollback` | `executeRollback`、`retryFailedRollback`、`getRollback`、`listRollbacks` |
| [guardrail.ts](../../apps/web/src/lib/server/guardrail.ts) | 执行前守护：`checkAutomationGate`（自动化等级 x 风险等级门禁）、`checkConfirmQuery`/`checkConfirmValue`（二次确认）、`validateTaskAutomationLevel` | `checkAutomationGate`、`checkConfirmValue` |
| [policy-snapshot-service.ts](../../apps/web/src/lib/server/policy-snapshot-service.ts) | 策略快照版本读取：`ensureWorkspacePolicySnapshot`、`getWorkspaceActivePolicySnapshotVersion`（缺失抛 `PolicySnapshotMissingError`，fail-closed）、`tryGetWorkspaceActivePolicySnapshotVersion` | `getWorkspaceActivePolicySnapshotVersion`、`tryGetWorkspaceActivePolicySnapshotVersion` |
| [governance-timers.ts](../../apps/web/src/lib/server/governance-timers.ts) | 治理后台定时器：canary 健康评估（互斥锁防与 cron 双跑）+ stale 审批检查点过期清理；每次巡检写平台级审计（maintenance.governance-timers.*） | `startGovernanceTimers`、`stopGovernanceTimers` |

### B-3 审计三件套

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [audit.ts](../../apps/web/src/lib/server/audit.ts) | 审计写入（AuditLog）：`writeAuditLog`（轻量）、`createAuditEntry`（预记录 pending 模式，返回 auditId）、`updateAuditEntry`（执行后置 success/failed）、`actorFromSession`；contextSnapshot 经脱敏写入 | `createAuditEntry`、`updateAuditEntry`、`writeAuditLog`、`actorFromSession` |
| [audited-write.ts](../../apps/web/src/lib/server/audited-write.ts) | 审计双写包装器：`auditedWrite<T>` 把一次写与其审计绑定，审计失败按策略失败 | `auditedWrite` |
| [audit-text.ts](../../apps/web/src/lib/server/audit-text.ts) | 审计文案清洗：`sanitizeAuditReason`（限长 500，防注入） | `sanitizeAuditReason` |

### B 关键流程

1. 自演化闭环：`runHarnessEvaluation`（auto 每 72h 评估窗口、15 分钟冷却）→ `loadEvalWindowLogs`（读 AgentLog）→ `computeMetrics` → 触发判断（errorRate>15% 或 0 日志或连续 3 次上升）→ `selectModel` 路由 → `analyzeHarnessLogs`（六组件约束产出 draft）→ `scanProposalForSensitiveClaims` 安检 → 写 HarnessProposal(draft) + `writeEvolutionLog`；高/关键风险由 proposal-engine 追加 ApprovalCheckpoint（72h 过期）。

2. 提案→审批→灰度→晋级/回滚：`decideProposal(approve)` → 变更落地 `applyProposalChangesIfAny` 并触发 canary（approval.deps.triggerCanary）→ `startCanary`（快照 captureSnapshot 前置）→ 观察窗口内 `evaluateCanaryHealth` 按阈值（promotionSuccessRate / abortErrorRate）决策 → `promoteCanary`（proposal 置 active）或 `abortCanary` → 需回滚时 `executeRollback` 恢复至快照并记录 restoredFields diff；每个动作 `createAuditEntry` 预记录、完成 `updateAuditEntry`，均以 workflowRunId/traceId 为顶层关联键。

3. 后台巡检：`startGovernanceTimers` 常驻两个定时器：canary 健康评估（互斥防重入）与 `expireStaleCheckpoints`（把超时审批置过期），两者失败都写 maintenance.* 审计而非静默。

## 能力注册表域

### C-1 顶层（旧入口）与废弃装饰

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [capability-registry.ts](../../apps/web/src/lib/server/capability-registry.ts) | 能力注册/解析/健康/生命周期入口：`registerCapability`、`resolveCapability`、`recordCapabilityUsage`、`refreshCapabilityHealth`（健康阈值常量 HEALTH_SUCCESS_RATE_* / HEALTH_MAX_LATENCY_*，24h 滚动窗）、`deprecateCapability`、`yankCapability`、`reactivateCapability`；运行时绑定 `bindRuntimeToCapability` / `resolveCapabilityBinding` / `listBoundCapabilities` | `registerCapability`、`resolveCapability`、`deprecateCapability`、`yankCapability` |
| [capability-deprecation.ts](../../apps/web/src/lib/server/capability-deprecation.ts) | 弃用响应头装饰器 | `withDeprecationHeaders`、`withDeprecation` |

### C-2 capability-registry/ 子目录（N1/N2 新架构）

| 文件/目录 | 职责 | 关键导出 |
| --- | --- | --- |
| [registry-service.ts](../../apps/web/src/lib/server/capability-registry/registry-service.ts) | 写服务层：Contract/Implementation/Binding 生命周期。强制写流水线：校验（N0 validate*）→ 守卫 → 幂等检查 → 权限（会话身份入 GovernanceContext，禁止请求体带身份）→ DB 写 + 审计双写（fail-closed）→ 生命周期规则（晋升走审批、任意→revoked 立即生效） | `registerContract`、`registerImplementation`、`upsertBinding`、`requestLifecycleTransition`、`executeLifecycleTransition`、`revokeCapability` |
| [registry-query.ts](../../apps/web/src/lib/server/capability-registry/registry-query.ts) | 读服务层：批量解析候选（一次查询 N1-R3）、列表、绑定、记分卡 | `listCapabilities`、`getCapability`、`resolveCapabilities`、`getScorecard` |
| [fail-closed-audit.ts](../../apps/web/src/lib/server/capability-registry/fail-closed-audit.ts) | 审计双写包装：任一审计失败抛 `AuditWriteFailedError` 整体回滚 | `auditedRegistryWrite` |
| [route-audit.ts](../../apps/web/src/lib/server/capability-registry/route-audit.ts) | 路由级审计事件写入 | `writeRouteAudit` |
| [selector/selector.ts](../../apps/web/src/lib/server/capability-registry/selector/selector.ts) | 选择主编排（纯编排零 IO）：召回→衔接→评分→排序→选择→冻结 CapabilityCandidateSet，带 estimated/weightSource/degraded 审计元数据；`enabled=false` 时降级 passthrough（N1 直通） | `selectCapabilities`、`SelectionResult` |
| [selector/factors.ts](../../apps/web/src/lib/server/capability-registry/selector/factors.ts) | 七因子：match/quality/evidence/health/cost/latency/risk，含 min-max 归一 | `matchFactor`、`qualityFactor`、`healthFactor`、`computeBreakdown` |
| [selector/scorer.ts](../../apps/web/src/lib/server/capability-registry/selector/scorer.ts)、[selector/ranker.ts](../../apps/web/src/lib/server/capability-registry/selector/ranker.ts) | 加权评分与排序选择（top-1 / top-2-cross-check / minimal-dag；top2 分差阈值默认 0.05） | `weightedScore`、`rankAndSelect`、`SelectMode` |
| [selector/weights.ts](../../apps/web/src/lib/server/capability-registry/selector/weights.ts) | 权重默认值与校验、覆盖解析（非法回退默认） | `DEFAULT_WEIGHTS`、`validateWeights`、`resolveWeights` |
| [scorecard/scorecard-builder.ts](../../apps/web/src/lib/server/capability-registry/scorecard/scorecard-builder.ts) | 记分卡构建：维度分数 → EvaluationReport 形状 → Markdown | `computeDimensions`、`buildScorecard`、`toEvaluationReport` |
| [scorecard/promotion-gate.ts](../../apps/web/src/lib/server/capability-registry/scorecard/promotion-gate.ts) | 晋升门禁：incident 硬门禁 `HARD_BLOCK_INCIDENTS`（security/compliance/cross-tenant/forged-receipt 一票否决） | `evaluatePromotionGate`、`PromotionGateResult` |
| [scorecard/promotion-proposal.ts](../../apps/web/src/lib/server/capability-registry/scorecard/promotion-proposal.ts) | 晋升/撤销提案构造：达标 `shouldProposePromotion` → `buildPromotionProposal`；`shouldProposeRevocation`/`buildRevocationProposal` | `buildPromotionProposal`、`shouldProposePromotion` |
| [scorecard/promotion-service.ts](../../apps/web/src/lib/server/capability-registry/scorecard/promotion-service.ts) | 晋升执行入口：算分卡并执行 promote（严禁自动，须经审批） | `computeScorecard`、`promoteCapability` |
| [scorecard/attribution.ts](../../apps/web/src/lib/server/capability-registry/scorecard/attribution.ts) | 因子归因：消融/Shapley 贡献分解 | `ablationAttribution`、`shapleyAttribution` |
| [scorecard/incident.ts](../../apps/web/src/lib/server/capability-registry/scorecard/incident.ts)、[scorecard/config.ts](../../apps/web/src/lib/server/capability-registry/scorecard/config.ts) | incident 记录与默认配置 | `recordCapabilityIncident`、`DEFAULT_SCORECARD_CONFIG` |
| [scorecard/weights-advisor.ts](../../apps/web/src/lib/server/capability-registry/scorecard/weights-advisor.ts) | 依据历史表现建议权重 | `suggestWeights` |
| [scorecard/prisma-datasource.ts](../../apps/web/src/lib/server/capability-registry/scorecard/prisma-datasource.ts)、[scorecard/prisma-promotion-writes.ts](../../apps/web/src/lib/server/capability-registry/scorecard/prisma-promotion-writes.ts) | 记分卡数据源与晋升写接线 | `createPrismaScorecardDataSource`、`createPrismaPromotionWrites` |

数据库侧对应 OrrixCapabilityContract / OrrixCapabilityImplementation / OrrixCapabilityPolicyBinding / OrrixCapabilityRuntimeStatus / OrrixCapabilityAuditEvent（schema L3920 起）以及 CapabilityVersion、CapabilityUsageLog。

### C 关键流程

1. 注册到记分卡：`registerContract` → `registerImplementation`（validate* + 幂等键 + `auditedRegistryWrite` 双写）→ `recordCapabilityUsage` 积累观测 → scorecard `computeScorecard`（各维度分数）→ `evaluatePromotionGate`（security/compliance/cross-tenant/forged-receipt 类 incident 硬阻断）→ 达标 `shouldProposePromotion` + `buildPromotionProposal` → 晋升走 `requestLifecycleTransition`/`executeLifecycleTransition` 审批流（无 auto-promotion，见测试 no-auto-promotion.test.ts）。

2. 运行期选择：registry-query `resolveCapabilities` 一次批量查出候选与观测 → selector `selectCapabilities`（factor 分解 → `weightedScore` → `rankAndSelect`）产出冻结 CandidateSet；任一环节异常或 `selector.enabled=false` 时 passthrough 降级为 N1 纯过滤直通，并标注 degraded 原因供审计。

## Case 运行时域

与 [schema.prisma](../../prisma/schema.prisma) 中 OrrixCase（L3997）/ OrrixCaseEpoch / OrrixCaseCheckpoint / OrrixCaseSignal 系列一一对应（表名 orrix_cases 等）。

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [case-runtime/case-service.ts](../../apps/web/src/lib/server/case-runtime/case-service.ts) | Case 纯函数状态机（N4-2）：9 态（DRAFT/ACTIVE/WAITING_EXTERNAL/WAITING_APPROVAL/AT_RISK/COMPENSATING/COMPLETED/CANCELLED/FAILED）；合法迁移表 + `advanceCase`（非法抛 CaseTransitionError）。头注释：状态推进只由 ORRIX Core 决策触发，Epoch 执行器禁止自行推进 | `advanceCase`、`CaseStatus`、`CaseTransition`、`TERMINAL_STATUSES` |
| [case-runtime/case-repository.ts](../../apps/web/src/lib/server/case-runtime/case-repository.ts) | DB 读写：建 Case（idempotencyKey 唯一）、状态更新（带 currentEpoch 乐观）、写 Signal/Checkpoint/Epoch | `createCase`、`getCase`、`updateCaseStatus`、`writeSignal`、`writeCheckpoint`、`writeEpoch` |
| [case-runtime/case-workflow.ts](../../apps/web/src/lib/server/case-runtime/case-workflow.ts) | Signal 接收接线：`receiveCaseSignal` = getCase → `writeSignal`（幂等去重，重复返回 deduped）→ `handleSignal` 映射迁移 → `advanceCase` → 持久化 | `receiveCaseSignal`、`CaseWorkflowError` |
| [case-runtime/checkpoint-writer.ts](../../apps/web/src/lib/server/case-runtime/checkpoint-writer.ts) | 构造 CaseCheckpoint：frozenVersions（版本冻结）+ contextSnapshot | `buildCheckpoint`、`CaseCheckpoint`、`VersionFreeze` |
| [case-runtime/epoch-runner.ts](../../apps/web/src/lib/server/case-runtime/epoch-runner.ts) | Epoch 执行（每轮收敛迭代） | `runEpoch`、`EpochResult` |
| [case-runtime/epoch-finalize.ts](../../apps/web/src/lib/server/case-runtime/epoch-finalize.ts) | Epoch 收尾：由节点结果推导质量分、终态化 | `deriveEpochQuality`、`finalizeEpoch` |
| [case-runtime/signal-handler.ts](../../apps/web/src/lib/server/case-runtime/signal-handler.ts) | 信号分发：类型 approval/external/timeout/callback → 迁移 | `handleSignal`、`CaseSignal`、`SignalType` |
| [case-runtime/idempotency.ts](../../apps/web/src/lib/server/case-runtime/idempotency.ts) | 幂等键工具（signal/timer/approval 各自命名空间） | `idempotencyKey`、`signalIdempotencyKey`、`approvalIdempotencyKey` |
| [case-runtime/case-timeout-scanner.ts](../../apps/web/src/lib/server/case-runtime/case-timeout-scanner.ts) | 超时扫描：按 @@index([status, deadlineAt]) 找出 WAITING_* 超时 Case 并发 timeout 信号 | `scanCaseTimeouts` |

### D 关键流程

1. 信号推进：外部回调/审批结果进入 `receiveCaseSignal` → `writeSignal` 以幂等键落库（重复即 deduped）→ `handleSignal` 把 Signal 类型映射为迁移（如 approval_approved / external_received）→ `advanceCase` 校验迁移边并返回新态 → `updateCaseStatus` 持久化。Case 在 WAITING_APPROVAL/WAITING_EXTERNAL 时设置 deadlineAt。

2. Epoch 与检查点：每个 Epoch（[caseId, epochNo] 唯一）`runEpoch` 前用 `buildCheckpoint` 冻结版本与上下文快照（OrrixCaseCheckpoint），epoch 结束 `finalizeEpoch` 由节点结果推导质量并把结论交给 ORRIX Core；Core 决策（收敛/受阻/需补偿）才允许推进 Case 状态，形成"信号→epoch→checkpoint→Core 决策→状态迁移"闭环。

3. 超时巡检：`scanCaseTimeouts` 定期扫描，把超时等待的 Case 转成 timeout 信号进入常规信号处理链。

## 编排与工作流

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [orchestrator.ts](../../apps/web/src/lib/server/orchestrator.ts) | 会话式多智能体编排：建 Session（15 分钟超时、上限 8 子代理）、`dispatchSubAgentTask`（带重试 2 次）、`runOrchestration`（按 `assessParallelizability` 合并结果，默认 union）、`resumeOrchestrationSession` 断点恢复；P0-8 起每处关键动作同步写 ExecutionEvent | `createOrchestrationSession`、`runOrchestration`、`resumeOrchestrationSession`、`assessParallelizability` |
| [conversation-orchestrator.ts](../../apps/web/src/lib/server/conversation-orchestrator.ts) | 对话响应编排：`classifyConversationIntent` 意图分类 → `isIntentAllowed`（意图白名单）→ `decideAnswerMode` 选择答案模式 → `respondToConversation` | `respondToConversation`、`classifyConversationIntent`、`decideAnswerMode` |
| [workflow-execute-service.ts](../../apps/web/src/lib/server/workflow-execute-service.ts) | WorkflowRun 执行治理（P0-007 修复）：归属校验 → 反向查验 pending ApprovalCheckpoint（存在即 403 `WorkflowRunApprovalPendingError`）→ `createAuditEntry` 预审计 → runtime-engine.executeWorkflowRun → `updateAuditEntry` 收尾（失败不再静默） | `dispatchWorkflowRunExecution` |
| [workflow-run-starter.ts](../../apps/web/src/lib/server/workflow-run-starter.ts) | 启动 Agent 工作流 run（建 WorkflowRun + ExecutionEvent）与 `resumeWorkflowRun` | `startAgentWorkflowRun`、`resumeWorkflowRun` |
| [workflow-run-completion-service.ts](../../apps/web/src/lib/server/workflow-run-completion-service.ts) | 完成 run 的幂等收口（NotFound/Forbidden/AlreadyCompleted 错误细分） | `completeWorkflowRun` |
| [workflow-run-resolver.ts](../../apps/web/src/lib/server/workflow-run-resolver.ts) | 统一解析治理动作的 workflowRunId（找不到可 `createGovernanceRunIfMissing` 建治理 run，fail-closed），供 canary/rollback/审批复用 | `resolveWorkflowRunId`、`WorkflowRunRequiredError` |
| [execution-proposal-service.ts](../../apps/web/src/lib/server/execution-proposal-service.ts) | 面向 OpenClaw 的"执行提案"生命周期：创建/查询/取消/`requestRollback`（失败补偿请求）/事件投影 | `createExecutionProposal`、`cancelExecutionProposal`、`requestRollback`、`listExecutionProposalEvents` |
| [execution-proposal-policy.ts](../../apps/web/src/lib/server/execution-proposal-policy.ts) | 纯策略函数：候选步骤选择、风险定级（RISK_WEIGHT）、`computeRequiresHumanApproval`、`deriveAutomationLevel`、补偿策略解析 | `selectExecutionCandidates`、`computeProposalRiskLevel`、`computeRequiresHumanApproval` |
| [execution-proposal-dispatch-service.ts](../../apps/web/src/lib/server/execution-proposal-dispatch-service.ts) | 把已审批的执行提案派发给 OpenClaw | `dispatchExecutionProposal` |
| [execution-event-ingest-service.ts](../../apps/web/src/lib/server/execution-event-ingest-service.ts) | OpenClaw 事件回传入口：Zod 校验 → 关联一致性（workspaceId/taskId/workflowRunId/proposalId）→ eventId 幂等 → 审计 → 更新 proposal 状态投影与 Answer 投影 → 终态事件（run.completed/failed/cancelled）触发 ExecutionSummary | `ingestExecutionEvent` |
| [task-dispatch-service.ts](../../apps/web/src/lib/server/task-dispatch-service.ts) | 从对话/快捷任务分发 Task（TaskEnvelope） | `dispatchTaskFromChat`、`DispatchTaskResult` |
| [task-mutations.ts](../../apps/web/src/lib/server/task-mutations.ts) | 任务补丁/取消 | `patchTask`、`cancelTask` |
| [conversation-mutations.ts](../../apps/web/src/lib/server/conversation-mutations.ts) | 会话 CRUD 变更（get/delete/patch） | `getConversation`、`deleteConversation`、`patchConversation` |
| [conversation-projection.ts](../../apps/web/src/lib/server/conversation-projection.ts) | 会话投影聚合（约 1600 行，含批量投影） | `projectConversation`、`projectConversations` |

### E 关键流程

1. 对话执行链：用户消息 → conversation-orchestrator（分类意图 + 白名单 + 选答案模式）→ 需编排时 orchestrator 建 Session 并 `dispatchSubAgentTask` 并行拆解（assessParallelizability）→ `runOrchestration` 合并 → 结果经工作流服务启动 `startAgentWorkflowRun`。

2. 工作流治理执行：`startAgentWorkflowRun` 建 run → `dispatchWorkflowRunExecution` 做审批回校（pending ApprovalCheckpoint 即拦截）与预审计 → runtime-engine 执行 → OpenClaw 回传 ExecutionEvent → `ingestExecutionEvent` 幂等持久化并逐步投影（proposal/answer 状态跟随），终态触发 `generateExecutionSummary`；`resolveWorkflowRunId` 保证治理动作（canary/rollback/approval）也挂在同一条 workflowRunId 链上。

3. 执行提案流：`execution-proposal-policy` 纯函数从候选定风险与人审需求 → `createExecutionProposal`（落库 + 审计）→ 人审通过后 `dispatchExecutionProposal` 交 OpenClaw → 失败经 `requestRollback` 走补偿。

## 执行真相与答案链

### F-1 回执与摘要（执行真相源）

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [receipt-store.ts](../../apps/web/src/lib/server/receipt-store.ts) | ActionReceipt 存储与查询（schema L1807）：写入时自动算 `generateReceiptHash`（SHA-256 前 16 字符），`verifyReceiptHash` 读后核验防篡改重哈希；`findMissingReceipts` 检高危写缺回执 | `storeReceipt`、`getEnrichedReceiptsByWorkflowRun`、`findMissingReceipts` |
| [action-receipt-service.ts](../../apps/web/src/lib/server/action-receipt-service.ts) | 回执查询服务（分页/重试信息） | `ActionReceiptService` |
| [action-receipt-ingest-service.ts](../../apps/web/src/lib/server/action-receipt-ingest-service.ts) | 连接器回执入站（校验后交 receipt-store） | `ingestActionReceipt` |
| [execution-summary-store.ts](../../apps/web/src/lib/server/execution-summary-store.ts) | ExecutionSummary 表读写与聚合、可另存记忆 | `computeExecutionSummaryAggregates`、`storeExecutionSummary`、`saveExecutionSummaryToMemory` |
| [execution-summary-service.ts](../../apps/web/src/lib/server/execution-summary-service.ts) | 生成执行摘要（终态事件触发） | `generateExecutionSummary` |
| [reasoning-trace.ts](../../apps/web/src/lib/server/reasoning-trace.ts) | 推理轨迹（ReasoningTrace 表，schema L297）：内存内 trace（inputs/outputs 敏感字段自动 [REDACTED]）→ 一次落库；`withTraceStep` 便捷包步 | `createTrace`、`withTraceStep`、`finalizeTrace`、`saveReasoningTrace`、`listReasoningTraces` |

### F-2 证据与答案组成

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [answer-evidence-service.ts](../../apps/web/src/lib/server/answer-evidence-service.ts) | 证据引用构造与校验（模型推理/工作区文件/用户附件/记忆四类），强弱证据分级（`isStrongEvidenceKind`）、`hasExecutionEvidence`（无执行证据的回答要弱化） | `createModelInferenceEvidence`、`validateEvidenceRefs`、`auditEvidenceAttached` |
| [answer-composition-service.ts](../../apps/web/src/lib/server/answer-composition-service.ts) | 由证据与执行输出组装最终答案视图 | `composeAnswer`、`ComposeAnswerInput` |
| [answer-quality-evaluator.ts](../../apps/web/src/lib/server/answer-quality-evaluator.ts) | 候选答案质量评估（多候选择优） | `evaluateAnswerCandidate` |
| [answer-persistence.ts](../../apps/web/src/lib/server/answer-persistence.ts) | 答案快照持久化（zod 契约 + 按 requestId 查） | `persistAnswerSnapshot`、`findAnswerSnapshotByRequestId` |
| [answer-execution-projection-service.ts](../../apps/web/src/lib/server/answer-execution-projection-service.ts) | 答案侧执行投影（随事件流更新 eventStreamStatus） | `updateAnswerExecutionProjection` |
| [answer-template-resolver.ts](../../apps/web/src/lib/server/answer-template-resolver.ts) | 答案模板解析（可替换，no-op 兜底） | `resolveAnswerTemplate`、`setAnswerTemplateResolver` |
| [evidence-helpers.ts](../../apps/web/src/lib/server/evidence-helpers.ts) | 证据采集助手：workspace 运行时健康、Agent/WorkflowRun/Approval/Connector 证据（含批量） | `getAgentEvidence`、`getWorkflowRunEvidence`、`getConnectorEvidence`、`getWorkspaceRuntimeHealth` |

### F-3 模型接入与输出护栏

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [model-router.ts](../../apps/web/src/lib/server/model-router.ts) | 模型路由：`selectModel` 按 taskType（chat/workflow/analysis/generation）x 风险级选 provider/model；工作区级设置覆盖 | `selectModel`、`getWorkspaceModelSettings` |
| [llm-provider.ts](../../apps/web/src/lib/server/llm-provider.ts) | 多厂商调用层（anthropic/deepseek/openai/gemini/minimax/zai/moonshot）：`callLlmText`/`callLlmJson` + 各家直连（callDeepSeekText/callMiniMaxText/callOpenAICompatJson 等），使用统计 | `callLlmText`、`callLlmJson`、`resolveLlmProvider`、`listLlmProviders` |
| [llm-output-guard.ts](../../apps/web/src/lib/server/llm-output-guard.ts) | LLM 输出结构校验（markdown 完整性，防截断/乱码） | `validateLlmMarkdownOutput` |
| [confidential-output-filter.ts](../../apps/web/src/lib/server/confidential-output-filter.ts) | 机密泄漏检测与流式内容守卫 | `checkConfidentialLeak`、`filterConfidentialOutput`、`StreamingContentGuard` |
| [confidential-prompt.ts](../../apps/web/src/lib/server/confidential-prompt.ts) | 构造保密指令注入 system prompt | `buildConfidentialGuardInstruction` |
| [output-guard.ts](../../apps/web/src/lib/server/output-guard.ts) | 最终输出兜底：`guardOutput` + DLP 正则 `scanDlpRules` | `guardOutput`、`scanDlpRules` |

### F 关键流程

1. 执行真相记录：OpenClaw/连接器执行完写 ActionReceipt（receiptHash 自动生成，读出时 `verifyReceiptHash` 核验）→ 事件回传 ingestExecutionEvent 幂等落 ExecutionEvent → 终态触发 `generateExecutionSummary` 写 ExecutionSummary；全程 traceId 与 workflowRunId 顶层贯穿（四层链 AuditLog → ActionReceipt → ExecutionSummary → AgentLog）。

2. 可溯源回答：`composeAnswer` 前经 `answer-evidence-service` 构造证据引用（校验引用可解析、无执行证据的弱证据会被 `hasExecutionEvidence` 标记降级），`answer-quality-evaluator` 评估候选，`reasoning-trace` 把意图解析到 LLM 推理逐步留痕，最后 `persistAnswerSnapshot` 落答案快照、`updateAnswerExecutionProjection` 同步执行投影；输出经 `confidential-output-filter` 与 `output-guard` 双重过滤后才回给前端。

## 安全防线（概述）

| 文件/目录 | 职责 | 关键导出 |
| --- | --- | --- |
| [context-security/prompt-injection-detector.ts](../../apps/web/src/lib/server/context-security/prompt-injection-detector.ts) | 提示注入模式检测（多种 pattern 分类） | `detectPromptInjection` |
| [context-security/exfiltration-detector.ts](../../apps/web/src/lib/server/context-security/exfiltration-detector.ts) | 外泄模式检测（凭证/密钥特征） | `detectExfiltration` |
| [context-security/output-dlp-gate.ts](../../apps/web/src/lib/server/context-security/output-dlp-gate.ts) | 输出 DLP 门：命中即拦 + incident 回调 | `evaluateOutput`、`registerLeakIncidentCallback` |
| [context-security/emergency-circuit-breaker.ts](../../apps/web/src/lib/server/context-security/emergency-circuit-breaker.ts) | 紧急熔断：`tripCircuitBreaker`/`isContextInjectionBlocked`/`assertContextInjectionAllowed`/`safeContextValue`；[circuit-breaker-backend.ts](../../apps/web/src/lib/server/context-security/circuit-breaker-backend.ts) 提供 Prisma 多实例后端 | `tripCircuitBreaker`、`isContextInjectionBlocked` |
| [context-security/capsule-store.ts](../../apps/web/src/lib/server/context-security/capsule-store.ts) | 上下文胶囊（capsule）内存存储（TTL 过期） | `getCapsuleStore`、`createCapsuleStore` |
| [context-security/policy-version-manager.ts](../../apps/web/src/lib/server/context-security/policy-version-manager.ts) | 安全策略版本管理：注册 → canary → active 晋升/回滚，semver 校验；供 resolveVersionForWorkspace 选版 | `registerPolicyVersion`、`promoteToActive`、`rollbackPolicyVersion`、`resolveVersionForWorkspace` |
| [context-security/audit-recorder.ts](../../apps/web/src/lib/server/context-security/audit-recorder.ts) | 上下文安全审计记录器（事件 → 溢出缓冲；连续审计失败达阈值触发熔断 `AUDIT_FAILURE_TRIP_THRESHOLD`） | `recordContextSecurityEvent`、`auditContextInjectionBlocked` 等系列 |
| [context-security/restricted-blocklist.ts](../../apps/web/src/lib/server/context-security/restricted-blocklist.ts) | RESTRICTED 资源清单（治理文件、字段/值模式、禁入请求字段） | `RESTRICTED_RESOURCE_CLASSES`、`RESTRICTED_GOVERNANCE_FILES` |
| [context-security/broker/context-broker.ts](../../apps/web/src/lib/server/context-security/broker/context-broker.ts) | 上下文代理：请求校验 → 策略评估 → 检索执行 → 脱敏 → 组装/消费上下文胶囊（RESTRICTED 内容不进入 LLM 上下文） | `validateContextRequest`、`evaluatePolicy`、`executeRetrieval`、`redactRetrievedItems`、`buildContextCapsule` |
| [boundary.ts](../../apps/web/src/lib/server/boundary.ts) | Agent 任务边界（canDo/cannotDo）校验，越界返回 violation | `assertWithinBoundary`、`BoundaryCheckResult` |
| [ai-safety/risk-assessor.ts](../../apps/web/src/lib/server/ai-safety/risk-assessor.ts) | 动作风险评估（输入特征 → 风险结果） | `assessRisk` |
| [ai-safety/auto-approve-policy.ts](../../apps/web/src/lib/server/ai-safety/auto-approve-policy.ts) | AI 自动审批白/黑名单（`AI_NEVER_APPROVABLE_REASONS`：L4/critical/不可逆动作禁止 AI 审批） | `canAutoApprove` |
| [ai-safety/index.ts](../../apps/web/src/lib/server/ai-safety/index.ts) | AI 安全自动审批入口：verdict=auto-approved/escalate，审计 actor 恒为 ai-safety，人类保留 override | `tryAiSafetyAutoApprove` |
| [context-security/daily-leak-scanner.ts](../../apps/web/src/lib/server/context-security/daily-leak-scanner.ts)、[governance-kpi-collector.ts](../../apps/web/src/lib/server/context-security/governance-kpi-collector.ts) | 每日审计漏泄扫描与治理 KPI（MTTR）收集 | `runDailyLeakScan`、`computeGovernanceKpi` |

G 组要点：注入/外泄/机密检测叠加在 LLM 上下文进出两侧；熔断与策略版本管理做全局开关；所有安全事件经 audit-recorder 落审计（溢出缓冲防丢失、连续失败自动跳闸）；boundary + guardrail 在动作执行前把关。ai-safety 模块与 approval.ts 的 `tryAiSafetyAutoApprove` 钩子配合实现低风险过渡性审批的自动放行，但 L4/critical 恒转人工。

## 相关章节

Code Wiki 全库（docs/code-wiki/）：

- [README.md](README.md)
- [00-overview.md](00-overview.md)
- [01-architecture.md](01-architecture.md)
- [02-monorepo.md](02-monorepo.md)
- [03-database.md](03-database.md)
- [04-frontend.md](04-frontend.md)
- [05-api-server.md](05-api-server.md)
- [06-agents-governance.md](06-agents-governance.md)
- [07-chat-search-memory.md](07-chat-search-memory.md)
- [08-connectors-channels.md](08-connectors-channels.md)
- [09-growth-packs-plugins.md](09-growth-packs-plugins.md)
- [10-sidecars.md](10-sidecars.md)
- [11-run-deploy.md](11-run-deploy.md)
