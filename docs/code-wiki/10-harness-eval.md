# 10 - Harness评估引擎

治理是一个观察自身行为、决定其是否健康并在不健康时提出治理变革的系统。该文件描述了循环的评估部分。

源码入口：

packages/agent-os/src/kernel/src/harness/（生命周期阈值，评估核心）。
packages/agent-os/src/kernel/src/handlers/harness-handler.ts（公共接口）。
apps/web/src/lib/server/harness-eval.ts（服务器绑定）。
apps/web/src/lib/server/harness/orchestrator.ts（评估协调器）。
apps/web/src/lib/server/harness/metrics.ts（指标计算）。
apps/web/src/lib/server/harness/eval-window.ts（滚动窗口）。
apps/web/src/lib/server/harness/report-builder.ts（md 报告）。

> 归档说明：本文档的源码/import 引用符合 @orrix/agent-os 伞包新架构——`packages/hermes-kernel/` 已并入 `packages/agent-os/src/kernel/`，import 说明符 `@hermesclaw/hermes-kernel` → `@orrix/agent-os/kernel`。

## 输入（AGENTS §5.3 节）

评估引擎从这些数据源读取：

1. WorkflowRun / WorkflowNodeRun / StepRun（使用 StepRun.capabilityId 进行精确的技能计数）。
2. AgentLog / AuditLog（保留用于可追溯性；不是技能精确计数的来源）。
3.Connector 成功率。
4. 人为纠正事件。
5. 记忆未命中事件。
6. 知识差距记录。
7.行业 KPI漂移。
8. Canary（灰度）/回滚结果。

## 信号和严重性

每个输入都被包装到一个评估信号中。发动机按严重程度分类：

1. 低：信息性。
2. 中：警告。
3. 高：需要建议。
4.关键：必须回滚。

## 输出（AGENTS §5.4 节）

提案分为以下类型：

1.工作流模板更改（分割/并行/超时/重试）。
2.Skill Binding变更（首选技能组合）。
3.MemoryPolicy改变（持久化/压缩）。
4. ConnectorPolicy 更改（不是高风险允许列表）。
5. EvalRuleSet改变（触发/窗口/警报策略）。

每个提案都包含在 HarnessProposal 中，其中包括严重性、问题陈述、证据、提议的更改、受影响的Agent、回滚计划。

## 回退模式 (v3.12)

当 LLM 路径不可用（网络、缺少 API 密钥、超时）时，提案引擎将运行硬编码的 FALLBACK_RULE_ENGINE。它写入 `proposal.generation.fallback` 审计条目并将建议限制为 L2 最大值（绝不是 L3/L4）。

## 阈值

所有阈值均源自 `@orrix/agent-os/kernel` 的 `DEFAULT_CANARY_THRESHOLDS` 对象。应用程序代码不得对它们进行硬编码。请参阅 [12-approval-canary-rollback.md](./12-approval-canary-rollback.md)。

## 计划任务

`apps/web/src/app/api/cron/canary-eval/route.ts` 每 5 分钟调用一次引擎。 `apps/web/src/app/api/cron/evaluation/route.ts` 运行更广泛的评估周期。

## 决策流程

1. 从源构建 EvalInput。
2. 通过 `computeMetrics` (harness/metrics.ts) 计算指标。
3. 运行评估核心 (harness-handler.ts)。
4. 对于每个EvaluationResult，通过report-builder.ts生成EvaluationReport。
5. 调用`writeProposalsFromEvaluation` 保留提案。
6. 审计：
   a. `proposal.create`（自动）。
   b. `proposal.generation.fallback`（降级路径）。

## 读取输出

每个报告 JSON 包含：

1. 总分0-100。
2. 维度：Connector成功率、工作流完成率、人工校正率、记忆命中率、kpiDriftIndex。
3. 异常：EvalAnomaly 列表（维度、消息、严重性）。
4.proposalEligible：bool。
5.reportId和reportMd。