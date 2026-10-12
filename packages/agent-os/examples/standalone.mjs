#!/usr/bin/env node
/**
 * @orrix/agent-os 独立运行最小示例（纯 Node.js，无 Next.js / React）
 *
 * 目的（Phase 5：底座剥离准备）：
 * 1. 证明底座包可脱离 apps/web 独立加载与执行；
 * 2. 证明多入口 `exports` 映射可用（事件契约 / 控制内核 / 行业包 SDK / Edge 执行层）；
 * 3. 作为新行业包在纯 Node 环境接入的回环验证基线。
 *
 * 运行方式（需先构建 dist，见 packages/agent-os/package.json scripts.build）：
 *   node examples/standalone.mjs
 *   # 或：pnpm --filter @orrix/agent-os run example
 *
 * 退出码：全部通过输出 0，任一步骤失败置为非 0。
 */
import { TaskEnvelopeSchema, EventTypeSchema, createTaskEnvelope } from "@orrix/agent-os/event-contracts"
import { checkBudget, emptyBudgetUsage, createPackRuntimeContext } from "@orrix/agent-os/kernel"
import { registerCriticalActionTypes, isCriticalActionTypeRegistered } from "@orrix/agent-os/sdk"
import { createExecutionEvent } from "@orrix/agent-os/adapter"

const failures = []
const ok = (name) => console.log(`  [ok] ${name}`)
const bad = (name, err) => {
  failures.push(name)
  console.error(`  [FAIL] ${name}: ${err?.message ?? err}`)
}

console.log("[1/4] 事件契约（event-contracts）")
try {
  const envelope = createTaskEnvelope({
    workflowRunId: "run-demo-1",
    workspaceId: "ws-demo-1",
    industryId: "demo-industry",
    agentId: "agent-demo",
    actionType: "execute-query",
    input: { query: "https://example.com" },
    automationLevel: "L3",
    riskLevel: "medium",
    target: undefined,
    callbackTarget: "topic://demo",
    policySnapshotVersion: "1.0.0",
  })
  const parsed = TaskEnvelopeSchema.safeParse(envelope)
  if (parsed.success) ok("createTaskEnvelope + TaskEnvelopeSchema 通过（taskId 自动填充）")
  else bad("event-contracts", `TaskEnvelopeSchema 拒绝内容: ${parsed.error.issues?.[0]?.message}`)
  if (EventTypeSchema.safeParse("run.progress").success) ok("EventTypeSchema 识别 run.progress")
  else bad("event-contracts", "EventTypeSchema 漏放行 run.progress")
} catch (e) {
  bad("event-contracts", e)
}

console.log("[2/4] 控制内核（kernel）")
try {
  const budget = checkBudget(
    { dailyTaskQuota: 10, dailyRealLlmCallQuota: 5, connectorCallQuota: 3, llmNodeWhitelist: ["model-inference"] },
    emptyBudgetUsage(),
    "task",
  )
  ok(`checkBudget 判定 reason=${budget.reason} allowed=${budget.allowed}`)
  const ctx = createPackRuntimeContext()
  const disposeFn = ctx.skills.registerExecutor("demo-skill", () => Promise.resolve({ ok: true }))
  if (ctx.skills.listExecutors().includes("demo-skill")) ok("createPackRuntimeContext + skills.registerExecutor 生效")
  else bad("kernel", "registerExecutor 未生效")
  disposeFn()
} catch (e) {
  bad("kernel", e)
}

console.log("[3/4] 行业包 SDK（sdk）")
try {
  registerCriticalActionTypes("demo-pack", ["execute-query", "push-notify"])
  if (isCriticalActionTypeRegistered("execute-query", "demo-pack")) ok("critical action 类型已注册")
  else bad("sdk", "registerCriticalActionTypes 未生效")
} catch (e) {
  bad("sdk", e)
}

console.log("[4/4] Edge 执行层（adapter）")
try {
  const ev = createExecutionEvent({
    taskId: "demo-task-1",
    workflowRunId: "run-demo-1",
    runtimeId: "workflow-runner",
    eventType: "run.progress",
    status: "running",
    payload: { message: "standalone 示例执行进度" },
  })
  if (ev.eventType === "run.progress" && ev.workflowRunId === "run-demo-1") ok("createExecutionEvent 构造 ExecutionEvent")
  else bad("adapter", "createExecutionEvent 返回字段异常")
} catch (e) {
  bad("adapter", e)
}

if (failures.length > 0) {
  console.error(`\nstandalone 示例失败 ${failures.length} 项: ${failures.join(", ")}`)
  process.exit(1)
}
console.log("\nstandalone 示例全部通过：@orrix/agent-os 多入口可独立加载运行。")