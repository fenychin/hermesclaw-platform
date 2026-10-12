/**
 * CodeExecutorConnector — 代码执行器 Connector（M11.2 #4）
 * ========================================================================
 *
 * @fileoverview
 *   独立封装一个最小可用的「代码执行器」Connector，供 Agent / 工作流调用以
 *   运行 Python / Node / Bash 片段（如数据预处理、表达式求值、CI 探针脚本等）。
 *
 *   设计要点（CLAUDE.md §3.2 目录边界 + §2.2 Contract-First）：
 *   - 入参：{ language, code, timeout?, workingDir? }
 *   - 出参：{ stdout, stderr, exitCode, durationMs }
 *   - 实现：使用 child_process.spawnSync（**不**使用 execSync，规避 shell 注入）
 *   - 风险等级：默认 L0（代码执行器是高危，必须 L0 + 审批；详见 M11.2 #4）
 *
 *   ⚠️ TODO(生产化)：当前实现无沙箱隔离。生产环境必须使用 Docker / firecracker /
 *      gVisor 等 OS 级沙箱（参见 §11.7 反模式 7）。本任务范围不含沙箱搭建。
 *
 * @see CodeExecutorInputSchema (packages/event-contracts/src/connector-lease.ts)
 */

import { spawnSync } from "child_process"
import crypto from "crypto"
import type { ConnectorLease, ActionReceipt } from "@orrix/agent-os/event-contracts"
import {
  CodeExecutorInputSchema,
  type CodeExecutorInput,
  ConnectorLeaseSchema,
  ActionReceiptSchema,
} from "@orrix/agent-os/event-contracts"
import { ZodError } from "zod"
// P0-001 修复：补齐四项合规（leaseToken / 预审计 / ActionReceipt / 渠道校验）
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { validateChannelConfig, validateLeaseToken, LeaseTokenValidationError } from "@/lib/server/adapters/openclaw/channel-config"
import { storeReceipt } from "@/lib/server/receipt-store"
import { logger } from "@/lib/logger"
import type { AuditRiskLevel } from "@/types"

/** 单次执行最长时长（默认 30 秒，硬上限）。 */
export const CODE_EXECUTOR_DEFAULT_TIMEOUT_MS = 30_000
/** 硬上限（即使调用方传入更大值，也会被截断）。 */
export const CODE_EXECUTOR_HARD_TIMEOUT_MS = 60_000

/** 代码执行器执行结果。 */
export interface CodeExecutorResult {
  /** 标准输出。 */
  stdout: string
  /** 标准错误。 */
  stderr: string
  /** 进程退出码（被 timeout 杀死的进程为 null）。 */
  exitCode: number | null
  /** 实际执行耗时（毫秒）。 */
  durationMs: number
  /** 解析后的执行语言（用于回执）。 */
  language: CodeExecutorInput["language"]
  /** 进程是否被 timeout 强制终止。 */
  timedOut: boolean
}

/** 语言 → 执行命令映射。 */
const LANGUAGE_CMD: Record<CodeExecutorInput["language"], { cmd: string; args: (code: string) => string[] }> = {
  python: {
    cmd: process.platform === "win32" ? "python" : "python3",
    args: (code) => ["-c", code],
  },
  node: {
    cmd: process.platform === "win32" ? "node.exe" : "node",
    args: (code) => ["-e", code],
  },
  bash: {
    cmd: process.platform === "win32" ? "bash.exe" : "bash",
    args: (code) => ["-c", code],
  },
}

/**
 * 执行代码片段（核心实现）。
 *
 * —— 使用 spawnSync 显式参数数组（不是 shell 字符串），避免 shell 注入。
 * —— 内置超时控制（spawnSync 的 timeout 选项 + 硬上限截断）。
 *
 * @param input 代码执行入参（zod 校验后）
 * @returns 执行结果（stdout/stderr/exitCode/durationMs/timedOut）
 */
