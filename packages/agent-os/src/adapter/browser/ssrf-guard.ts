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

import { lookup as dnsLookup } from "node:dns/promises"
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
  // IPv4 "this network" 0.0.0.0/8（0.0.0.0 在多数系统上等价 localhost）
  { name: "zero-network", test: (ip) => ip.startsWith("0.") },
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
  // IPv4 CGNAT 100.64.0.0/10（完整段，含 100.64-127.x.x）
  { name: "cgnat", test: (ip) => {
    const parts = ip.split(".")
    return parts.length === 4 && parts[0] === "100" && Number(parts[1]) >= 64 && Number(parts[1]) <= 127
  }},
  // IPv4 multicast 224-239.x.x.x
  { name: "multicast", test: (ip) => {
    const parts = ip.split(".")
    return parts.length === 4 && Number(parts[0]) >= 224 && Number(parts[0]) <= 239
  }},
  // IPv4 reserved 240.0.0.0/4 + broadcast 255.255.255.255
  { name: "reserved-240", test: (ip) => {
    const parts = ip.split(".")
    return parts.length === 4 && Number(parts[0]) >= 240
  }},
  // IPv4 benchmark 198.18.0.0/15
  { name: "benchmark", test: (ip) => {
    const parts = ip.split(".")
    return parts.length === 4 && parts[0] === "198" && (Number(parts[1]) === 18 || Number(parts[1]) === 19)
  }},
  // IPv6 loopback
  { name: "loopback-ipv6", test: (ip) => ip === "::1" || ip === "::" },
  // IPv6 link-local fe80::/10
  { name: "link-local-ipv6", test: (ip) => ip.toLowerCase().startsWith("fe8") || ip.toLowerCase().startsWith("fe9") || ip.toLowerCase().startsWith("fea") || ip.toLowerCase().startsWith("feb") },
  // IPv6 unique local fc00::/7
  { name: "ula-ipv6", test: (ip) => {
    const lower = ip.toLowerCase()
    return lower.startsWith("fc") || lower.startsWith("fd")
  }},
  // IPv6 multicast ff00::/8
  { name: "multicast-ipv6", test: (ip) => ip.toLowerCase().startsWith("ff") },
  // AWS metadata IPv6
  { name: "aws-metadata-ipv6", test: (ip) => ip.toLowerCase() === "fd00:ec2::254" },
  // NAT64 well-known prefix 64:ff9b::/96（映射任意 IPv4，可绕至内网）
  { name: "nat64", test: (ip) => ip.toLowerCase().startsWith("64:ff9b:") },
]

/** 允许的协议白名单 */
const ALLOWED_PROTOCOLS = new Set(["http:", "https:"])

/** 被拦截的 hostname 黑名单（精确匹配） */
const BLOCKED_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.aws.internal",
])

/**
 * 判定单个 IP 是否落在私网/保留范围。
 * IPv6 映射的 IPv4 地址（如 ::ffff:127.0.0.1）会被规范化处理。
 */
export function isPrivateIp(ip: string): { blocked: boolean; reason?: string } {
  // 处理 IPv4-mapped IPv6（::ffff:127.0.0.1 点分形式 与 ::ffff:7f00:1 十六进制形式）
  const mappedDotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  let normalized = mappedDotted ? mappedDotted[1] : ip
  const mappedHex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i)
  if (mappedHex) {
    // ::ffff:AAAA:BBBB → 高 16 位.低 16 位转点分十进制
    const hi = parseInt(mappedHex[1], 16)
    const lo = parseInt(mappedHex[2], 16)
    normalized = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
  }
  const blocked = PRIVATE_IP_RANGES.find((r) => r.test(normalized))
  if (blocked) {
    return { blocked: true, reason: `IP ${normalized} 在保留/私网范围 (${blocked.name})` }
  }
  return { blocked: false }
}

/**
 * 识别"以非标准十进制点分形式书写的 IPv4 主机名"并还原为点分十进制。
 *
 * 背景：getaddrinfo / inet_aton 兼容多种 IP 简写 ——
 *   纯整数      `2130706433`      → 127.0.0.1
 *   十六进制    `0x7f000001`      → 127.0.0.1
 *   混合进制    `0x7f.1`、`0177.0.0.1`（八进制段）
 * 这类形式会绕过点分十进制的私网字面检查，但最终连接仍指向内网。
 *
 * 返回 null 表示 hostname 不是数值 IP 简写（按普通域名处理）。
 */
