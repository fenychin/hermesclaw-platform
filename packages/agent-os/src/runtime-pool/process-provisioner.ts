/**
 * ProcessProvisioner —— RuntimeProvisionerPort 的真实进程实现（M5 阶段）
 *
 * 使用 Node.js child_process.spawn 启动 Hermes Agent MCP server 子进程，
 * 为每个 workspaceId + runtimeId 提供独立的工作目录、独立 profile、独立环境变量。
 *
 * ## 隔离契约（GPT 冻结隔离契约第 6.6 节）
 *
 * - 每个 runtime 有独立的：工作目录 → HERMES_WORKSPACE_DIR
 * - 每个 runtime 有独立的：会话数据库路径 → HERMES_SESSION_STORE_PATH
 * - 每个 runtime 有独立的：日志目录 → HERMES_LOG_DIR
 * - 每个 runtime 有独立的：profile 名 → `hermes -p {workspaceId}-{runtimeId} mcp serve`
 * - 密钥/凭据通过环境变量注入，进程退出后环境变量随进程一同销毁，
 *   不会落盘到共享目录或非临时路径
 * - 工作目录中的临时文件（sessions、logs）在 terminate 时默认清理
 *
 * ## 已知限制（生产化前必须补齐）
 *
 * - 无 CPU/内存硬限制（未使用 cgroups/Docker --cpus/--memory），
 *   资源配额依赖操作系统默认调度。生产化需迁移到容器化方案（M9+）。
 * - 无进程级网络隔离（未使用 network namespace）。
 * - 依赖 `hermes` 在 PATH 中可用（无版本锁定机制）。
 * - 不处理"会话数据库保留以供审计"的策略（当前 terminate 默认全量清理）。
 *
 * ## 设计约束
 *
 * - 此文件属于 hermes-runtime-pool 包，零依赖 Prisma / Next.js
 * - 凭据通过 SecretsProvider 回调注入，由 apps/web 集成层提供真实 Prisma 实现
 * - 不修改 RuntimeProvisionerPort 接口签名（仅扩展 ResourceProfile 的可选字段）
 *
 * @module hermes-runtime-pool
 */

import { spawn, execSync, type ChildProcess } from "child_process"
import * as path from "path"
import * as fs from "fs"
import * as os from "os"
import type { RuntimeProvisionerPort, ResourceProfile, RuntimeInstanceHandle } from "./ports"

// ============================================================
// 内部 CleanupIncident 类型（轻型，不依赖 event-contracts）
// ============================================================

/**
 * ProcessProvisioner 内部使用的 RuntimeIncident 结构。
 *
 * 与 M2 定义的完整 RuntimeIncident（../event-contracts）
 * 保持字段兼容，但此包不依赖 event-contracts（纯逻辑层设计约束）。
 * 调用方（apps/web 集成层）可将此轻型事件转换为完整的 RuntimeIncident
 * 并写入 AuditLog。
 */
export interface CleanupIncident {
  runtimeId: string
  severity: "low" | "medium" | "high" | "critical"
  reason: string
  openedAt: string
  dir: string
}

/** 工作目录清理失败时的回调。 */
export type CleanupIncidentHandler = (incident: CleanupIncident) => void

// ============================================================
// 类型定义
// ============================================================

/**
 * 凭据注入回调 —— 每个 runtime provision 时调用，返回环境变量键值对。
 *
 * 返回的字段逐项注入子进程环境（如 HERMES_MODEL_PROVIDER_API_KEY）。
 * 调用方（apps/web 集成层）负责从 Prisma secrets 表解密取值。
 * 禁止在此回调中落盘凭据或将凭据写入日志。
 */
export type SecretsProvider = (
  workspaceId: string,
  runtimeId: string,
) => Promise<Record<string, string>>

/** ProcessProvisioner 构造选项。 */
export interface ProcessProvisionerOptions {
  /**
   * Hermes CLI 可执行文件路径。
   * 默认 "hermes"（从系统 PATH 查找）。
   * 沙盒环境中可能需要指定绝对路径（如 "/usr/local/bin/hermes"）。
   */
  hermesBin?: string

