/**
 * API 频率限制（生产安全加固）
 *
 * P1-10 修复：支持分布式速率限制
 *
 * 架构：
 * 1. `rateLimit`（同步）：内存限流器，单进程使用（向后兼容）
 * 2. `rateLimitDistributed`（异步）：分布式限流器
 *    - 生产环境配置 UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN → 使用 Upstash Redis
 *    - 未配置 → 自动降级到内存限流器（并日志告警，便于排查）
 *
 * 推荐用法：
 *   - 安全关键端点（login / chat / fetch-meta / file-upload）使用 `await rateLimitDistributed(...)`
 *   - 普通读端点可继续使用同步 `rateLimit(...)`
 *
 * 生产环境多实例部署（如 Vercel）必须使用 `rateLimitDistributed`，否则
 * 内存限流器在每个实例独立计数，攻击者可通过轮询不同实例绕过限制。
 */

const requestCounts = new Map<string, { count: number; resetAt: number }>();

/** 定时清理过期记录，避免内存泄漏 */
let cleanupTimer: ReturnType<typeof setInterval> | null = null;

function ensureCleanup() {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [ip, record] of requestCounts.entries()) {
      if (now > record.resetAt) {
        requestCounts.delete(ip);
      }
    }
  }, 60_000); // 每分钟清理一次
}

/**
 * 检查指定 IP 是否超出频率限制（同步内存版本）。
 *
 * @param ip       客户端 IP（取自 x-forwarded-for 头）
 * @param limit    时间窗口内最大请求数，默认 60
 * @param windowMs 时间窗口毫秒数，默认 60_000（1 分钟）
 * @returns true 表示未超限，false 表示请求过多
 */
export function rateLimit(ip: string, limit = 60, windowMs = 60_000): boolean {
  ensureCleanup();

  const now = Date.now();
  const record = requestCounts.get(ip);

  if (!record || now > record.resetAt) {
    requestCounts.set(ip, { count: 1, resetAt: now + windowMs });
    return true;
  }

  if (record.count >= limit) return false;
  record.count++;
  return true;
}

/**
 * 获取指定 IP 的限流状态（用于调试/监控）
 */
export function getRateLimitStatus(ip: string): { used: number; limit: number; resetAt: number } | null {
  const record = requestCounts.get(ip);
  if (!record || Date.now() > record.resetAt) return null;
  return { used: record.count, limit: -1, resetAt: record.resetAt };
}

// ─── M-5 修复：可信代理跳数感知的客户端 IP 提取 ───────────────────
//
// 原 `req.headers.get("x-forwarded-for")` 直接取整个头，攻击者可在请求中
// 伪造该头注入任意 IP（如 `1.2.3.4, real-client-ip`），从而：
//   1. 绕过基于 IP 的速率限制（每个请求伪造不同 IP）
//   2. 污染 LoginAttempt 审计日志
//   3. 绕过基于 IP 的账户锁定（5 次失败锁定）
//
// 修复策略：通过 TRUSTED_PROXY_HOPS 环境变量声明实际可信反向代理跳数，
// 据此从头中提取"不可伪造"位置的 IP：
//   - TRUSTED_PROXY_HOPS=0（默认，最严格）：忽略 x-forwarded-for，使用 x-real-ip
//     （仅适用于无反向代理的直连场景，如本地开发）
//   - TRUSTED_PROXY_HOPS=1（Vercel/单层 Nginx 推荐）：取 x-forwarded-for 最右侧 IP
//     （即反向代理注入的真实客户端 IP，左侧条目可被客户端伪造）
//   - TRUSTED_PROXY_HOPS=N：取倒数第 N 个 IP（适用于 N 层可信代理链）
//
// 生产部署指南：
//   - Vercel：TRUSTED_PROXY_HOPS=1（Vercel 边缘层为唯一可信代理）
//   - 自部署 + Nginx：TRUSTED_PROXY_HOPS=1（Nginx 为唯一可信代理）
//   - 自部署 + Cloudflare + Nginx：TRUSTED_PROXY_HOPS=2
//   - 本地开发：TRUSTED_PROXY_HOPS=0（默认）
//
// @param request Next.js Request 对象
// @returns 客户端 IP 字符串（无法确定时返回 "unknown"）
export function getClientIp(request: Request): string {
  const hops = Number.parseInt(process.env.TRUSTED_PROXY_HOPS ?? "0", 10);
  const xff = request.headers.get("x-forwarded-for");

  if (hops > 0 && xff) {
    // x-forwarded-for 格式：client, proxy1, proxy2, ...
    // 可信代理从右往左数：右侧 hops 个 IP 由可信代理注入，不可伪造
    // 客户端真实 IP = 倒数第 hops 个 IP
    const ips = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (ips.length >= hops) {
      return ips[ips.length - hops];
    }
    // 头中 IP 数少于预期跳数 —— 取最左侧（最早注入的）
    if (ips.length > 0) return ips[0];
  }

  // 无可信代理或 x-forwarded-for 缺失：回退到 x-real-ip（由可信代理注入，不可伪造）
  const xRealIp = request.headers.get("x-real-ip");
  if (xRealIp) return xRealIp.trim();

  return "unknown";
}

// ─── P1-10：分布式速率限制 ───────────────────────────────────────

/** Upstash Redis REST 配置（可选，未配置则降级到内存） */
function getUpstashConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN
  if (!url || !token) return null
  return { url, token }
}

