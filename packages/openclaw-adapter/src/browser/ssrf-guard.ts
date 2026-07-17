/**
 * SSRF Guard — 服务端请求伪造防护（SEARCH-V3-#C2 L0 安全层）
 *
 * 三域归属：OpenClaw Execution Runtime（执行层安全护栏）
 *
 * 防护范围：
 * 1. localhost / 127.0.0.0/8 / ::1
 * 2. 私网 10.0.0.0/8 / 172.16.0.0/12 / 192.168.0.0/16
 * 3. 链路本地 169.254.0.0/16（含 AWS metadata 169.254.169.254）
 * 4. 元数据端点 169.254.169.254 / fd00:ec2::254
 * 5. 非 HTTP(S) 协议（file:// / ftp:// / gopher:// 等）
 * 6. 重定向到内网（检测 Location header）
 * 7. DNS rebinding（解析后校验 IP，不信任 hostname）— 通过 checkSsrfWithDns 实现
 *
 * 不侵入 Hermes 控制逻辑，仅在 OpenClaw 执行层拦截。
 */

import { promises as dnsPromises } from "node:dns"
import type { LookupAddress } from "node:dns"

/** SSRF 校验结果 */
export interface SsrfCheckResult {
  /** 是否通过校验（true=安全可访问，false=已拦截） */
  ok: boolean
  /** 拦截原因（ok=false 时提供） */
  reason?: string
  /** 解析后的 IP 地址（用于日志/审计，不暴露给前端） */
  resolvedIp?: string
}

/** 私网/保留 IP CIDr 范围 */
const PRIVATE_IP_RANGES: Array<{ name: string; test: (ip: string) => boolean }> = [
  // IPv4 loopback
  { name: "loopback-ipv4", test: (ip) => ip.startsWith("127.") },
  // IPv4 private 10.x.x.x
  { name: "private-10", test: (ip) => ip.startsWith("10.") },
  // IPv4 CGNAT 100.64.0.0/10 (RFC 6598 — 运营商级 NAT，常用于云元数据代理)
  { name: "cgnat-100-64", test: (ip) => {
    const parts = ip.split(".")
    return parts.length === 4 && parts[0] === "100" && Number(parts[1]) >= 64 && Number(parts[1]) <= 127
  }},
  // IPv4 private 172.16-31.x.x
  { name: "private-172", test: (ip) => {
    const parts = ip.split(".")
    return parts.length === 4 && parts[0] === "172" && Number(parts[1]) >= 16 && Number(parts[1]) <= 31
  }},
  // IPv4 private 192.168.x.x
  { name: "private-192", test: (ip) => ip.startsWith("192.168.") },
  // IPv4 link-local 169.254.x.x（含 AWS metadata）
  { name: "link-local", test: (ip) => ip.startsWith("169.254.") },
  // IPv4 multicast 224-239.x.x.x
  { name: "multicast", test: (ip) => {
    const parts = ip.split(".")
    return parts.length === 4 && Number(parts[0]) >= 224 && Number(parts[0]) <= 239
  }},
  // IPv4 benchmark 198.18.0.0/15
  { name: "benchmark", test: (ip) => {
    const parts = ip.split(".")
    return parts.length === 4 && parts[0] === "198" && (Number(parts[1]) === 18 || Number(parts[1]) === 19)
  }},
  // IPv6 loopback
  { name: "loopback-ipv6", test: (ip) => ip === "::1" },
  // IPv6 link-local fe80::/10
  { name: "link-local-ipv6", test: (ip) => ip.toLowerCase().startsWith("fe80:") },
  // IPv6 unique local fc00::/7
  { name: "ula-ipv6", test: (ip) => {
    const lower = ip.toLowerCase()
    return lower.startsWith("fc") || lower.startsWith("fd")
  }},
  // AWS metadata IPv6
  { name: "aws-metadata-ipv6", test: (ip) => ip.toLowerCase() === "fd00:ec2::254" },
]

/** 允许的协议白名单 */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"])

