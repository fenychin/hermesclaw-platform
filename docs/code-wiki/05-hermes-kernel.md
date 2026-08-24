# 05 - Hermes 控制内核

Hermes 控制内核是纯逻辑库，拥有意图、规划、记忆、策略、评估和处理程序调度。它与框架无关：内部没有 Next.js、Prisma、LLM SDK。所有副作用均通过 `*Deps` 接口注入。

来源：[packages/agent-os/src/kernel](../../packages/agent-os/src/kernel/)。

> 归档说明：该包已并入 @orrix/agent-os 伞包（Phase 5），现为内核子模块。

## 公共地面

入口文件：[packages/agent-os/src/kernel/index.ts](../../packages/agent-os/src/kernel/index.ts)（内核子模块，@orrix/agent-os/kernel）。

出口分组如下：

```
- Types               KernelIntent, WorkflowPlan, MemoryScope
- Orchestration       createTaskEnvelope, orchestrate, parseIntent
- Memory              memoryRead, memoryWrite, createMemory, updateMemory, deleteMemory,
                      searchMemory, recordAccess, shouldVersion
- Policy              checkPolicy, checkPolicySync, enforceBoundary, enforceAutomationGate
- Budget              checkBudget, emptyBudgetUsage, BudgetPolicy, BudgetUsageSnapshot
- Handlers (12)       chat, task, browser, dashboard, brain, harness, report, workflow,
                      workspace, agent, connector, orchestrator
- Search              createSearchIntentRouter, createSearchPolicy, resolveFailureAction,
                      createSearchWorkflowPlanner, buildSearchTaskEnvelope, social mapper
- Budget tooling      createResearchBudget, createBudgetFromIntent, resolveBudgetTier,
                      BudgetTracker
- Lifecycle           canTransition, computeCanaryMetrics, shouldPromoteCanary,
                      DEFAULT_CANARY_THRESHOLDS
- Research workflow   startResearchWorkflow (8-node + 1 rewrite + L3/L4 approval)
```

`DEFAULT_CANARY_THRESHOLDS` 是Canary（灰度）阈值的唯一来源（AGENTS §3.5 v3.28）。应用程序必须导入它；永远不要在本地重新声明。

## 子区域

###编排/

- `parseIntent(IntentParseInput, IntentParseResult)`：对自然语言任务进行分类并提取实体。
- `orchestrate(KernelIntent)`：获取意图并返回 `WorkflowPlan`（DAG 计划）。
- `createTaskEnvelope(WorkflowPlan)`：将计划包装到 `TaskEnvelope` 中，为 OpenClaw 做好准备。

###记忆/

根据 AGENTS 第 4.1 条，这是 Hermes 拥有的治理对象之一。

- `memoryRead(MemoryReadInput)` 和 `memoryWrite(...)`。
- `createMemory(CreateMemoryInput)` / `updateMemory(UpdateMemoryInput)` / `deleteMemory(...)`。
- `searchMemory(SearchMemoryOpts)` - 矢量+关键字搜索。
- `recordAccess(RecordAccessInput)` - 记录再培训的访问权限。
- `shouldVersion(MemoryEntry, ExistingEntry?)` - 决定是否在更新时升级版本。

###政策/

L1-L4 矩阵。来源：[packages/agent-os/src/kernel/policy/index.ts](../../packages/agent-os/src/kernel/policy/index.ts)。

```ts
type Verdict = "allowed" | "confirm" | "approval" | "blocked";

const MATRIX: Record<RiskLevel, Record<AutomationLevel, Verdict>> = {
  low:      { L1: "allowed",  L2: "allowed",  L3: "allowed",  L4: "confirm" },
  medium:   { L1: "allowed",  L2: "confirm",  L3: "approval", L4: "blocked" },
  high:     { L1: "confirm",  L2: "approval", L3: "blocked",  L4: "blocked" },
  critical: { L1: "approval", L2: "blocked",  L3: "blocked",  L4: "blocked" },
};
```

- `checkPolicy(PolicyCheckInput, PolicyCheckDeps)` 返回 `{ allowed, requiresApproval, level, reason }`。
- `checkPolicySync(...)` 是非 DB 变体。
- `enforceBoundary(EnforceBoundaryParams)` 强制执行Workspace/角色约束。
- `enforceAutomationGate(EnforceAutomationGateParams)` 是Connector/审批管道使用的严格 L3/L4 门。

### 预算/

第一阶段 P0 预算助手。提供 `BudgetPolicy`、`BudgetUsageSnapshot`、`BudgetDecision`、`BudgetDegradedReason`、`checkBudget()`、`emptyBudgetUsage()`。

### 安全带/

住在 `packages/agent-os/src/kernel/harness/`。通过 `../handlers/harness-handler` 重新导出评估编排。

值得注意的文件：`lifecycle.ts`（Canary（灰度）/升级/回滚阈值），以及间接导入的子模块。

### 处理程序/

