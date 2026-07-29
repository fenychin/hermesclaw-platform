/**
 * Phase 2 ID 一致性 I1-I7 修复回归测试
 *
 * 测试策略：源码契约测试（source code contract test）
 * - Phase 2 修复点都是内联字符串模板（如 `task-${crypto.randomUUID()}`），
 *   未提取为独立函数，无法通过 import + 调用来验证。
 * - 用 fs.readFileSync 读取源文件 + 正则匹配，验证关键代码行包含正确的 ID 前缀。
 * - 能有效防止回归：如果有人把前缀改回旧值（如 `chat-` / `st-` / `search-`），测试立即失败。
 *
 * 覆盖修复点：
 *   I1: execute-search-task.ts traceId 顶层字段 + persistReceipts/persistEvidence 传入 envelopeTraceId
 *   I2: chat-search-bridge.ts + dispatch-core.ts taskId 前缀统一 `task-`
 *   I3: chat/route.ts taskId 前缀 `chat-` → `task-`
 *   I4: research-orchestrator.ts searchTaskId 前缀 `st-` → `task-search-`
 *   I6: agent-wizard-service.ts callbackTarget 保守修复（注释说明已知 gap）
 *   I7: chat/route.ts workflowRunId 前缀 `chat-wf-` → `wf-run-`
 *
 * 注意：这是静态源码扫描，不验证运行时行为。运行时行为由集成测试覆盖。
 */
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const ROOT = resolve(__dirname, "../../../..")

function readSrc(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf-8")
}

describe("Phase 2 — ID 前缀统一契约 I2/I3/I4/I7", () => {
  describe("I2: chat-search-bridge.ts ID 前缀", () => {
    const src = readSrc("src/lib/server/search/chat-search-bridge.ts")

    it("taskId 必须使用 `task-` 前缀（原 `search-` 已废弃）", () => {
      // 匹配 `task-${crypto.randomUUID()}` 但不匹配 `task-search-`（那是 research-orchestrator 的）
      expect(src).toMatch(/const taskId = `task-\$\{crypto\.randomUUID\(\)\}`/)
      // 确保旧的 search- 前缀已移除
      expect(src).not.toMatch(/const taskId = `search-\$\{crypto\.randomUUID\(\)\}`/)
    })

    it("workflowRunId 必须使用 `wf-run-` 前缀", () => {
      expect(src).toMatch(/const workflowRunId = inputRunId \?\? `wf-run-\$\{crypto\.randomUUID\(\)\}`/)
    })

    it("traceId 必须使用 `trace-` 前缀", () => {
      expect(src).toMatch(/const traceId = `trace-\$\{crypto\.randomUUID\(\)\}`/)
    })
  })

  describe("I2: dispatch-core.ts taskId 前缀", () => {
    const src = readSrc("src/app/api/search/_lib/dispatch-core.ts")

    it("taskId 必须使用 `task-` 前缀（原 `search-` 已废弃）", () => {
      expect(src).toMatch(/const taskId = `task-\$\{crypto\.randomUUID\(\)\}`/)
      expect(src).not.toMatch(/const taskId = `search-\$\{crypto\.randomUUID\(\)\}`/)
    })
  })

  describe("I3/I7: chat ID 前缀（P2-1 后位于 chat-route-service.ts）", () => {
    // P2-1 修复：业务逻辑从 route.ts 下沉到 chat-route-service.ts
    const src = readSrc("src/lib/server/chat/chat-route-service.ts")

    it("resolvedTaskId 必须使用 `task-` 前缀（原 `chat-` 已废弃）", () => {
      expect(src).toMatch(/const resolvedTaskId = p\.taskId \|\| `task-\$\{randomUUID\(\)\}`/)
      // 确保旧的 chat- 前缀已移除
      expect(src).not.toMatch(/const resolvedTaskId = p\.taskId \|\| `chat-\$\{randomUUID\(\)\}`/)
    })

    it("resolvedWorkflowRunId 必须使用 `wf-run-` 前缀（原 `chat-wf-` 已废弃）", () => {
      expect(src).toMatch(/const resolvedWorkflowRunId = p\.workflowRunId \|\| `wf-run-\$\{randomUUID\(\)\}`/)
      expect(src).not.toMatch(/const resolvedWorkflowRunId = p\.workflowRunId \|\| `chat-wf-\$\{randomUUID\(\)\}`/)
    })

    it("traceId 必须使用 `trace-` 前缀", () => {
      // UX-7.4 后 traceId 在 createTrace 中优先用前端传入的 p.traceId，否则生成 `trace-${randomUUID()}`，
      // 再读取为 const traceId = reasoningTrace.traceId
      expect(src).toMatch(/traceId:\s*p\.traceId\s*\|\|\s*`trace-\$\{randomUUID\(\)\}`/)
    })
  })

  describe("I4: research-orchestrator.ts searchTaskId 前缀", () => {
    const src = readSrc("src/lib/server/workflow/research-orchestrator.ts")

    it("searchTaskId 必须使用 `task-search-` 前缀（原 `st-` 已废弃）", () => {
      expect(src).toMatch(/const searchTaskId = `task-search-\$\{crypto\.randomUUID\(\)\}`/)
      // 确保旧的 st- 前缀已移除
      expect(src).not.toMatch(/const searchTaskId = `st-\$\{crypto\.randomUUID\(\)\}`/)
    })
  })
})

