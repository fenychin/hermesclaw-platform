/**
 * OpenClaw 审批门禁 —— M7 阶段
 *
 * 三域归属：OpenClaw Execution Runtime（治理联动层）
 *
 * 将 OpenClaw Gateway 的高风险 CLI 操作接入 HermesClaw 审批机制。
 * 与 Hermes 侧不同，OpenClaw 侧的所有操作都是通过 CLI 子进程完成的，
 * 因此审批通过后的执行确认需要额外的"事后确认"步骤。
 *
 * ## 与 Hermes 侧审批的差异
 *
 * | 维度 | Hermes 侧 | OpenClaw 侧 |
 * |------|-----------|-------------|
 * | 执行方式 | 进程内方法调用 | CLI 子进程 (spawnSync) |
 * | 阻塞形式 | 审批通过前不调用方法 | 审批通过前不执行 CLI |
 * | 确认机制 | 方法返回值即可确认 | CLI 返回码 ≠ 操作成功，需读取 status/配置文件 |
 * | 回滚方式 | 撤销进程内状态 | 恢复配置文件快照 |
 * | 故障模式 | 进程内异常捕获 | CLI 超时 / 配置文件写入失败 / Gateway 重启丢失 |
 *
 * ## CLI 操作的"事后确认"机制
 *
 * CLI 命令（spawnSync）执行完毕、返回码为 0，不代表操作真正生效。
 * 例如 `openclaw channels add --channel telegram` 可能成功写入了配置，
 * 但 Gateway 尚未重新加载配置，Channel 尚未真正激活。
 *
 * 因此，审批通过后执行 CLI 操作需要两步确认：
 * 1. **主要确认**：CLI 命令返回码为 0（spawnSync status === 0）
 * 2. **验证确认**：调用对应的查询 CLI（如 channels list / status）确认
 *    变更已反映在 Gateway 状态中
 *
 * 只有两步都通过，才视为操作成功。任一步失败都触发补偿（配置文件快照回退）。
 *
 * ## 配置文件快照回退
 *
 * 对于可能修改 .openclaw.json 配置文件的 CLI 操作（addChannel / removeChannel /
 * addMCPServer / removeMCPServer），在执行前需要保存配置文件快照，
 * 执行失败后通过快照恢复。Device 撤销操作不涉及配置文件修改（仅 Gateway
 * 内部状态变更），因此回退方式不同——通过重新审批设备配对请求来恢复。
 *
 * @module apps/web
 */

import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import crypto from "crypto"
import type { GatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  RuntimeRiskyOperation,
  requestRuntimeApproval,
  resolveRuntimeApproval,
  executeApprovedRuntimeAction,
  getExecutionDomain,
} from "@/lib/server/runtime-approval-binding"
import type {
  RuntimeApprovalRequest,
  RuntimeApprovalExecutor,
  RuntimeApprovalCompensator,
} from "@/lib/server/runtime-approval-binding"

// ============================================================
// 类型定义
// ============================================================

/** CLI 操作输入。 */
export interface OpenClawCLIOperation {
  /** 操作类型。 */
  operationType: typeof RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL | typeof RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE | typeof RuntimeRiskyOperation.MODIFY_TRUSTED_MCP_TOOLS
  /** CLI 命令参数（spawnSync args，不含 "openclaw" 前缀）。 */
  cliArgs: string[]
  /** 环境变量注入（凭据等）。 */
  env?: Record<string, string>
  /** 确认步骤的 CLI 命令参数（验证变更已生效）。 */
  verifyArgs?: string[]
  /** 确认判断函数：stdout → boolean。 */
  verifyFn?: (stdout: string) => boolean
  /** 超时（毫秒）。 */
  timeoutMs?: number
}

/** CLI 操作结果。 */
export interface OpenClawCLIOperationResult {
  success: boolean
  stdout?: string
  stderr?: string
  exitCode?: number
  verified: boolean
  error?: string
}

// ============================================================
// 配置文件快照管理
// ============================================================

/**
 * 保存 OpenClaw 配置文件的快照（用于回退）。
 *
 * 当前 openclaw CLI 的配置通常存储在 ~/.openclaw/openclaw.json。
 * 如果配置文件不存在（例如使用环境变量配置），保存快照会返回 null。
 *
 * @returns 快照文件路径，或 null（如果配置文件不存在）
 */