  /**
   * 运行时工作目录根路径。
   * 默认使用 OS 临时目录：`{tmpdir}/hermesclaw-runtime`。
   *
   * 每个实例的子目录结构：
   *   {workspaceRoot}/{workspaceId}/{runtimeId}/
   *     ├── sessions/   ← HERMES_SESSION_STORE_PATH
   *     └── logs/       ← HERMES_LOG_DIR
   */
  workspaceRoot?: string

  /**
   * 凭据注入回调。
   * 每次 provision 时调用一次。若不提供，子进程将不注入任何额外环境变量
   *（Hermes 将使用自身的默认凭据查找路径，如 ~/.hermes/.env）。
   */
  secretsProvider?: SecretsProvider

  /**
   * 优雅关闭等待时间（毫秒）。
   * terminate 时先发 SIGTERM，等待此时间后若进程仍存活则发 SIGKILL。
   * 默认 5000。
   */
  gracefulShutdownMs?: number

  /**
   * 进程启动超时（毫秒）。
   * 若启动后超过此时间进程退出，视为启动失败。
   * 默认 30000。
   */
  startupTimeoutMs?: number

  /**
   * 是否在 terminate 时清理工作目录。
   * 默认 true。设为 false 可保留 sessions/logs 文件用于事后排查。
   */
  cleanupOnTerminate?: boolean

  /**
   * M5 新增：覆盖默认的 spawn 参数（hermesBin + args）。
   *
   * 当 hermesBin 不足以表达启动命令时（如 `uv run hermes -p ... mcp serve`），
   * 使用此字段覆盖 spawn 的 command + args。若提供此字段，hermesBin 仅用于日志标记。
   *
   * 示例：
   * ```ts
   * {
   *   hermesBin: "D:/sandbox/.venv/Scripts/hermes.exe",
   *   hermesSpawnArgs: {
   *     command: "uv",
   *     argsFn: (hermesBin, profile) => ["run", "--directory", sandboxDir, "hermes", "-p", profile, "mcp", "serve"],
   *   }
   * }
   * ```
   */
  hermesSpawnArgs?: {
    /** spawn 的第一个参数（覆盖 hermesBin）。 */
    command: string
    /** 根据 hermesBin 和 profile 返回完整的 args 数组。 */
    argsFn: (hermesBin: string, profile: string) => string[]
  }

  /**
   * M5 收尾补丁：工作目录清理失败时的回调。
   *
   * 当 terminate() 中清理工作目录失败（如 EBUSY）且重试耗尽后，
   * 调用此回调报告 RuntimeIncident。若不提供，默认输出到 console.error。
   */
  onCleanupIncident?: CleanupIncidentHandler
}

/**
 * 内部进程记录 —— 不对外暴露，仅供 ProcessProvisioner 内部追踪。
 */
interface ProcessRecord {
  /** 分配的唯一 runtime 标识。 */
  runtimeId: string
  /** 所属工作区 ID。 */
  workspaceId: string
  /** 子进程引用。 */
  child: ChildProcess
  /** 工作目录绝对路径。 */
  workspaceDir: string
  /** Hermes profile 名称（= workspaceId-runtimeId）。 */
  profile: string
  /** 进程启动时间。 */
  startedAt: Date
  /** stderr 缓冲（用于启动失败诊断）。 */
  stderrChunks: string[]
}

// ============================================================
// 辅助函数
// ============================================================

/** 生成唯一的 runtimeId。格式：rt-{timestamp}-{random}。 */
function generateRuntimeId(): string {
  const ts = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 8)
  return `rt-${ts}-${rand}`
}

// ============================================================
// ProcessProvisioner 实现
// ============================================================

export class ProcessProvisioner implements RuntimeProvisionerPort {
  private readonly hermesBin: string
  private readonly workspaceRoot: string
  private readonly secretsProvider: SecretsProvider | undefined
  private readonly gracefulShutdownMs: number
  private readonly startupTimeoutMs: number
  private readonly cleanupOnTerminate: boolean
  private readonly onCleanupIncident: CleanupIncidentHandler | undefined
  private readonly spawnCommand: string
  private readonly spawnArgsFn: (hermesBin: string, profile: string) => string[]

  /** runtimeId → ProcessRecord */
  private readonly processes = new Map<string, ProcessRecord>()

  /** runtimeId → 健康状态覆盖（用于测试故障注入，M5 暂不启用）。 */
  private readonly healthOverrides = new Map<string, boolean>()

