/**
 * Session Manager — 浏览器会话生命周期管理
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 负责根据 BrowserSessionProfile 创建/销毁会话。
 * 默认实现通过依赖注入接收 BrowserSession 工厂，避免硬编码 playwright/patchright。
 */

import type { BrowserSessionProfile } from "@hermesclaw/event-contracts"
import type { BrowserSession, SessionManager } from "./types"

export interface SessionManagerDeps {
  /** 创建新会话的工厂函数 */
  createSession(profile: BrowserSessionProfile): Promise<BrowserSession>
  /** 销毁会话的工厂函数 */
  destroySession?(session: BrowserSession): Promise<void>
}

export function createSessionManager(deps: SessionManagerDeps): SessionManager {
  const activeSessions = new Map<string, BrowserSession>()

  return {
    async createSession(profile) {
      const session = await deps.createSession(profile)
      activeSessions.set(session.sessionId, session)
      return session
    },

    async releaseSession(session) {
      activeSessions.delete(session.sessionId)
      if (deps.destroySession) {
        await deps.destroySession(session)
      } else if (session.close) {
        await session.close()
      }
    },
  }
}