function saveConfigSnapshot(): string | null {
  const configPath = process.env.OPENCLAW_CONFIG_PATH ??
    join(process.env.HOME ?? process.env.USERPROFILE ?? "/tmp", ".openclaw", "openclaw.json")

  if (!existsSync(configPath)) {
    return null
  }

  const content = readFileSync(configPath, "utf-8")
  const snapshotPath = join(tmpdir(), `openclaw-config-snapshot-${crypto.randomUUID()}.json`)
  writeFileSync(snapshotPath, content, "utf-8")
  return snapshotPath
}

/**
 * 从快照恢复 OpenClaw 配置文件。
 *
 * @param snapshotPath - 快照文件路径
 * @returns true 表示恢复成功
 */
function restoreConfigSnapshot(snapshotPath: string | null): boolean {
  if (!snapshotPath || !existsSync(snapshotPath)) {
    return false
  }

  const configPath = process.env.OPENCLAW_CONFIG_PATH ??
    join(process.env.HOME ?? process.env.USERPROFILE ?? "/tmp", ".openclaw", "openclaw.json")

  try {
    const content = readFileSync(snapshotPath, "utf-8")
    writeFileSync(configPath, content, "utf-8")
    // 清理快照文件
    try { unlinkSync(snapshotPath) } catch { /* ignore */ }
    return true
  } catch {
    return false
  }
}

// ============================================================
// CLI 操作执行器（审批通过后调用）
// ============================================================

/**
 * 执行一个 CLI 操作并进行事后确认。
 *
 * 这是 OpenClaw 侧审批通过后的核心执行函数。
 * 与 Hermes 侧的直接方法调用不同，此函数：
 * 1. 执行 CLI 命令（spawnSync）
 * 2. 检查返回码
 * 3. 如果提供了 verifyArgs，执行确认步骤
 * 4. 返回包含验证结果的操作结果
 *
 * @param cliPath - openclaw CLI 路径
 * @param operation - CLI 操作定义
 * @returns 操作结果
 */
function executeCLIOperation(
  cliPath: string,
  operation: OpenClawCLIOperation,
): OpenClawCLIOperationResult {
  const timeout = operation.timeoutMs ?? 15000

  // 步骤 1: 执行 CLI 命令
  const result = spawnSync(cliPath, operation.cliArgs, {
    encoding: "utf-8",
    timeout,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: operation.env ? { ...process.env, ...operation.env } : process.env,
  })

  const stdout = (result.stdout ?? "").toString().trim()
  const stderr = (result.stderr ?? "").toString().trim()

  if (result.status !== 0) {
    return {
      success: false,
      stdout,
      stderr,
      exitCode: result.status ?? -1,
      verified: false,
      error: `CLI 命令执行失败 (exit ${result.status}): ${stderr || stdout}`,
    }
  }

  // 步骤 2: 事后确认（如果提供了验证步骤）
  let verified = false
  if (operation.verifyArgs && operation.verifyFn) {
    try {
      const verifyResult = spawnSync(cliPath, operation.verifyArgs, {
        encoding: "utf-8",
        timeout: Math.floor(timeout * 0.5),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      })

      if (verifyResult.status === 0) {
        const verifyStdout = (verifyResult.stdout ?? "").toString()
        verified = operation.verifyFn(verifyStdout)
      }
    } catch {
      verified = false
    }
  } else {
    // 无验证步骤时，CLI 返回码 0 视为已验证
    verified = true
  }

  return {
    success: true,
    stdout,
    stderr,
    exitCode: result.status ?? 0,
    verified,
    error: verified ? undefined : "CLI 命令执行成功但事后确认失败——变更可能未生效",
  }
}

// ============================================================
// OpenClaw 审批门禁包装器
// ============================================================

/**
 * OpenClawApprovalGate —— OpenClaw 侧审批门禁。
 *
 * 包装 GatewayClient 的高风险 CLI 操作，在操作前插入审批检查点。
 * 审批通过后通过 executeCLIOperation 真正执行 CLI 命令。
 *
 * 使用方式：
 * ```
 * const gate = new OpenClawApprovalGate(gatewayClient)
 * const result = await gate.addChannelWithApproval("telegram", token, "user@example.com")
 * // result.status === "pending" → 需要审批，操作未执行
 * // result.status === "executed" → 已经审批通过并执行
 * ```
 */