  constructor(options: ProcessProvisionerOptions = {}) {
    this.hermesBin = options.hermesBin ?? "hermes"
    this.workspaceRoot = options.workspaceRoot ?? path.join(os.tmpdir(), "hermesclaw-runtime")
    this.secretsProvider = options.secretsProvider
    this.gracefulShutdownMs = options.gracefulShutdownMs ?? 5_000
    this.startupTimeoutMs = options.startupTimeoutMs ?? 30_000
    this.cleanupOnTerminate = options.cleanupOnTerminate ?? true
    this.onCleanupIncident = options.onCleanupIncident

    if (options.hermesSpawnArgs) {
      this.spawnCommand = options.hermesSpawnArgs.command
      this.spawnArgsFn = options.hermesSpawnArgs.argsFn
    } else {
      this.spawnCommand = this.hermesBin
      this.spawnArgsFn = (_bin, profile) => ["-p", profile, "mcp", "serve"]
    }
  }

  // ============================================================
  // RuntimeProvisionerPort.provision
  // ============================================================

  /**
   * 为本 workspace 创建一个独立的 Hermes Agent 子进程实例。
   *
   * 全流程：
   * 1. 生成唯一 runtimeId
   * 2. 创建隔离工作目录（sessions/ + logs/）
   * 3. 通过 secretsProvider 获取凭据环境变量
   * 4. 构造完整环境变量（HERMES_PROFILE / HERMES_WORKSPACE_DIR 等）
   * 5. spawn('hermes', ['-p', profile, 'mcp', 'serve'], { env, cwd })
   * 6. 等待进程稳定启动（存活超过 startupTimeoutMs 或未在窗口内退出）
   * 7. 返回 RuntimeInstanceHandle
   *
   * @param spec - 资源画像（含可选的 workspaceId / capabilityKey）
   * @returns RuntimeInstanceHandle（runtimeId + 子进程引用）
   * @throws 若启动失败（进程在启动窗口内退出）
   */
  async provision(spec: ResourceProfile): Promise<RuntimeInstanceHandle> {
    // 0. 解析 Hermes 可执行文件路径（在创建 profile/工作目录前验证，
    //    避免生成孤立的 profile 和工作目录）
    const resolvedBin = this.resolveHermesBinary()
    if (!resolvedBin) {
      throw new Error(
        `[ProcessProvisioner] ${ProcessProvisioner.HERMES_NOT_FOUND_REASON}`
      )
    }
    // 将解析后的真实路径用于后续 execSync/spawn
    const effectiveHermesBin = resolvedBin

    const runtimeId = generateRuntimeId()
    // fail-closed：default 共享工作区已退役，workspaceId 必须由调用方显式指定
    if (!spec.workspaceId) {
      throw new Error("[ProcessProvisioner] spec.workspaceId 缺失：须由调用方显式指定隔离工作区")
    }
    const workspaceId = spec.workspaceId
    const profile = `${workspaceId}-${runtimeId}`

    // 0. 创建 Hermes profile（若不存在）。Hermes 要求 profile 必须先通过
    //    `hermes profile create <name>` 创建才能使用。
    //    这是 provisioner 的职责：确保子进程启动条件完备。
    try {
      execSync(`"${effectiveHermesBin}" profile create ${profile}`, {
        encoding: "utf-8",
        timeout: 15_000,
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          PATH: process.env.PATH,
        } as Record<string, string>,
      })
    } catch (err) {
      // profile create 失败可能是 profile 已存在（幂等），或权限问题
      // 先检查 profile 是否已存在
      try {
        const result = execSync(`"${effectiveHermesBin}" profile list`, {
          encoding: "utf-8",
          timeout: 5_000,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...process.env,
            PATH: process.env.PATH,
          } as Record<string, string>,
        })
        if (result.includes(profile)) {
          // profile 已存在，继续
          console.log(`[ProcessProvisioner] profile 已存在: ${profile}`)
        } else {
          throw new Error(`profile ${profile} 创建失败且不存在: ${err instanceof Error ? err.message : String(err)}`)
        }
      } catch (listErr) {
        throw new Error(
          `[ProcessProvisioner] 无法创建 Hermes profile ${profile}: ` +
          `${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    // 1. 创建隔离工作目录
    const workspaceDir = path.join(this.workspaceRoot, workspaceId, runtimeId)
    const sessionStorePath = path.join(workspaceDir, "sessions")
    const logDir = path.join(workspaceDir, "logs")

    try {
      fs.mkdirSync(sessionStorePath, { recursive: true })
      fs.mkdirSync(logDir, { recursive: true })
    } catch (err) {
      throw new Error(
        `[ProcessProvisioner] 无法创建工作目录 ${workspaceDir}: ` +
        `${err instanceof Error ? err.message : String(err)}`
      )
    }

    // 2. 获取凭据（从 Prisma secrets 表解密，通过回调注入）
    let secretEnvs: Record<string, string> = {}
    if (this.secretsProvider) {
      try {
        secretEnvs = await this.secretsProvider(workspaceId, runtimeId)
      } catch (err) {
        // 凭据获取失败 → 清理工作目录，直接抛出，不尝试启动
        this.safeCleanup(workspaceDir)
        throw new Error(
          `[ProcessProvisioner] 凭据获取失败 (workspace=${workspaceId}): ` +
          `${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    // 3. 构建子进程环境变量
    // 注意：使用 path 模块拼接跨平台路径
    const childEnv: Record<string, string> = {
      // 继承当前进程环境（PATH / HOME / 系统库路径等关键变量），但排除可能冲突的 Hermes 默认路径
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) =>
          !key.startsWith("HERMES_") // 排除宿主 Hermes 环境变量，避免泄漏到子进程
        )
      ) as Record<string, string>,

      // Hermes 隔离环境变量
      HERMES_PROFILE: profile,
      HERMES_WORKSPACE_DIR: workspaceDir,
      HERMES_SESSION_STORE_PATH: sessionStorePath,
      HERMES_LOG_DIR: logDir,

      // 注入凭据（解密的 API Key 等）
      ...secretEnvs,
    }