/** 被拦截的 hostname 黑名单（精确匹配） */
const BLOCKED_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.aws.internal",
])

/**
 * 校验 URL 是否安全可访问（SSRF 防护）。
 *
 * 此函数不执行 DNS 解析（在 Node.js 中需要 dns.lookup），
 * 而是校验 URL 结构 + hostname 字面值。
 * 实际 DNS 解析后的 IP 校验应在 fetch 层面通过自定义 lookup 实现。
 *
 * @param rawUrl 原始 URL 字符串
 * @returns SsrfCheckResult
 */
export function checkSsrf(rawUrl: string): SsrfCheckResult {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { ok: false, reason: "URL 为空" }
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, reason: "URL 格式无效" }
  }

  // 1. 协议白名单
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return { ok: false, reason: `协议 ${parsed.protocol} 不在白名单（仅允许 http/https）` }
  }

  const hostname = parsed.hostname.toLowerCase()

  // 2. 被 interceptor 拦截的 hostname
  if (BLOCKED_HOSTNAMES.has(hostname)) {
    return { ok: false, reason: `hostname ${hostname} 在黑名单中` }
  }

  // 3. 检查 hostname 是否是 IP 地址
  const ipMatch = hostname.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/) ||
    hostname.match(/^(\[?[0-9a-f:]+\]?)$/i)
  if (ipMatch) {
    const ip = hostname.replace(/^\[|\]$/g, "")
    const blocked = PRIVATE_IP_RANGES.find((r) => r.test(ip))
    if (blocked) {
      return { ok: false, reason: `IP ${ip} 在保留/私网范围 (${blocked.name})`, resolvedIp: ip }
    }
  }

  // 4. localhost 变体
  if (hostname === "localhost" || hostname === "localhost." || hostname.endsWith(".localhost")) {
    return { ok: false, reason: `hostname ${hostname} 指向 localhost` }
  }

  // 5. 检查 userinfo（防止 URL 注入）
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "URL 不允许包含 userinfo（username:password@）" }
  }

  // 6. 检查端口（阻止非标准端口的内网服务访问）
  const port = parsed.port
  if (port) {
    const portNum = Number(port)
    // 允许 80, 443, 8080, 8443, 3000, 4000 等常见 Web 端口
    const allowedPorts = new Set([80, 443, 8080, 8443, 3000, 4000, 5000, 8000, 9000])
    if (!allowedPorts.has(portNum)) {
      return { ok: false, reason: `端口 ${port} 不在允许列表中` }
    }
  }

  return { ok: true }
}

/**
 * 校验重定向目标 URL 是否安全（防重定向到内网）。
 *
 * 在 fetch 跟随重定向时，应检查 Location header 的目标 URL。
 * 如果重定向目标指向内网，应阻止跟随。
 *
 * @param redirectUrl 重定向目标 URL
 * @param originalUrl 原始请求 URL（用于日志）
 * @returns SsrfCheckResult
 */
export function checkRedirectSsrf(redirectUrl: string, originalUrl?: string): SsrfCheckResult {
  const result = checkSsrf(redirectUrl)
  if (!result.ok) {
    return {
      ...result,
      reason: `重定向到不安全目标: ${result.reason}（原始 URL: ${originalUrl ?? "(unknown)"}）`,
    }
  }
  return result
}

/**
 * 批量校验 URL 列表。
 * 返回第一个不通过的检查结果，或全部通过时返回 { ok: true }。
 */
export function checkSsrfBatch(urls: string[]): SsrfCheckResult {
  for (const url of urls) {
    const result = checkSsrf(url)
    if (!result.ok) return result
  }
  return { ok: true }
}

// ─── DNS 解析校验（防 DNS rebinding）─────────────────────────────────

/** 校验单个 IP 是否在私网/保留范围 */
function checkIpPrivate(ip: string): { private: boolean; rangeName?: string } {
  const blocked = PRIVATE_IP_RANGES.find((r) => r.test(ip))
  if (blocked) {
    return { private: true, rangeName: blocked.name }
  }
  return { private: false }
}