[packages/agent-os/src/kernel/handlers](../../packages/agent-os/src/kernel/handlers/) 下有 12 个处理程序：|处理程序 |公开函数|使用网站 |
|---------|------------------|----------|
|聊天处理程序.ts | `executeChatStream`、`ChatHandlerError`、`createSseResponse` | `/api/chat` |
|任务处理程序.ts | `handleQuickTask`、`TaskHandlerError` |快速任务路线|
|浏览器处理程序.ts | `browserNavigate`、`browserScreenshot`、`browserExtractText`、`browserClick`、`browserInputText`、`browserListInputs`、`browserListClickables` | `/api/browser/*`（Hermes 端预检）|
|仪表板处理程序.ts | `getDashboardStats`、`getDashboardOverview` |仪表板路线|
|大脑处理程序.ts | `getBrainStats`、`getBrainOverview` |大脑路线|
|Harness处理程序.ts | `getHarnessStatus`、`listHarnessProposals`、`getHarnessProposal`、`approveHarnessProposal`、`rejectHarnessProposal`、`rollbackHarnessProposal`、`runHarnessEvaluation`、`getEvolutionLog`、`generateHarnessProposals`、 `promoteCanaryToActive`、`startCanary`、`activateProposal`、`writeProposalsFromEvaluation` | `/api/harness/*` |
|报告处理程序.ts | `generateReport` |报告路线 |
|工作流处理程序.ts | `listWorkflows`、`getWorkflow`、`listWorkflowRuns`、`getWorkflowRun`、`cancelWorkflowRun` |工作流路线 |
|Workspace处理程序.ts | `listWorkspaceMembers`、`getWorkspaceSettings`、`updateWorkspaceSettings` |设置路线 |
|Agent处理程序.ts | `listAgents`、`getAgent`、`createAgent`、`updateAgent`、`executeAgent` |Agent路线 |
|Connector处理程序.ts | `listConnectors`、`getConnector`、`createConnector`、`updateConnector`、`authorizeConnector` |Connector路线|
| Orchestrator-handler.ts | `createOrchestratorEnvelope`、`dispatchOrchestration` |编排路线|

每个处理程序都是纯粹的（没有数据库/没有 SDK 导入）。 `apps/web` 中的消费路径注入了 `*Deps` 的实际实现（通常是 Prisma + AuditLog + LLM 提供程序）。

### 搜索/

搜索子系统。最相关的出口：

- `createSearchIntentRouter(SearchIntentRouterDeps)`：将搜索查询分类为 `SearchIntentType`（例如实体搜索、新闻、深度研究）。
- `createSearchPolicy(SearchPolicyDeps)`：根据预算+风险生产`SearchPolicyResult`。
- `resolveFailureAction(...)`：路由失败。
- `createSearchWorkflowPlanner(...)`：生成 `PlannedWorkflow` + `PlannedExecutionStep[]`。
- `buildSearchTaskEnvelope(...)`：将计划打包到 OpenClaw 的 `TaskEnvelope` 中。
- `createSocialIntentMapper(...)`：将社交媒体搜索意图（LinkedIn / Twitter 等）映射到功能。

### 处理程序/聊天处理程序详细信息

42KB 的纯逻辑实现：

1. 机密警卫指令（强制前缀；参见文件顶部）。
2. 通过具有 `EmergencyCircuitBreaker` 故障关闭门控的 `deps.consumeCapsule` 进行 ContextCapsule 消耗。
3.通过`loadGovernance(deps, ...)`注入治理条款。
4.通过`loadIndustryPrompt(industryId)`进行行业提示注入。
5.通过`SseEnqueue`进行流式传输。
6. 通过 `deps.recordLlmUsage` 跟踪代币使用情况。
7. 通过 `deps.createTrace` 推理痕迹铸造。

### 处理程序/浏览器处理程序详细信息

包装 Playwright 操作，以便Agent可以导航、屏幕截图、提取文本、单击、输入文本、列出输入、列出可点击项。所有输入都经过 `BrowserHandlerDeps`，结果对象携带Workspace/跟踪 ID。

### 处理程序/Harness处理程序详细信息

来源：[packages/agent-os/src/kernel/handlers/harness-handler.ts](../../packages/agent-os/src/kernel/handlers/harness-handler.ts)。- `runHarnessEvaluation(EvalInput, deps)` 聚合信号并返回 `EvaluationResult[]`。
- `writeProposalsFromEvaluation(WriteProposalsParams)` 坚持建议。
- `approveHarnessProposal(HarnessApproveInput)` 决定公开提案；如果 `riskLevel >= high`，则立即获取 HarnessSnapshot 并启动 Canary。
- `promoteCanaryToActive(...)` / `rollbackHarnessProposal(...)` 完成Canary（灰度）生命周期。
- `getEvolutionLog(...)` 返回 EvolutionLog 条目。

## 边界规则（内核）

- 不得在包根目录导入 React / Next.js / Prisma / Anthropic SDK。
- 不得导入 `@orrix/agent-os/adapter`（使用共享事件合约类型）。
- 每个公共函数都采用 `*Deps` 接口 - 包内没有全局单例。
- 每个错误类型都会为调用者导出。

来源：[packages/agent-os/src/kernel/index.ts](../../packages/agent-os/src/kernel/index.ts)顶部的文件级注释。

## 构建和测试

```bash
# build
pnpm --filter @orrix/agent-os/kernel build

# run unit tests
pnpm test:kernel
```

构建使用 `tsup` （参见 [tsup.config.ts](../../packages/agent-os/tsup.config.ts)）；输出转到 `dist/`，并在 [package.json](../../packages/agent-os/package.json) 中声明子路径导出。