/**
 * Browser Session 进程内 registry —— 唯一实现
 *
 * 2026-09-10 收敛原因：
 *   `globalThis.__browserSessionRegistry` 此前在 6 个文件里各自声明了一份
 *   SessionHandle 类型（session 路由 / DELETE 路由 / stop 路由 / preview 路由 /
 *   ai-bridge / reaper），字段集合互不相符。TS 对同一 globalThis 变量的多次
 *   `declare global` 要求类型完全一致，于是每新增一个字段就会触发
 *   TS2403 / TS2719 冲突，且不同路由读到的句柄形状不同 —— 是真实的故障源
 *   （例如 DELETE 路由读不到 stopCookieCheckpoint）。
 *
 * 现在所有调用方统一从这里 import，registry 与句柄类型只有一份定义。
 *
 * 注意：registry 是**进程内**状态（globalThis 单例，避免 dev hot reload 重建丢失）：
 *   - 容器重启 / 蓝绿切流 / 多 worker 场景下可能读不到句柄；
 *   - 因此调用方必须把"读不到句柄"当作正常分支处理，而不是异常。
 *   - Cookie 的可靠持久化由 cookie-checkpoint 的周期 checkpoint 兜底。
 *
 * 三域边界（CLAUDE.md §3.2）：apps/web 集成层。
 */

import type { BrowserSession } from "@orrix/agent-os/adapter/browser"

/** 进程内保存的浏览器会话句柄 */
export interface BrowserSessionHandle {
  sessionId: string
  workspaceId: string
  userId: string
  /** BrowserProfile.id（Prisma 主键） */
  profileId: string
  /** 底层浏览器实例（img 模式为 Playwright Browser；VNC/screencast 为 null） */
  browser: unknown
  browserSession: BrowserSession
  createdAt: number
  /** 周期性 Cookie checkpoint 的停止函数（会话关闭时必须调用） */
  stopCookieCheckpoint?: () => void
}

declare global {
  var __browserSessionRegistry: Map<string, BrowserSessionHandle> | undefined
}

/** 获取（必要时初始化）进程内 session registry。 */
export function getSessionRegistry(): Map<string, BrowserSessionHandle> {
  if (!globalThis.__browserSessionRegistry) {
    globalThis.__browserSessionRegistry = new Map<string, BrowserSessionHandle>()
  }
  return globalThis.__browserSessionRegistry
}
