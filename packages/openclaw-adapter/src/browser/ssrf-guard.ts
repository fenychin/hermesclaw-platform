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
 * 7. DNS rebinding（解析后校验 IP，不信任 hostname）
 *
 * 不侵入 Hermes 控制逻辑，仅在 OpenClaw 执行层拦截。
 */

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