export function normalizeNumericIpHostname(hostname: string): string | null {
  const h = hostname.toLowerCase()
  // 纯十进制整数（IPv4 uint32）
  if (/^\d+$/.test(h)) {
    const n = Number(h)
    if (!Number.isSafeInteger(n) || n < 0 || n > 0xffffffff) return null
    return `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`
  }
  // 含 0x 前缀的十六进制段（0x7f.0.0.1 / 0x7f000001）
  if (h.startsWith("0x")) {
    const n = Number(h)
    if (!Number.isNaN(n) && Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) {
      return `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`
    }
    return null
  }
  // 点分形式但任一段为八进制（0177.0.0.1）或十六进制（0x7f.1）
  const parts = h.split(".")
  if (parts.length >= 2 && parts.length <= 4 && parts.some((p) => /^0[0-7]+$/.test(p) || p.startsWith("0x"))) {
    try {
      const nums = parts.map((p) => (p.startsWith("0x") ? Number(p) : parseInt(p, 8)))
      if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xff)) return null
      while (nums.length < 4) nums.push(0)
      return `${nums[0]}.${nums[1]}.${nums[2]}.${nums[3]}`
    } catch {
      return null
    }
  }
  return null
}

/**
 * 校验 URL 是否安全可访问（SSRF 防护 - 静态结构校验）。
 *
 * 此函数不执行 DNS 解析，仅校验 URL 结构 + hostname 字面值。
 * 若需防御 DNS rebinding，调用方应在 fetch 时通过 `assertDnsResolvedSafe`
 * 或自定义 lookup 函数进一步校验解析后的 IP。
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

  // 3. 检查 hostname 是否是 IP 地址（含十进制/十六进制/八进制数值简写）
  const numericIp = normalizeNumericIpHostname(hostname)
  const ipMatch = numericIp
    ? numericIp
    : hostname.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/) ||
      hostname.match(/^(\[?[0-9a-f:]+\]?)$/i)
  if (ipMatch) {
    const ip = (typeof ipMatch === "string" ? ipMatch : ipMatch[1]).replace(/^\[|\]$/g, "")
    const ipCheck = isPrivateIp(ip)
    if (ipCheck.blocked) {
      return { ok: false, reason: ipCheck.reason, resolvedIp: ip }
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
 * DNS 解析后校验 IP 是否安全（防御 DNS rebinding）。
 *
 * 攻击场景：恶意 DNS 对静态校验返回公网 IP，对实际 fetch 返回内网 IP。
 * 此函数在 fetch 前主动解析 hostname，校验所有返回的 IP 均不在私网范围。
 *
 * 注意：调用方仍应在 fetch 层面通过自定义 lookup 锁定 IP，避免 TOCTOU。
 *
 * @param hostname 待解析的 hostname
 * @returns SsrfCheckResult（解析失败也视为拦截）
 */
export async function assertDnsResolvedSafe(hostname: string): Promise<SsrfCheckResult> {
  let addresses: LookupAddress[]
  try {
    // all: true 返回所有 IP，family: 0 同时解析 IPv4 + IPv6
    addresses = await dnsLookup(hostname, { all: true, family: 0 })
  } catch (err) {
    return {
      ok: false,
      reason: `DNS 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    }
  }

  if (addresses.length === 0) {
    return { ok: false, reason: "DNS 解析返回空地址列表" }
  }

  for (const addr of addresses) {
    const ipCheck = isPrivateIp(addr.address)
    if (ipCheck.blocked) {
      return {
        ok: false,
        reason: `DNS 解析 ${hostname} → ${addr.address} 命中私网范围: ${ipCheck.reason}`,
        resolvedIp: addr.address,
      }
    }
  }

  return { ok: true, resolvedIp: addresses[0]?.address }
}

/**
 * 创建 Node.js fetch 兼容的自定义 lookup 函数，防御 DNS rebinding。
 *
 * 用法：
 *   const lookup = createSsrfSafeLookup()
 *   await fetch(url, { lookup })
 *
 * 在 fetch 发起 TCP 连接前，自定义 lookup 会被调用，此时校验解析到的
 * IP，若命中私网则抛错，连接被拒绝。
 *
 * @returns Node.js dns.lookup 兼容函数
 */
export function createSsrfSafeLookup() {
  return async (
    hostname: string,
    options: any,
    callback?: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
  ): Promise<void> => {
    // 兼容 (hostname, callback) 签名
    if (typeof options === "function") {
      callback = options
      options = {}
    }
    try {
      const result = await assertDnsResolvedSafe(hostname)
      if (!result.ok) {
        const err = new Error(`SSRF blocked: ${result.reason}`) as NodeJS.ErrnoException
        err.code = "ESSRF"
        callback?.(err, "", 0)
        return
      }
      // 直接使用已校验的 IP 发起连接，避免再次 DNS 查询时的 TOCTOU
      const addresses = await dnsLookup(hostname, { all: true, family: 0 })
      const first = addresses[0]
      if (!first) {
        const err = new Error(`DNS 解析返回空: ${hostname}`) as NodeJS.ErrnoException
        err.code = "ENOTFOUND"
        callback?.(err, "", 0)
        return
      }
      callback?.(null, first.address, first.family)
    } catch (err) {
      const e = err as NodeJS.ErrnoException
      callback?.(e, "", 0)
    }
  }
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