describe("Phase 2 — I1 traceId 链路完整性（execute-search-task.ts）", () => {
  const src = readSrc("src/lib/server/search/execute-search-task.ts")

  it("emitEvent 调用必须携带 traceId（放入 payload 内，因 schema 顶层无 traceId 字段）", () => {
    // I1 修复保守策略：traceId 放入 payload（ExecutionEventSchema 顶层无 traceId 字段）
    // 验证 payload.traceId = envelope.traceId 赋值存在
    expect(src).toMatch(/payload\.traceId = envelope\.traceId/)
  })

  it("AuditLog 写入必须把 traceId 作为顶层字段（不再只在 contextSnapshot 内）", () => {
    // writeAuditLog 调用必须包含顶层 traceId
    expect(src).toMatch(/void writeAuditLog\(\{[\s\S]*?traceId,[\s\S]*?contextSnapshot:/)
  })

  it("AuditLog 失败时必须用 logger.error 记录（禁止 .catch(() => {}) 静默吞错）", () => {
    // 验证 writeAuditLog 后的 .catch 块调用 logger.error
    expect(src).toMatch(/writeAuditLog\(\{[\s\S]*?\}\)\.catch\(\(auditErr\) => \{[\s\S]*?logger\.error/)
  })

  it("persistReceipts 函数签名必须包含 envelopeTraceId 参数", () => {
    // 函数签名跨多行且含注释，正则需允许任意空白与注释内容
    expect(src).toMatch(/async function persistReceipts\([\s\S]*?envelopeTraceId\?: string,\s*\): Promise<void>/)
  })

  it("persistEvidence 函数签名必须包含 envelopeTraceId 参数", () => {
    expect(src).toMatch(/async function persistEvidence\([\s\S]*?envelopeTraceId\?: string,\s*\): Promise<void>/)
  })

  it("persistReceipts 调用必须传入 envelope.traceId", () => {
    expect(src).toMatch(/await persistReceipts\(taskId, workspaceId, result\.receipts, envelope\.traceId\)/)
  })

  it("persistEvidence 调用必须传入 envelope.traceId", () => {
    expect(src).toMatch(/await persistEvidence\(taskId, workspaceId, result\.evidencePack, envelope\.traceId\)/)
  })

  it("persistReceipts 内不再从 DB select traceId（改用 envelopeTraceId）", () => {
    // 找到 persistReceipts 函数体，验证 select 不含 traceId
    const funcMatch = src.match(/async function persistReceipts\([\s\S]*?\n\}/)
    expect(funcMatch).toBeTruthy()
    const funcBody = funcMatch![0]
    // select 语句不应包含 traceId
    expect(funcBody).toMatch(/select: \{[^}]*\}/)
    // 验证 select 内容不含 traceId（用负向断言）
    const selectMatch = funcBody.match(/select: \{([^}]*)\}/)
    expect(selectMatch).toBeTruthy()
    expect(selectMatch![1]).not.toContain("traceId:")
  })

  it("persistEvidence 内不再从 DB select traceId（改用 envelopeTraceId）", () => {
    const funcMatch = src.match(/async function persistEvidence\([\s\S]*?\n\}/)
    expect(funcMatch).toBeTruthy()
    const funcBody = funcMatch![0]
    const selectMatch = funcBody.match(/select: \{([^}]*)\}/)
    expect(selectMatch).toBeTruthy()
    expect(selectMatch![1]).not.toContain("traceId:")
  })
})

describe("Phase 2 — I6 agent-wizard-service.ts callbackTarget 保守修复", () => {
  const src = readSrc("src/lib/server/agent-wizard-service.ts")

  it("callbackTarget 必须保留原值（指向规划中的 callback 路由）", () => {
    expect(src).toMatch(/callbackTarget: "\/api\/agents\/wizard-create\/callback"/)
  })

  it("callbackTarget 必须有注释说明已知 gap（保守修复标记）", () => {
    // B20 修复后 callbackTarget 指向的路由已实际建立（原 I6 保守修复已被 B20 覆盖）
    expect(src).toMatch(/B20 修复[\s\S]*?callbackTarget/)
    expect(src).toMatch(/路由已建立/)
  })
})
