/**
 * Proxy Router — 代理选择策略
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 仅负责为搜索任务选择代理 URL，不感知业务语义。
 */

import type { SearchTaskEnvelope } from "@hermesclaw/event-contracts"
import type { ProxyRouter } from "./types"

export interface ProxyRouterDeps {
  /** 可用代理池 */
  proxies?: string[]
  /** 自定义选择策略 */
  select?(task: SearchTaskEnvelope, proxies: string[]): string | undefined
}

export function createProxyRouter(deps: ProxyRouterDeps = {}): ProxyRouter {
  const proxies = deps.proxies ?? []
  let roundRobinIndex = 0

  return {
    selectProxy(task) {
      if (proxies.length === 0) return undefined
      if (deps.select) {
        return deps.select(task, proxies)
      }
      const proxy = proxies[roundRobinIndex % proxies.length]
      roundRobinIndex++
      return proxy
    },
  }
}