export function executeCode(input: CodeExecutorInput): CodeExecutorResult {
  // 1. 入参 zod 校验（防御性二次校验）
  let validated: CodeExecutorInput
  try {
    validated = CodeExecutorInputSchema.parse(input)
  } catch (err) {
    if (err instanceof ZodError) {
      const issue = err.issues?.[0]?.message ?? "input 字段不合法"
      throw new Error(`[code-executor-connector] 入参校验失败：${issue}`)
    }
    throw err
  }

  const { language, code, timeoutMs, workingDir } = validated
  const { cmd, args } = LANGUAGE_CMD[language]
  const effectiveTimeout = Math.min(
    timeoutMs ?? CODE_EXECUTOR_DEFAULT_TIMEOUT_MS,
    CODE_EXECUTOR_HARD_TIMEOUT_MS,
  )

  const start = Date.now()
  let stdout = ""
  let stderr = ""
  let exitCode: number | null = null
  let timedOut = false

  try {
    const result = spawnSync(cmd, args(code), {
      timeout: effectiveTimeout,
      cwd: workingDir,
      encoding: "utf-8",
      maxBuffer: 10 * 1024 * 1024, // 10 MB stdout/stderr 上限
      // windowsHide: true  // Windows 下不显示新窗口（避免弹窗）
    })

    if (result.error) {
      // spawnSync 自身抛错（如 ENOENT — 命令不存在）
      throw result.error
    }

    stdout = result.stdout ?? ""
    stderr = result.stderr ?? ""
    exitCode = result.status

    // spawnSync 在超时后会向子进程发 SIGTERM，exitCode = null 且 signal 非空
    if (result.signal) {
      timedOut = true
      stderr =
        (stderr ? stderr + "\n" : "") +
        `[code-executor-connector] Execution terminated by signal ${result.signal} (timeout=${effectiveTimeout}ms)`
    }
  } catch (err) {
    // ENOENT（命令不存在）或 spawn 失败
    stderr =
      (stderr ? stderr + "\n" : "") +
      `[code-executor-connector] Failed to spawn ${cmd}: ${err instanceof Error ? err.message : String(err)}`
    exitCode = -1
  }

  return {
    stdout,
    stderr,
    exitCode,
    durationMs: Date.now() - start,
    language,
    timedOut,
  }
}

/**
 * CodeExecutorConnector —— 高层封装（含租约校验、预审计、ActionReceipt 回执）。
 *
 * P0-001 修复：参照 http-connector.ts 标杆实现，补齐四项合规：
 *   1. validateLeaseToken（acp-/lease- 前缀触发数据库反向查验 ApprovalCheckpoint）
 *   2. validateChannelConfig（渠道注册校验）
 *   3. createAuditEntry / updateAuditEntry（预执行审计 + 二阶段状态更新）
 *   4. storeReceipt + ActionReceiptSchema.parse（ActionReceipt 持久化 + 强校验）
 *
 * @example
 *   const connector = new CodeExecutorConnector(lease)
 *   const receipt = await connector.run({
 *     category: "code-executor",
 *     connectorId: "code-exec-001",
 *     language: "python",
 *     code: "print('hello')",
 *     timeoutMs: 5000,
 *   }, workflowRunId, idempotencyKey)
 */
export class CodeExecutorConnector {
  constructor(public readonly lease: ConnectorLease) {}

