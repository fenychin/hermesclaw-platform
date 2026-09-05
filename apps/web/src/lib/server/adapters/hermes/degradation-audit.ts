/**
 * Hermes 远端不可达审计观测（P3-3 降级协议生产验证）
 *
 * hermes 服务不可达（fetch 级失败：连接拒绝 / DNS / 超时）时写入可检索审计事件，
 * 供 /settings 审计页与合规溯源使用（AGENTS.md §4.3 关键操作可溯源）。
 *
 * 设计约束：
 * - 动态 import @/lib/server/audit：不把 Prisma 拉入 client.ts 静态依赖图，
 *   保持 memory-adapter（纯逻辑层）→ client.ts 引用链轻量
 * - 60s 节流：故障风暴期间同一不可达事件只写一条审计（防刷爆 AuditLog）
 * - 失败静默：审计写入失败不得阻断降级主流程（writeAuditLog 内部已 try/catch，
 *   此处再兜底 .catch 防动态 import 本身失败）
 */

import { ADAPTER_CONFIG } from '../../config/adapter-config'
import { SYSTEM_WORKSPACE_ID } from '@/lib/server/system-workspace'

/** 审计 action（dotted lowercase，与 capability.health.degraded 等先例对齐） */
const HERMES_UNREACHABLE_AUDIT_ACTION = "hermes.remote.unreachable"

/** 节流窗口：窗口内重复不可达只写一条审计事件 */
const AUDIT_THROTTLE_MS = 60_000

let lastAuditAt = 0

/** 测试专用：重置节流窗口（保证演练断言确定性） */
export function resetUnreachableAuditThrottleForTest(): void {
  lastAuditAt = 0
}

/**
 * 上报 hermes 服务不可达（fetch 级失败）并写入审计事件（fire-and-forget，不抛出）。
 *
 * 仅 fetch 抛错时调用（服务不可达语义）；HTTP 非 2xx 表示服务可达但返回错误，
 * 不属于本事件范畴，由上层按既有异常语义处理。
 *
 * @param path - 失败的 API 路径（如 /memory/read）
 * @param err - fetch 抛出的原始错误（ECONNREFUSED / AbortSignal.timeout 超时等）
 */
export function reportHermesUnreachable(path: string, err: unknown): void {
  const now = Date.now()
  if (now - lastAuditAt < AUDIT_THROTTLE_MS) return
  lastAuditAt = now

  const errorMessage = err instanceof Error ? err.message : String(err)

  void (async () => {
    const { writeAuditLog } = await import("@/lib/server/audit")
    await writeAuditLog({
      actor: "system",
      action: HERMES_UNREACHABLE_AUDIT_ACTION,
      targetType: "service",
      targetId: "hermes",
      riskLevel: "medium",
      // workspaceId 为必填 FK 字段：系统级基础设施事件统一落在平台工作区（ws-system）
      workspaceId: SYSTEM_WORKSPACE_ID,
      triggeredBy: "system",
      detail:
        `Hermes API 不可达，本次调用已按降级协议返回 error + degradedTo（hermes.kernel.memory）：` +
        `POST ${path} — ${errorMessage}`,
      contextSnapshot: {
        path,
        baseUrl: ADAPTER_CONFIG.hermes.baseUrl,
        error: errorMessage,
        fallbackCapability: "hermes.kernel.memory",
      },
    })
  })().catch(() => {})
}