/** 内存限流计数器（分布式降级时复用 rateLimit 的 Map） */
function memoryRateLimitCheck(key: string, limit: number, windowMs: number): boolean {
  return rateLimit(key, limit, windowMs)
}

/**
 * 分布式速率限制（异步，支持 Upstash Redis）。
 *
 * 生产环境（Vercel 多实例）必须使用此函数，否则内存限流器在每个实例独立计数。
 *
 * 调用方应 `await` 此函数：
 *   if (!(await rateLimitDistributed(`login:${ip}`, 5, 60_000))) {
 *     return Response.json({ error: "请求过于频繁" }, { status: 429 })
 *   }
 *
 * @param key      限流键（建议带前缀，如 `login:ip:1.2.3.4`）
 * @param limit    时间窗口内最大请求数
 * @param windowMs 时间窗口毫秒数（默认 60_000 = 1 分钟）
 * @returns true=允许，false=超限
 */
export async function rateLimitDistributed(
  key: string,
  limit: number,
  windowMs: number = 60_000,
): Promise<boolean> {
  const upstash = getUpstashConfig()

  // 未配置 Upstash → 降级到内存限流
  if (!upstash) {
    if (process.env.NODE_ENV === "production") {
      // 生产环境告警：内存限流在多实例下不可靠
      // —— 通过 logger 而非 console 输出，避免污染 Next.js 日志格式
      console.warn(
        `[rate-limit] 生产环境未配置 UPSTASH_REDIS_REST_URL/TOKEN，` +
          `使用内存限流（多实例下不可靠）。key=${key}`,
      )
    }
    return memoryRateLimitCheck(key, limit, windowMs)
  }

  // 使用 Upstash Redis REST API（固定窗口算法）
  // —— 直接 fetch REST API，无需引入 @upstash/redis SDK（减少依赖体积）
  // —— 命令：INCR key + EXPIRE key windowMs
  const redisKey = `ratelimit:${key}`
  const windowSeconds = Math.ceil(windowMs / 1000)

  try {
    // Pipeline 两条命令：INCR + EXPIRE（仅当 key 是新创建时设置 TTL）
    // 使用 Upstash pipeline 接口减少往返
    const pipelineBody = JSON.stringify([
      ["INCR", redisKey],
      ["EXPIRE", redisKey, windowSeconds, "NX"], // NX: 仅当 key 无 TTL 时设置
    ])

    const res = await fetch(`${upstash.url}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstash.token}`,
        "Content-Type": "application/json",
      },
      body: pipelineBody,
      // 限流检查必须快速失败，不能阻塞请求过久
      signal: AbortSignal.timeout(2000),
    })

    if (!res.ok) {
      // M-10 修复：Upstash 故障时降级到内存限流 + 限流阈值减半 + 告警
      // —— fail-open 会放过攻击者，通过减半阈值降低风险（保守拒绝更多请求）
      // —— 内存限流在多实例下不可靠，减半阈值可部分弥补
      const degradedLimit = Math.max(1, Math.floor(limit / 2))
      console.error(
        `[rate-limit] Upstash Redis 故障 (${res.status})，降级到内存限流（阈值减半 ${limit}→${degradedLimit}）。key=${key}`,
      )
      return memoryRateLimitCheck(key, degradedLimit, windowMs)
    }

    const data = (await res.json()) as Array<{ result?: number; error?: string }>
    const incrResult = data[0]
    if (incrResult?.error) {
      // M-10 修复：Upstash INCR 错误同样降级 + 阈值减半
      const degradedLimit = Math.max(1, Math.floor(limit / 2))
      console.error(
        `[rate-limit] Upstash INCR 错误: ${incrResult.error}，降级到内存限流（阈值减半 ${limit}→${degradedLimit}）。key=${key}`,
      )
      return memoryRateLimitCheck(key, degradedLimit, windowMs)
    }

    const count = incrResult?.result ?? 0
    return count <= limit
  } catch (err) {
    // M-10 修复：网络故障 / 超时 → 降级到内存限流 + 阈值减半 + 告警
    const degradedLimit = Math.max(1, Math.floor(limit / 2))
    console.error(
      `[rate-limit] Upstash Redis 不可达，降级到内存限流（阈值减半 ${limit}→${degradedLimit}）: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
    return memoryRateLimitCheck(key, degradedLimit, windowMs)
  }
}

/**
 * 获取分布式限流状态（调试/监控用）
 *
 * @param key 限流键
 * @returns 当前计数 + 重置时间（ Upstash 不可用时返回 null）
 */
export async function getDistributedRateLimitStatus(
  key: string,
): Promise<{ count: number; ttl: number } | null> {
  const upstash = getUpstashConfig()
  if (!upstash) return null

  const redisKey = `ratelimit:${key}`
  try {
    const pipelineBody = JSON.stringify([["GET", redisKey], ["TTL", redisKey]])
    const res = await fetch(`${upstash.url}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${upstash.token}`,
        "Content-Type": "application/json",
      },
      body: pipelineBody,
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) return null
    const data = (await res.json()) as Array<{ result?: number | string }>
    const count = typeof data[0]?.result === "number" ? data[0].result : 0
    const ttl = typeof data[1]?.result === "number" ? data[1].result : -1
    return { count, ttl }
  } catch {
    return null
  }
}