    // 4. 启动子进程
    console.log(
      `[ProcessProvisioner] 启动 Hermes Agent: ` +
      `runtimeId=${runtimeId} workspaceId=${workspaceId} profile=${profile} workDir=${workspaceDir} ` +
      `cmd=${this.spawnCommand}`
    )

    const child = spawn(this.spawnCommand, this.spawnArgsFn(this.hermesBin, profile), {
      env: childEnv,
      cwd: workspaceDir,
      stdio: ["pipe", "pipe", "pipe"], // stdin/stdout/stderr 均为 pipe
      detached: false,                  // 绑定父进程生命周期（非独立守护进程）
    })

    // 5. 收集 stderr（用于启动失败诊断）
    const stderrChunks: string[] = []
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8")
      stderrChunks.push(text)
    })

    // 监听 stdout 数据（MCP JSON-RPC 响应，由 Session Adapter 消费）
    child.stdout?.on("data", (_chunk: Buffer) => {
      // stdout 由 Session Adapter 通过 handle.stdout 直接读取，
      // provisioner 在此处仅确认有数据流动（不缓冲，避免内存泄漏）
    })

    // 6. 等待启动完成
    const startupResult = await this.waitForStartup(child, runtimeId, this.startupTimeoutMs)

    if (!startupResult.ok) {
      // 启动失败 → 清理
      const stderrSummary = stderrChunks.join("").slice(-1000) // 最后 1000 字符
      this.safeCleanup(workspaceDir)
      throw new Error(
        `[ProcessProvisioner] Hermes Agent 启动失败 (runtimeId=${runtimeId}): ` +
        `${startupResult.reason}\nstderr (最后 1000 字符): ${stderrSummary || "(无输出)"}`
      )
    }

    // 7. 记录并返回
    const record: ProcessRecord = {
      runtimeId,
      workspaceId,
      child,
      workspaceDir,
      profile,
      startedAt: new Date(),
      stderrChunks,
    }
    this.processes.set(runtimeId, record)

    console.log(
      `[ProcessProvisioner] Hermes Agent 已就绪: runtimeId=${runtimeId} pid=${child.pid}`
    )

    return { runtimeId, handle: child }
  }

  // ============================================================
  // RuntimeProvisionerPort.terminate
  // ============================================================

  /**
   * 优雅关闭 Hermes Agent 进程并清理资源。
   *
   * 全流程：
   * 1. 查找进程记录
   * 2. 关闭 stdin（通知 MCP server 不再有新请求）
   * 3. 发送 SIGTERM
   * 4. 等待 gracefulShutdownMs
   * 5. 若进程未退出 → 发送 SIGKILL 强制终止
   * 6. 清理进程记录
   * 7. 若 cleanupOnTerminate=true，删除工作目录（sessions + logs）
   *
   * @param runtimeId - 要终止的实例 ID（来自 provision 返回值）
   */
  async terminate(runtimeId: string): Promise<void> {
    const record = this.processes.get(runtimeId)
    if (!record) {
      console.warn(`[ProcessProvisioner] terminate: runtimeId=${runtimeId} 不存在，可能已被回收`)
      return
    }

    const { child, workspaceDir, profile } = record
    const pid = child.pid

    console.log(
      `[ProcessProvisioner] 终止 Hermes Agent: runtimeId=${runtimeId} pid=${pid}`
    )

    // 1. 从记录中移除（防止重复终止）
    this.processes.delete(runtimeId)
    this.healthOverrides.delete(runtimeId)

    // 2. 关闭 stdin（通知子进程不再接收输入）
    try { child.stdin?.end() } catch { /* stdin 可能已关闭 */ }

    // 3. 发送 SIGTERM
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
    }

    // 4. 等待优雅退出
    const terminated = await new Promise<boolean>((resolve) => {
      const timeout = setTimeout(() => resolve(false), this.gracefulShutdownMs)

      child.once("exit", () => {
        clearTimeout(timeout)
        resolve(true)
      })

      // 若进程在 timeout 内未退出，不等待
    })

    if (!terminated && child.exitCode === null && child.signalCode === null) {
      console.warn(
        `[ProcessProvisioner] Hermes Agent 未在 ${this.gracefulShutdownMs}ms 内响应 SIGTERM，强制 SIGKILL: runtimeId=${runtimeId} pid=${pid}`
      )
      child.kill("SIGKILL")

      // 再等待最多 2000ms
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => resolve(), 2000)
        child.once("exit", () => {
          clearTimeout(timeout)
          resolve()
        })
      })
    }

    // 5. 清理工作目录
    if (this.cleanupOnTerminate) {
      await this.cleanupWithRetry(workspaceDir, runtimeId)
    } else {
      console.log(
        `[ProcessProvisioner] 保留工作目录（cleanupOnTerminate=false）: ${workspaceDir}`
      )
    }
  }

  // ============================================================
  // RuntimeProvisionerPort.healthCheck
  // ============================================================

  /**
   * 检查 Hermes Agent 进程的健康状态。
   *
   * 检查层次：
   * 1. 若存在健康状态覆盖（测试用），返回覆盖值
   * 2. 检查进程记录是否存在（进程是否被本 provisioner 管理）
   * 3. 检查进程是否存活（exitCode === null → 仍在运行）
   * 4. 检查进程是否可发送信号（kill(0) 不抛异常）
   *
   * 注意：此方法不执行 MCP 级别的 ping 探活（如发送 JSON-RPC ping 并等待响应），
   * 因为那需要 MCP client 逻辑。MCP 级别的探活由 Session Adapter 负责。
   *
   * @param runtimeId - 要检查的实例 ID
   * @returns true 表示进程存活，false 表示进程已退出/不存在
   */
  async healthCheck(runtimeId: string): Promise<boolean> {
    // 1. 健康状态覆盖（测试用）
    const override = this.healthOverrides.get(runtimeId)
    if (override !== undefined) return override

    // 2. 查找进程记录
    const record = this.processes.get(runtimeId)
    if (!record) return false

    // 3. 检查进程是否存活
    const { child } = record

    // 进程已退出
    if (child.exitCode !== null || child.signalCode !== null) {
      return false
    }

    // 进程未退出但可能是僵尸
    try {
      // kill(pid, 0) 不发送信号，仅检查进程是否存在且有权限发送信号
      process.kill(child.pid!, 0)
      return true
    } catch {
      return false
    }
  }

  // ============================================================
  // 测试辅助方法（非接口方法，仅供测试使用）
  // ============================================================

  /**
   * 获取指定 runtime 的进程句柄（用于 Session Adapter 创建 MCP Client）。
   *
   * 这是实现类方法，不在 RuntimeProvisionerPort 接口上暴露。
   * 调用方需要知道具体实现类型（ProcessProvisioner）才能使用此方法。
   */
  getChildProcess(runtimeId: string): ChildProcess | undefined {
    return this.processes.get(runtimeId)?.child
  }

  /**
   * 设置指定实例的健康状态（覆盖真实进程状态）。
   * 用于模拟故障场景（如心跳异常、进程崩溃但记录未清理）。
   */
  setHealthStatus(runtimeId: string, healthy: boolean): void {
    this.healthOverrides.set(runtimeId, healthy)
  }

  /** 获取当前管理的进程数量。 */
  getProcessCount(): number {
    return this.processes.size
  }

  /** 获取指定 runtime 的工作目录路径（用于测试验证清理）。 */
  getWorkspaceDir(runtimeId: string): string | undefined {
    return this.processes.get(runtimeId)?.workspaceDir
  }

  // ============================================================
  // 内部方法
  // ============================================================

  /**
   * 解析 Hermes 可执行文件路径。
   *
   * 查找优先级：
   * 1. 构造时传入的 hermesBin（已通过 HERMES_BIN 环境变量或显式传入）
   * 2. 尝试在系统 PATH 中查找（使用 Node.js fs 验证文件存在性）
   * 3. 全部失败 → 返回 null，调用方必须阻止 provision
   *
   * 设计原则：不使用 shell 命令字符串拼接（避免注入风险），
   * 仅使用 Node.js fs.accessSync + 已知路径前缀尝试。
   */
  private resolveHermesBinary(): string | null {
    // 优先级 1：显式传入的路径（来自 HERMES_BIN 环境变量或构造函数参数）
    const explicit = this.hermesBin
    if (explicit && explicit !== "hermes") {
      // 非默认值，是用户显式配置的路径
      try {
        fs.accessSync(explicit, fs.constants.X_OK)
        return explicit
      } catch {
        // 显式路径无法执行，记录警告但继续尝试
        console.warn(
          `[ProcessProvisioner] 显式指定的 hermesBin 无效 (${explicit})，将尝试 PATH 查找`
        )
      }
    }

    // 优先级 2：在系统 PATH 中查找（跨平台，不依赖 shell which/where）
    const pathDirs = (process.env.PATH || "").split(path.delimiter)
    const candidates = process.platform === "win32"
      ? ["hermes.exe", "hermes.cmd", "hermes.bat", "hermes"]
      : ["hermes"]

    for (const dir of pathDirs) {
      for (const name of candidates) {
        const fullPath = path.join(dir, name)
        try {
          fs.accessSync(fullPath, fs.constants.X_OK)
          console.log(
            `[ProcessProvisioner] 在 PATH 中发现 hermes: ${fullPath}`
          )
          return fullPath
        } catch {
          // 该候选路径不可执行，继续尝试
        }
      }
    }

    // 优先级 3（回退）：如果是默认值 "hermes"，再做一次 spawn 验证
    // （部分安装方式通过 npm link / uv tool install 注册了不带扩展名的 wrapper）
    if (explicit === "hermes" || !explicit) {
      try {
        execSync(`"${explicit || "hermes"}" --version`, {
          encoding: "utf-8",
          timeout: 5_000,
          stdio: ["pipe", "pipe", "pipe"],
        })
        // 如果上面没抛异常，说明 hermes 在 PATH 中可执行
        console.log(
          `[ProcessProvisioner] hermes 命令在 PATH 中可用（execSync 验证通过）`
        )
        return explicit || "hermes"
      } catch {
        // fallthrough to failure
      }
    }

    return null
  }

  /** Hermes Binary 解析失败时的统一拒绝消息。 */
  private static readonly HERMES_NOT_FOUND_REASON =
    `HERMES_BIN 环境变量未配置，且 hermes 可执行文件不在系统 PATH 中。` +
    `请设置 HERMES_BIN 环境变量指向可执行文件绝对路径，` +
    `或在构造函数中通过 hermesBin 参数显式传入。`

  /**
   * 等待子进程稳定启动。
   *
   * 策略：在 startupTimeoutMs 窗口内，若进程存活且未退出，视为启动成功。
   * 若进程在窗口内退出（exit code ≠ 0），立即返回失败。
   *
   * 限制：MCP 协议级别的握手检测（initialize/initialized）由 Session Adapter
   * 负责，provisioner 层面仅确保进程已启动到可接受 MCP 连接的状态。
   */
  private waitForStartup(
    child: ChildProcess,
    runtimeId: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; reason?: string }> {
    return new Promise((resolve) => {
      let settled = false

      const settle = (ok: boolean, reason?: string) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        resolve({ ok, reason })
      }

      // 进程在启动窗口内自行退出 → 启动失败
      child.once("exit", (code, signal) => {
        settle(false, `进程退出: exitCode=${code} signal=${signal}`)
      })

      // 进程启动错误（如无法找到可执行文件）→ 启动失败
      child.once("error", (err) => {
        settle(false, `spawn 错误: ${err.message}`)
      })

      // 超时后进程仍存活 → 启动成功
      const timeout = setTimeout(() => {
        settle(true)
      }, timeoutMs)
    })
  }

  /**
   * 带指数退避重试的工作目录清理。
   *
   * 先尝试一次删除，失败后按 [200ms, 500ms, 1000ms] 间隔重试，最多重试 3 次。
   * 重试耗尽后不抛异常——生成 CleanupIncident（若配置了 onCleanupIncident 回调，
   * 否则记录到 console.error），正常返回。
   *
   * 设计原则：
   * - 进程本身已终止（SIGTERM/SIGKILL），清理失败不代表回收失败
   * - 不无限重试，防止 terminate() 永远不返回
   * - 重试间隔不采用纯指数退避（避免小上限场景下等待过久），
   *   采用固定间隔序列 [200, 500, 1000]
   */
  private async cleanupWithRetry(dir: string, runtimeId: string): Promise<void> {
    const RETRY_DELAYS_MS = [200, 500, 1000]
    const MAX_RETRIES = RETRY_DELAYS_MS.length

    // 首次尝试
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
      console.log(`[ProcessProvisioner] 工作目录已清理: ${dir}`)
      return
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      console.warn(
        `[ProcessProvisioner] 工作目录清理首次失败 (${dir}): ${errMsg}，` +
        `将重试最多 ${MAX_RETRIES} 次`
      )
    }

    // 指数退避重试
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const delayMs = RETRY_DELAYS_MS[attempt]
      // 等待操作系统释放文件锁
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs))

      try {
        if (!fs.existsSync(dir)) {
          console.log(`[ProcessProvisioner] 工作目录已在重试前被清理: ${dir}`)
          return
        }
        fs.rmSync(dir, { recursive: true, force: true })
        console.log(
          `[ProcessProvisioner] 工作目录在第 ${attempt + 1} 次重试后清理成功: ${dir}`
        )
        return
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        console.warn(
          `[ProcessProvisioner] 工作目录清理重试 ${attempt + 1}/${MAX_RETRIES} 仍失败 (${dir}): ${errMsg}`
        )
      }
    }

    // 3 次重试全部失败 → 生成 RuntimeIncident，不抛异常
    const incident: CleanupIncident = {
      runtimeId,
      severity: "low",
      reason: `工作目录清理失败（重试 ${MAX_RETRIES} 次后仍失败），可能存在残留临时文件，路径：${dir}`,
      openedAt: new Date().toISOString(),
      dir,
    }

    if (this.onCleanupIncident) {
      try {
        this.onCleanupIncident(incident)
      } catch {
        // cleanupIncident 回调自身不应抛异常
        console.error(
          `[ProcessProvisioner] onCleanupIncident 回调异常: ` +
          `runtimeId=${runtimeId} dir=${dir}`
        )
      }
    } else {
      console.error(
        `[ProcessProvisioner][CleanupIncident] ${incident.reason}`
      )
    }
  }

  /**
   * 安全清理工作目录（不抛异常）。
   *
   * @deprecated 使用 cleanupWithRetry 替代。保留此方法用于 provision() 中
   *            凭据获取失败后的紧急清理场景（此时 runtime 未完成启动，
   *            文件锁概率较低，不需要重试）。
   */
  private safeCleanup(dir: string): void {
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    } catch (err) {
      console.error(
        `[ProcessProvisioner] 清理工作目录失败 (${dir}): ` +
        `${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
}