/**
 * 校验 URL 是否安全可访问，包含 DNS 解析后的 IP 校验（防 DNS rebinding）。
 *
 * 与 checkSsrf 的区别：本函数会调用 dns.lookup 解析 hostname，
 * 然后校验解析出的 IP 是否在私网/保留范围。
 *
 * DNS rebinding 攻击场景：攻击者控制的 DNS 服务器在 checkSsrf 校验 hostname
 * 时返回公网 IP，但在实际 fetch 时返回内网 IP。本函数通过在 fetch 前解析
 * 并校验 IP，确保 hostname 不会解析到内网。
 *
 * 注意：本函数不能完全防住 TOCTOU（time-of-check to time-of-use），
 * 完整防护需要在 fetch 层面通过自定义 lookup 实现。但对于大多数场景，
 * 本函数已提供足够的防护深度。
 *
 * @param rawUrl 原始 URL 字符串
 * @returns SsrfCheckResult（resolvedIp 字段包含解析后的 IP）
 */
export async function checkSsrfWithDns(rawUrl: string): Promise<SsrfCheckResult> {
  // 先做字面值校验
  const literalCheck = checkSsrf(rawUrl)
  if (!literalCheck.ok) {
    return literalCheck
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return { ok: false, reason: "URL 格式无效" }
  }

  const hostname = parsed.hostname.toLowerCase()
    .replace(/^\[|\]$/g, "") // 去除 IPv6 方括号

  // 如果 hostname 已是 IP 字面值，checkSsrf 已校验过，直接返回
  const isIpLiteral = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.test(hostname) ||
    /^[0-9a-f:]+$/i.test(hostname)
  if (isIpLiteral) {
    return { ok: true, resolvedIp: hostname }
  }

  // DNS 解析（使用 dns.promises.lookup，返回 LookupAddress[]）
  let resolvedAddresses: LookupAddress[]
  try {
    resolvedAddresses = await dnsPromises.lookup(hostname, { all: true, family: 0 })
  } catch (err) {
    return {
      ok: false,
      reason: `DNS 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    }
  }

  if (resolvedAddresses.length === 0) {
    return { ok: false, reason: "DNS 解析返回空地址" }
  }

  // 校验所有解析结果，任意一个指向内网即拒绝
  for (const addr of resolvedAddresses) {
    const ipCheck = checkIpPrivate(addr.address)
    if (ipCheck.private) {
      return {
        ok: false,
        reason: `DNS 解析 ${hostname} → ${addr.address} 在保留/私网范围 (${ipCheck.rangeName})`,
        resolvedIp: addr.address,
      }
    }
  }

  return { ok: true, resolvedIp: resolvedAddresses[0]?.address }
}

// ─── 带 SSRF 防护的 fetch 高阶函数 ────────────────────────────────

/** fetchWithSsrfGuard 的配置选项 */
export interface FetchWithSsrfGuardOptions extends RequestInit {
  /** 最大重定向跟随次数（默认 5） */
  maxRedirects?: number
  /** 请求超时毫秒（默认 10000） */
  timeoutMs?: number
}

/** fetchWithSsrfGuard 的失败结果 */
export interface FetchSsrfFailure {
  ok: false
  /** 结构化失败原因，用于审计与日志（非用户可见） */
  failureReason:
    | "ssrf_blocked"
    | "dns_resolution_failed"
    | "redirect_loop"
    | "redirect_limit_exceeded"
    | "fetch_error"
    | "timeout"
  /** 人类可读的详细原因（用于审计日志） */
  detail: string
  /** 最终访问的 URL（用于审计） */
  finalUrl?: string
  /** 解析到的 IP（若执行了 DNS 解析） */
  resolvedIp?: string
}

/** fetchWithSsrfGuard 的成功结果 */
export interface FetchSsrfSuccess {
  ok: true
  response: Response
  /** 最终访问的 URL（可能经过重定向） */
  finalUrl: string
  /** 解析到的 IP（用于审计） */
  resolvedIp?: string
  /** 跟随的重定向次数 */
  redirectCount: number
}

/**
 * 带 SSRF 防护的 fetch 高阶函数。
 *
 * 防护链路（逐跳校验）：
 * 1. 初始 URL 字面值校验（checkSsrf）
 * 2. 初始 URL DNS 解析后的 IP 校验（checkSsrfWithDns，防 DNS rebinding）
 * 3. fetch with redirect: "manual"，禁用自动跟随
 * 4. 读取 Location header，对重定向目标重复步骤 1+2
 * 5. 最多跟随 maxRedirects 次（默认 5）
 *
 * 任一环节失败立即返回 FetchSsrfFailure，不执行 fetch。
 *
 * 三域归属：OpenClaw 执行安全边界。Hermes 与前端通过此函数访问外部 URL。
 *
 * @param rawUrl 原始 URL
 * @param options fetch 配置 + SSRF 专属选项
 * @returns FetchSsrfSuccess | FetchSsrfFailure
 */
export async function fetchWithSsrfGuard(
  rawUrl: string,
  options: FetchWithSsrfGuardOptions = {},
): Promise<FetchSsrfSuccess | FetchSsrfFailure> {
  const { maxRedirects = 5, timeoutMs = 10_000, ...fetchInit } = options

  let currentUrl = rawUrl
  let redirectCount = 0
  let resolvedIp: string | undefined
  const visitedUrls = new Set<string>()

  while (redirectCount <= maxRedirects) {
    // 循环检测
    if (visitedUrls.has(currentUrl)) {
      return {
        ok: false,
        failureReason: "redirect_loop",
        detail: `检测到重定向循环: ${currentUrl}`,
        finalUrl: currentUrl,
      }
    }
    visitedUrls.add(currentUrl)

    // Step 1+2: 字面值校验 + DNS 解析校验
    const ssrfCheck = await checkSsrfWithDns(currentUrl)
    if (!ssrfCheck.ok) {
      return {
        ok: false,
        failureReason: "ssrf_blocked",
        detail: ssrfCheck.reason ?? "SSRF 校验失败",
        finalUrl: currentUrl,
        resolvedIp: ssrfCheck.resolvedIp,
      }
    }
    if (ssrfCheck.resolvedIp) {
      resolvedIp = ssrfCheck.resolvedIp
    }

    // Step 3: 执行 fetch（手动处理重定向）
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)

    let res: Response
    try {
      res = await fetch(currentUrl, {
        ...fetchInit,
        signal: controller.signal,
        redirect: "manual",
      })
    } catch (err) {
      clearTimeout(timeout)
      const isTimeout = err instanceof Error && err.name === "AbortError"
      return {
        ok: false,
        failureReason: isTimeout ? "timeout" : "fetch_error",
        detail: `${isTimeout ? "请求超时" : "fetch 失败"}: ${err instanceof Error ? err.message : String(err)}`,
        finalUrl: currentUrl,
        resolvedIp,
      }
    }
    clearTimeout(timeout)

    // Step 4: 处理重定向
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location")
      if (!location) {
        // 3xx 但无 Location，视为最终响应
        return {
          ok: true,
          response: res,
          finalUrl: currentUrl,
          resolvedIp,
          redirectCount,
        }
      }
      try {
        const redirectUrl = new URL(location, currentUrl).href
        redirectCount++
        currentUrl = redirectUrl
        continue
      } catch {
        return {
          ok: false,
          failureReason: "fetch_error",
          detail: `重定向 URL 构造失败: ${location}`,
          finalUrl: currentUrl,
          resolvedIp,
        }
      }
    }

    // 非重定向响应，返回最终结果
    return {
      ok: true,
      response: res,
      finalUrl: currentUrl,
      resolvedIp,
      redirectCount,
    }
  }

  return {
    ok: false,
    failureReason: "redirect_limit_exceeded",
    detail: `重定向次数超限 (${maxRedirects})`,
    finalUrl: currentUrl,
    resolvedIp,
  }
}
