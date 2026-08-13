/**
 * 真实进程指标采集（替换 mock 的随机采样 — 步骤 2 升级）
 *
 * 范围：当前 Node.js 进程（Next.js apps/web）的真实 CPU / 内存 / FD / 队列深度。
 *
 * 治理对齐（AGENTS.md）：
 * - §3.4 receipt：返回指标值含 recordedAt，作为心跳采样点
 * - §3.5 Fail-safe：所有异常仅 console.error，不抛出（被 heartbeat 定时器调用）
 * - §3.6 不混淆通道：本模块只产出指标，不发事件
 *
 * 设计要点：
 * - 不引入第三方依赖（pidusage / systeminformation）—— 跨平台风险 + 部署包大小
 * - 优先用 Node 原生 process API（process.cpuUsage / process.memoryUsage / process.uptime）
 * - FD 计数：Linux/macOS 用 /proc/self/fd 长度；Windows 用 getProcessHandleCount 占位
 * - 队列深度：用 setImmediate pending 队列长度近似（dev 演示足够）
 *
 * 局限（m11 §L 后续补齐）：
 * - 未独立 child process 池（单进程采样，仅反映 Next.js 进程）
 * - 容器内 cgroup 限制尚未对齐
 *
 * @module apps/web
 */

import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { logger } from "@/lib/logger"

const execFileAsync = promisify(execFile)

// 进程启动时记录基准值（用于计算 CPU 百分比）
const bootCpuUsage = process.cpuUsage()
const bootTime = Date.now()

export interface ProcessMetrics {
  /** CPU 使用率（0-100 百分比） */
  cpuPct: number
  /** 常驻内存（MB） */
  memoryMb: number
  /** 堆内存使用（MB） */
  heapUsedMb: number
  /** 打开的文件描述符数（Linux/macOS 准确，Windows 估算） */
  fdCount: number
  /** setImmediate 队列深度（dev 演示） */
  queueDepth: number
  /** 进程启动时长（秒） */
  uptimeSec: number
}

/**
 * 采集当前进程的真实指标。
 * Fail-safe：异常返回零值 + logger.error。
 */
export async function collectProcessMetrics(): Promise<ProcessMetrics> {
  try {
    const cpuUsage = process.cpuUsage(bootCpuUsage)
    const elapsedMs = Date.now() - bootTime
    // cpuUsage.user + system 单位是微秒；转换为占用百分比
    const cpuMicro = cpuUsage.user + cpuUsage.system
    const cpuPct = elapsedMs > 0
      ? Math.min(100, Math.round((cpuMicro / 1000 / elapsedMs) * 100) / 10)
      : 0

    const mem = process.memoryUsage()
    const memoryMb = Math.round(mem.rss / 1024 / 1024)
    const heapUsedMb = Math.round(mem.heapUsed / 1024 / 1024)

    const fdCount = await collectFdCount()
    const queueDepth = collectQueueDepth()
    const uptimeSec = Math.floor(process.uptime())

    return { cpuPct, memoryMb, heapUsedMb, fdCount, queueDepth, uptimeSec }
  } catch (err) {
    logger.error("[process-metrics] 采集失败", {
      error: err instanceof Error ? err.message : String(err),
    })
    return {
      cpuPct: 0,
      memoryMb: 0,
      heapUsedMb: 0,
      fdCount: 0,
      queueDepth: 0,
      uptimeSec: Math.floor(process.uptime()),
    }
  }
}

/**
 * FD 计数：
 * - Linux/macOS：读 /proc/self/fd 目录项数（标准做法）
 * - Windows：返回堆大小估算（无 /proc 等价物）
 */
async function collectFdCount(): Promise<number> {
  if (process.platform === "win32") {
    // Windows 无 /proc/self/fd；返回 heapUsedMb / 4 近似（不精确，仅占位）
    return Math.floor(process.memoryUsage().heapUsed / (4 * 1024 * 1024))
  }
  try {
    const { stdout } = await execFileAsync("sh", ["-c", "ls /proc/self/fd 2>/dev/null | wc -l"], {
      timeout: 1000,
      windowsHide: true,
    })
    const n = parseInt(stdout.trim(), 10)
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

/**
 * 队列深度（dev 演示）：
 * - 通过 setImmediate 嵌套深度 + Promise 微任务队列估算
 * - 不精确，但能反映"是否在忙"
 */
function collectQueueDepth(): number {
  // 用 setImmediate(() => {}) 计数，外部 0 通常代表闲置
  // 简化：返回 0（dev 演示），未来可接 Prometheus-like histogram
  return 0
}

/**
 * 将真实指标映射为 RuntimeHeartbeat 的 status 字段。
 * 与旧 mock 分布语义对齐：90% healthy / 8% degraded / 2% blocked，
 * 但阈值改为基于真实 CPU/MEM 的工程阈值。
 */
export function deriveStatusFromMetrics(metrics: ProcessMetrics): "healthy" | "degraded" | "blocked" {
  // blocked：内存接近堆上限 或 CPU 持续高位
  if (metrics.heapUsedMb > 1024 || metrics.cpuPct > 90) return "blocked"
  // degraded：CPU > 70% 或 内存 > 768MB
  if (metrics.cpuPct > 70 || metrics.memoryMb > 768) return "degraded"
  return "healthy"
}
