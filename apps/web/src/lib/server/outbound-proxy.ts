/**
 * 出站代理调度 —— 被墙海外 API 的统一 fetch 出口
 *
 * 惯例来源：github-connector.ts 的 OUTBOUND_PROXY + undici ProxyAgent 模式
 * （阿里云/腾讯云大陆主机访问境外 API 的既有解法）。
 *
 * Node 原生 fetch（undici 全局实例）不读取代理环境变量：中国大陆部署时
 * api.telegram.org / discord.com 的出站会静默超时，必须显式走
 * OUTBOUND_PROXY（HTTP 代理）转发；飞书/企微等境内 API 保持直连，
 * 避免代理成为不必要的可用性依赖。
 *
 * @module server/outbound-proxy
 */

/** 境外被墙 API 主机后缀（命中才走代理；新增被墙依赖时在此登记） */
const PROXIED_HOST_SUFFIXES = [
  "api.telegram.org",
  "discord.com",
  "discordapp.com",
] as const

export function shouldUseOutboundProxy(url: string): boolean {
  const proxy = process.env.OUTBOUND_PROXY?.trim()
  if (!proxy) return false
  try {
    const host = new URL(url).hostname
    return PROXIED_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    )
  } catch {
    return false
  }
}

/** 同 fetch 签名；命中代理主机时经 OUTBOUND_PROXY 转发，否则直连 */
export async function fetchExternal(
  url: string,
  init?: RequestInit
): Promise<Response> {
  if (!shouldUseOutboundProxy(url)) {
    return fetch(url, init)
  }
  const outboundProxy = process.env.OUTBOUND_PROXY!.trim()
  // 动态 import（可被测试拦截；运行时与 require("undici") 同源）
  const undici = (await import("undici")) as unknown as {
    ProxyAgent: new (opts: { uri: string }) => unknown
    fetch: (url: string, init?: Record<string, unknown>) => Promise<Response>
  }
  return undici.fetch(url, {
    ...init,
    dispatcher: new undici.ProxyAgent({ uri: outboundProxy }),
  })
}
