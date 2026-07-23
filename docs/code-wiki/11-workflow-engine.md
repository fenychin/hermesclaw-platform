# 11 - 工作流运行时引擎和协调器

HermesClaw 并排运行两个引擎：新的基于 DAG 的 runtime-engine.ts 和多Agent Orchestrator.ts。旧版 dag-engine.ts 和 dag-runner.ts 保留用于向后兼容，但新代码必须使用新引擎。

资料来源：

apps/web/src/lib/server/workflow/runtime-engine.ts（50KB，主要）。
apps/web/src/lib/server/workflow/dag-engine.ts（旧版）。
apps/web/src/lib/server/workflow/dag-runner.ts（旧版）。
apps/web/src/lib/server/workflow/skill-executor.ts。
apps/web/src/lib/server/workflow/data-write-executor.ts。
apps/web/src/lib/server/workflow/subworkflow-executor.ts。
apps/web/src/lib/server/workflow/utils/topo-sort.ts。
apps/web/src/lib/server/orchestrator.ts (40KB)。

## 运行时引擎

入口文件：runtime-engine.ts。

顶层常量：

DEFAULT_STEP_TIMEOUT_MS = 60 * 1000（每步）。
最大并行步数 = 10。
MAX_WORKFLOW_RUN_DURATION_MS = 30 * 60 * 1000（每次运行）。
STEP_RETRY_DELAY_MS = 3000。
最大步数重试 = 3。
工作流_心跳_间隔_MS = 10 * 1000。

SUPPORTED_NODE_TYPES 列出了引擎支持的所有节点类型：

Agent呼叫、技能呼叫、Connector呼叫、条件、人工审批、合并、分支、延迟、noop、Agent、技能、Connector。

mapNodeType(rawType) 规范了旧的短名称（技能到技能调用、Agent到Agent调用、Connector到Connector调用）。

错误类型：

WorkflowRunNotFoundError、StepRunNotFoundError、WorkflowRunTimeoutError、WorkflowNodeNotSupportedError、ParallelLimitExceededError、WorkflowRunAlreadyCompletedError。

### 依赖关系接口 (DI)

```ts
interface RuntimeEngineDeps {
  writeAuditLog(input): Promise<void>;
  callAgent(agentId, input, opts?): Promise<...>;
  callCapability(capabilityId, input, opts?): Promise<...>;
  evaluateCondition(condition, context): boolean;
  requestHumanApproval(stepId, context): Promise<boolean>;
}
```

默认 `callAgent` 强制执行：

1. agentId 必须存在（无自我修复）。
2. Agent必须存在于 Prisma 中。
3. Workspace所有权必须与 opts.workspaceId 匹配（无跨Workspace调用）。
4. Agent 状态不得回滚或处于非`active` 状态。

### 步骤执行

每一步记录：

StepRun{ id、workflowRunId、agentId、capabilityId、status、startAt、completedAt、retryCount、errorMessage }。

拓扑顺序来自 `topoSortFlat` (utils/topo-sort.ts)。对于旧版 dag-engine，请使用 `topoSortLayers`。

### 超时策略

Serverless 函数无法保证响应后进程内 setTimeout。根据 AGENTS §3.5 v3.11，超时强制执行委托给 /api/cron/workflow-timeout（5 分钟节奏）。 MAX_WORKFLOW_RUN_DURATION_MS 和 DEFAULT_STEP_TIMEOUT_MS 由 cron 作业读取。

### 快速失败（AGENTS §3.5 v3.11）

当执行错误类别是以下之一时：

1. 权限拒绝（例如GrantMissing）。
2. 拒绝审批。

引擎必须跳过重试/退避并立即抛出。

### 技能执行者

来源：skill-executor.ts。封装 LLM 调用：

1.解决技能+技能版本。
2. 通过 selectModel() 和Workspace + IndustryId 选择模型。
3. 对于 L3/L4 技能，需要预先获得人工审批。
4. 使用ctx.industryId避免N+1。

### 数据写入执行器

来源：data-write-executor.ts。将上游节点的输出保留到目标 Prisma 模型中。

### 子工作流执行器

来源：subworkflow-executor.ts。最大嵌套深度由 maxDepth 控制（默认 5）。通过 createSubworkflowHandler(runWorkflow) 依赖注入，避免循环导入。

## 多Agent协调器

来源：orchestrator.ts。

顶层常量：

DEFAULT_SESSION_TIMEOUT_MS = 15 * 60 * 1000。
最大Sub-Agent数 = 8。
SUB_AGENT_TASK_TIMEOUT_MS = 5 * 60 * 1000。
RESULT_MERGE_STRATEGY_DEFAULT = 联合。
最大任务重试次数 = 2。
任务重试延迟时间 = 2000。

执行模式：顺序、并行、条件、人机循环。

结果合并策略：并集、追加、先胜、多数。

错误类型：OrchestrationSessionNotFoundError、OrchestrationSessionAlreadyActiveError、SubAgentNotAvailableError、SubAgentLimitExceededError、SessionTimeoutError、TaskDispatchError。

### 权限门

Orchestrator Agent必须具有自动化级别 >= L3，否则会话创建将被拒绝。在 Orchestrator.ts 内部强制执行。

### 模型

OrchestrationSession{ id、parentAgentId、模式、状态、mergeStrategy、结果、startAt、completedAt }。
SubAgentTask{ id、sessionId、agentId、inputData、状态、输出、重试}。
AgentMessage{ id、sessionId、fromAgentId、toAgentId、角色、内容、负载、createdAt }。

### 审计

根据 AGENTS §3.5 v3.28，每个审计发出都包含顶层的workspaceId 和workflowRunId。

## API 路由

POST /api/workflow-runs - 开始运行。
POST /api/workflow-runs/[id]/execute - 步骤执行。
POST /api/workflow-runs/[id]/cancel - 取消。
GET /api/workflow-runs/[id]/status - 状态。
POST /api/orchestration - 创建编排会话。
POST /api/orchestration/[id]/dispatch - 调度Sub-Agent。

## 旧版（已`deprecated`）

dag-engine.ts 和 dag-runner.ts 仍操作 WorkflowNodeRun，仅用于兼容历史流程。禁止继续接入新功能，源码顶部已标记 `@deprecated`。