  /**
   * 执行代码片段（含完整治理链路）。
   *
   * —— 默认要求 lease.maxRiskLevel ≥ "high"（L0 + 审批链）。
   * —— 工作目录默认限制为 workingDir || process.cwd()，调用方应自行传入安全目录。
   * —— 返回 ActionReceipt（AGENTS.md §3.4 幂等与回执）。
   *
   * @param input 代码执行入参（zod 校验后）
   * @param workflowRunId 工作流运行 ID（用于审计顶层关联）
   * @param idempotencyKey 幂等键（用于回执去重）
   * @returns ActionReceipt（含 compensationStrategy + version）
   */
  async run(
    input: CodeExecutorInput,
    workflowRunId: string,
    idempotencyKey: string,
  ): Promise<ActionReceipt> {
    // 1. 强契约校验（ConnectorLeaseSchema.parse）
    ConnectorLeaseSchema.parse(this.lease)

    // 1.1 风险等级硬约束：代码执行器必须 L0（高危 + 审批）
    if (!["high", "critical"].includes(this.lease.maxRiskLevel)) {
      throw new Error(
        `[code-executor-connector] 代码执行器是高危操作，要求租约 maxRiskLevel >= "high"。` +
          `当前租约 maxRiskLevel=${this.lease.maxRiskLevel}，请先申请 L0 审批租约。`,
      )
    }

    // 1.2 租约状态校验
    if (this.lease.status !== "active") {
      throw new Error(
        `[code-executor-connector] 租约状态非 active（当前: ${this.lease.status}），无法执行代码`,
      )
    }

    // 1.3 高危租约校验（AGENTS.md §6.6 物理写连接器租约回校验）
    // P0-001 修复：acp-/lease- 前缀触发数据库反向查验 ApprovalCheckpoint
    if (this.lease.leaseId.startsWith('acp-') || this.lease.leaseId.startsWith('lease-')) {
      await validateLeaseToken(this.lease.leaseId, this.lease.workspaceId, {
        workflowRunId,
        traceId: this.lease.traceId ?? undefined,
        actor: this.lease.runtimeId || 'system',
      });
    }

    // 1.4 渠道注册校验（确保 channelId 有活跃的 ConnectorLease）
    const isChannelRegistered = await validateChannelConfig(this.lease.connectorId, this.lease.workspaceId);
    if (!isChannelRegistered) {
      throw new LeaseTokenValidationError(
        `[code-executor-connector] Channel ${this.lease.connectorId} has no active ConnectorLease. Register it via POST /api/openclaw/channels first.`
      );
    }

    // 2. 预执行审计（AGENTS.md §3.5 连接器预执行审计约定）
    const actor = await actorFromSession()
    const auditRiskLevel: AuditRiskLevel =
      this.lease.maxRiskLevel === "critical" ? "high" : (this.lease.maxRiskLevel as AuditRiskLevel)

    const connectorAudit = await createAuditEntry({
      actor,
      action: "connector.execute",
      targetType: "connector",
      targetId: this.lease.connectorId,
      detail: `CodeExecutor executing ${input.language} code (connectorId=${input.connectorId})`,
      riskLevel: auditRiskLevel,
      workspaceId: this.lease.workspaceId,
      workflowRunId,
      traceId: this.lease.traceId ?? undefined,
      contextSnapshot: {
        language: input.language,
        connectorId: input.connectorId,
        idempotencyKey,
      },
    })

    // 3. 执行代码
    let outcome: "success" | "failure" = "success"
    let errorCode: string | undefined
    let result: CodeExecutorResult

    try {
      result = executeCode(input)
      if (result.exitCode !== 0) {
        outcome = "failure"
        errorCode = `CODE_EXIT_${result.exitCode}`
      }
    } catch (err) {
      outcome = "failure"
      errorCode = "CODE_EXEC_ERROR"
      result = {
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        exitCode: -1,
        durationMs: 0,
        language: input.language,
        timedOut: false,
      }
    }

    // 4. 更新预执行审计状态（AGENTS.md §3.5 两阶段审计）
    await updateAuditEntry({
      auditId: connectorAudit.auditId,
      status: outcome === "success" ? "success" : "failed",
      detail: outcome === "success"
        ? `CodeExecutor ${input.language} execution completed (exitCode=${result.exitCode}, durationMs=${result.durationMs})`
        : `CodeExecutor ${input.language} execution failed: ${errorCode} (exitCode=${result.exitCode})`,
    })

    // 5. 组装 ActionReceipt（AGENTS.md §3.4 幂等与补偿）
    const receipt: ActionReceipt = {
      receiptId: `rcpt-${crypto.randomUUID()}`,
      taskId: this.lease.taskId,
      workflowRunId,
      connectorId: this.lease.connectorId,
      idempotencyKey,
      outcome,
      executedAt: new Date().toISOString(),
      response: {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        language: result.language,
        timedOut: result.timedOut,
      },
      errorCode,
      compensationStrategy:
        "Code execution is inherently non-reversible. Compensation: verify output integrity and " +
        "manually undo any side effects (file writes, network calls) from the executed code. " +
        `Original idempotencyKey=${idempotencyKey} for traceability.`,
      version: "1.0.0",
    }

    // 5.5 存入数据库（P0 四层日志链贯通；traceId 透传）
    try {
      await storeReceipt({
        receiptId: receipt.receiptId,
        taskId: receipt.taskId,
        workflowRunId: receipt.workflowRunId,
        connectorId: receipt.connectorId,
        idempotencyKey: receipt.idempotencyKey,
        outcome: receipt.outcome,
        executedAt: receipt.executedAt,
        response: receipt.response,
        errorCode: receipt.errorCode,
        compensationStrategy: receipt.compensationStrategy,
        version: receipt.version,
        workspaceId: this.lease.workspaceId,
        traceId: this.lease.traceId ?? undefined,
      })
    } catch (storeErr) {
      logger.error("[code-executor-connector] ActionReceipt 存库失败", { error: storeErr instanceof Error ? storeErr.message : String(storeErr) })
    }

    // 6. 强校验 ActionReceipt 并返回
    return ActionReceiptSchema.parse(receipt)
  }
}