export class OpenClawApprovalGate {
  private readonly gateway: GatewayClient
  private readonly cliPath: string

  constructor(gateway: GatewayClient, cliPath?: string) {
    this.gateway = gateway
    this.cliPath = cliPath ?? "openclaw"
  }

  // ============================================================
  // Channel 凭据变更（需要审批）
  // ============================================================

  /**
   * 变更生产 Channel 凭据（需审批）。
   *
   * 与 GatewayClient.addChannel 的区别：
   * - 此方法会先创建审批检查点，返回 pending
   * - GatewayClient.addChannel 直接执行 CLI（无审批门禁）
   *
   * @returns 审批请求（status=pending）或执行结果
   */
  async changeChannelCredential(
    channel: string,
    token: string,
    workspaceId: string,
    requestedBy: string,
  ): Promise<RuntimeApprovalRequest> {
    const operation: OpenClawCLIOperation = {
      operationType: RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL,
      cliArgs: ["channels", "add", "--channel", channel],
      env: { OPENCLAW_CHANNEL_TOKEN: token },
      // 事后确认：查询 channels list，检查新 channel 是否存在
      verifyArgs: ["channels", "list"],
      verifyFn: (stdout: string) => stdout.includes(channel),
      timeoutMs: 20000,
    }

    const snapshotPath = saveConfigSnapshot()

    return requestRuntimeApproval(
      RuntimeRiskyOperation.CHANGE_PRODUCTION_CHANNEL_CREDENTIAL,
      workspaceId,
      requestedBy,
      {
        channel,
        tokenHash: crypto.createHash("sha256").update(token).digest("hex").slice(0, 16),
        tokenOmitted: true, // 不在 payload 中存明文 token
        snapshotPath,
      },
      // 执行回调
      this.createCLIExecutor(operation),
      // 补偿回调
      this.createConfigRestoreCompensator(snapshotPath),
    )
  }

  // ============================================================
  // Device 撤销（需要审批）
  // ============================================================

  /**
   * 撤销已配对设备（需审批）。
   *
   * @param deviceId - 设备 ID
   * @param workspaceId - 工作区 ID
   * @param requestedBy - 发起者
   * @returns 审批请求
   */
  async revokeDevice(
    deviceId: string,
    workspaceId: string,
    requestedBy: string,
  ): Promise<RuntimeApprovalRequest> {
    const operation: OpenClawCLIOperation = {
      operationType: RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE,
      cliArgs: ["devices", "remove", deviceId],
      // 事后确认：查询 devices list，检查设备是否已移除
      verifyArgs: ["devices", "list"],
      verifyFn: (stdout: string) => !stdout.includes(deviceId),
      timeoutMs: 15000,
    }

    return requestRuntimeApproval(
      RuntimeRiskyOperation.REVOKE_PAIRED_DEVICE,
      workspaceId,
      requestedBy,
      {
        deviceId,
        deviceName: "未知（将在执行时查询）",
      },
      this.createCLIExecutor(operation),
      // Device 撤销的回滚：无法自动重新配对，需要人工介入
      // 补偿逻辑记录 recovery plan 而非自动恢复
      this.createDeviceRevokeCompensator(deviceId),
    )
  }

  // ============================================================
  // MCP 可信工具列表变更（需要审批）
  // ============================================================

  /**
   * 变更 MCP Server 注册表中的可信工具列表（需审批）。
   *
   * @param serverName - MCP Server 名称
   * @param includeTools - 新的可信工具列表
   * @param excludeTools - 新的排除工具列表
   * @param workspaceId - 工作区 ID
   * @param requestedBy - 发起者
   * @returns 审批请求
   */
  async modifyTrustedTools(
    serverName: string,
    includeTools: string[] | null,
    excludeTools: string[] | null,
    workspaceId: string,
    requestedBy: string,
  ): Promise<RuntimeApprovalRequest> {
    // 构建 CLI 参数
    const cliArgs: string[] = ["mcp", "add", serverName]
    if (includeTools !== null) {
      cliArgs.push("--include-tools", includeTools.join(","))
    }
    if (excludeTools !== null) {
      cliArgs.push("--exclude-tools", excludeTools.join(","))
    }

    const operation: OpenClawCLIOperation = {
      operationType: RuntimeRiskyOperation.MODIFY_TRUSTED_MCP_TOOLS,
      cliArgs,
      // 事后确认：查询 mcp list，检查 server 配置
      verifyArgs: ["mcp", "list"],
      verifyFn: (stdout: string) => stdout.includes(serverName),
      timeoutMs: 20000,
    }

    const snapshotPath = saveConfigSnapshot()

    return requestRuntimeApproval(
      RuntimeRiskyOperation.MODIFY_TRUSTED_MCP_TOOLS,
      workspaceId,
      requestedBy,
      {
        serverName,
        includeTools,
        excludeTools,
        snapshotPath,
      },
      this.createCLIExecutor(operation),
      this.createConfigRestoreCompensator(snapshotPath),
    )
  }

  // ============================================================
  // 回调工厂方法
  // ============================================================

  /**
   * 创建 CLI 执行器（RuntimeApprovalExecutor）。
   *
   * 审批通过后，调用 executeCLIOperation 真正执行 CLI 命令。
   */
  private createCLIExecutor(operation: OpenClawCLIOperation): RuntimeApprovalExecutor {
    return async (_request: RuntimeApprovalRequest) => {
      const result = executeCLIOperation(this.cliPath, operation)

      if (!result.success) {
        return { success: false, error: result.error }
      }

      if (!result.verified) {
        return {
          success: false,
          result: { stdout: result.stdout, stderr: result.stderr },
          error: result.error ?? "事后确认失败——CLI 命令执行成功但变更未反映在 Gateway 状态中",
        }
      }

      return {
        success: true,
        result: { stdout: result.stdout, stderr: result.stderr, verified: true },
      }
    }
  }

  /**
   * 创建配置文件恢复补偿器（RuntimeApprovalCompensator）。
   *
   * 当 CLI 操作执行失败时，从快照恢复配置文件。
   */
  private createConfigRestoreCompensator(
    snapshotPath: string | null,
  ): RuntimeApprovalCompensator {
    return async (_request: RuntimeApprovalRequest, error: string) => {
      if (snapshotPath) {
        const restored = restoreConfigSnapshot(snapshotPath)
        if (!restored) {
          console.error(
            `[OpenClawApprovalGate] 配置文件快照恢复失败: snapshotPath=${snapshotPath}, error=${error}`
          )
        }
      } else {
        console.warn(
          `[OpenClawApprovalGate] 无配置文件快照可用于回退，请手动检查 OpenClaw 配置。错误: ${error}`
        )
      }
    }
  }

  /**
   * 创建 Device 撤销的补偿器。
   *
   * Device 撤销不涉及配置文件修改（是 Gateway 内部状态变更），
   * 无法通过配置文件快照恢复。补偿逻辑记录 recovery plan 而非自动恢复。
   */
  private createDeviceRevokeCompensator(
    deviceId: string,
  ): RuntimeApprovalCompensator {
    return async (_request: RuntimeApprovalRequest, error: string) => {
      // Device 撤销失败的补偿：
      // 1. 如果 CLI 失败（未执行到 devices remove），配置文件状态不变，无需补偿
      // 2. 如果 CLI 成功但事后确认失败（设备已从列表中消失但 Gateway 状态未知），
      //    记录需要人工重新配对设备
      console.error(
        `[OpenClawApprovalGate] 设备撤销补偿: deviceId=${deviceId}, ` +
        `设备可能已被撤销但确认失败。需要人工检查 Gateway 状态并重新配对。错误: ${error}`
      )
    }
  }
}

// ============================================================
// 工厂函数
// ============================================================

/**
 * 创建 OpenClaw 审批门禁实例。
 */
export function createOpenClawApprovalGate(
  gateway: GatewayClient,
  cliPath?: string,
): OpenClawApprovalGate {
  return new OpenClawApprovalGate(gateway, cliPath)
}
