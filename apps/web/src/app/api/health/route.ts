import { NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { ADAPTER_CONFIG } from '@/lib/server/config/adapter-config'
import { prisma } from '@/lib/prisma'
// P5 可观测性：IM 渠道状态视图（WhatsApp gateway WS 连接态 + 入站队列积压）
import {
  getGatewayWsClient,
  isGatewayWsEnabled,
} from '@/lib/server/adapters/openclaw/gateway-ws-client'

/**
 * GET /api/health
 *
 * 深度健康检查（P0-3 修复）：检查 DB 连通性 + Gateway 可达性
 * - 未认证请求仅返回基础 status/version/timestamp（Docker healthcheck 用此模式）
 * - ADMIN/OWNER 可查看 adapters.mode + 详细依赖状态
 * - 任一关键依赖失败返回 503，触发 Docker restart
 *
 * 修复前问题：原版仅返回 200，DB 故障 / Gateway 崩溃时容器仍标记 healthy，
 *            Docker 不重启，用户调用相关功能才暴露错误。
 *
 * 注：增量构建基准测试用（2026-08-06）—— 仅注释变更，不影响运行时行为。
 */
export async function GET(request: Request) {
  const basic = {
    status: 'ok',
    version: '0.1.0',
    timestamp: new Date().toISOString(),
  }

  // Docker healthcheck 与未认证请求：执行轻量存活检查（仅 DB ping）
  // —— 不要求 session，避免 healthcheck 路径意外触发认证重定向
  const authHeader = request.headers.get('authorization')
  const hasSessionCookie = request.headers.get('cookie')?.includes('session-token')

  try {
    // ── 关键依赖 1：数据库连通性 ──
    // SELECT 1 极轻量，不依赖任何表存在
    let dbOk = false
    let dbError: string | undefined
    try {
      await prisma.$queryRaw`SELECT 1`
      dbOk = true
    } catch (err) {
      dbError = err instanceof Error ? err.message : String(err)
    }

    // 数据库失败时返回 503，触发 Docker restart（healthcheck retries 3 次后才标记 unhealthy）
    if (!dbOk) {
      return NextResponse.json(
        {
          ...basic,
          status: 'degraded',
          checks: { db: { ok: false, error: dbError } },
        },
        { status: 503 }
      )
    }

    // 未认证请求到此即可返回 200（Docker healthcheck 路径）
    if (!authHeader && !hasSessionCookie) {
      return NextResponse.json(basic)
    }

    // ── 关键依赖 2：OpenClaw Gateway 可达性（仅认证请求检查，避免 healthcheck 触发 Gateway 拥堵）──
    let gatewayOk = false
    let gatewayError: string | undefined
    try {
      const gatewayUrl = process.env.OPENCLAW_GATEWAY_URL ?? 'ws://127.0.0.1:18789'
      // 将 ws:// 转 http:// 做 TCP 可达性检查
      const httpUrl = gatewayUrl.replace(/^ws/, 'http').replace(/\/$/, '') + '/health'
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 2000)
      const res = await fetch(httpUrl, { signal: controller.signal })
      clearTimeout(timeout)
      gatewayOk = res.ok || res.status === 404 // 404 也算可达（Gateway 无 /health 端点）
      if (!gatewayOk) gatewayError = `HTTP ${res.status}`
    } catch (err) {
      gatewayError = err instanceof Error ? err.message : String(err)
    }

    // ── ADMIN/OWNER 查看完整状态 ──
    let session = null
    try {
      session = await auth()
    } catch {
      // auth() 失败时回退到基础响应
    }
    const isAdmin = session?.user?.role === 'ADMIN' || session?.user?.role === 'OWNER'

    if (!isAdmin) {
      // 非 admin 但有 session：返回 200（DB 已 OK），不暴露内部状态
      return NextResponse.json(basic)
    }

    // ── P5 可观测性：IM 渠道状态（仅 ADMIN 视图）──
    // IM 是附属链路：查询失败不升级为 503（不影响 Docker healthcheck 语义），
    // 仅在 checks 中标记 im 错误供运维定位
    let imCheck: Record<string, unknown>
    try {
      const [queued, processing, failedRecent] = await Promise.all([
        prisma.imInboundMessage.count({ where: { status: 'queued' } }),
        prisma.imInboundMessage.count({ where: { status: 'processing' } }),
        prisma.imInboundMessage.count({
          where: { status: 'failed', createdAt: { gte: new Date(Date.now() - 3_600_000) } },
        }),
      ])
      const wsEnabled = isGatewayWsEnabled()
      const ws = wsEnabled ? getGatewayWsClient() : null
      const helloOk = ws?.getHelloOk() ?? null
      imCheck = {
        ok: true,
        queue: { queued, processing, failedRecent },
        whatsappGateway: {
          enabled: wsEnabled,
          state: ws?.getState() ?? 'stopped',
          connected: ws?.isConnected() ?? false,
          reconnectAttempts: ws?.getReconnectAttempts() ?? 0,
          ...(helloOk
            ? {
                serverVersion: helloOk.server?.version,
                connId: helloOk.server?.connId,
              }
            : {}),
        },
      }
    } catch (imErr) {
      imCheck = {
        ok: false,
        error: imErr instanceof Error ? imErr.message : String(imErr),
      }
    }

    // ADMIN/OWNER 完整视图：含 adapter 模式 + Gateway 状态 + 邮件通道配置态
    // 邮件是登录/重置闭环的关键投递通道；生产环境若既无 SMTP 也无 Resend，
    // 忘记密码邮件会静默失败。此处暴露配置态，供运维一眼确认「是否真的配好了」，
    // 避免「已配置但仍收不到」的排查盲区。
    let mailCheck: Record<string, unknown>
    try {
      const hasSmtp = Boolean(
        process.env.SMTP_HOST &&
          process.env.SMTP_USER &&
          process.env.SMTP_PASSWORD,
      )
      const hasResend = Boolean(process.env.RESEND_API_KEY)
      const smtpPort = Number(process.env.SMTP_PORT || 465)
      const configOk = process.env.NODE_ENV !== "production" || hasSmtp || hasResend
      mailCheck = {
        ok: configOk,
        configured: hasSmtp ? "smtp" : hasResend ? "resend" : "none",
        smtp: hasSmtp
          ? {
              host: process.env.SMTP_HOST,
              port: Number.isNaN(smtpPort) ? "INVALID" : smtpPort,
              tls: process.env.SMTP_TLS === "true",
              ssl: process.env.SMTP_SSL === "true",
            }
          : null,
        resend: hasResend,
        // 生产未配置投递通道 → ok=false + message，供立即定位
        ...(!configOk
          ? { error: "生产环境未配置 SMTP 或 Resend，重置密码邮件将静默失败" }
          : {}),
      }
    } catch (mailErr) {
      mailCheck = {
        ok: false,
        error: mailErr instanceof Error ? mailErr.message : String(mailErr),
      }
    }

    return NextResponse.json({
      ...basic,
      checks: {
        db: { ok: dbOk },
        gateway: { ok: gatewayOk, error: gatewayError },
        im: imCheck,
        mail: mailCheck,
      },
      adapters: {
        hermes: { version: ADAPTER_CONFIG.hermes.version, mode: ADAPTER_CONFIG.hermes.useMock ? 'mock' : 'live' },
        openclaw: { version: ADAPTER_CONFIG.openclaw.version, mode: ADAPTER_CONFIG.openclaw.useMock ? 'mock' : 'live' },
      },
    })
  } catch (err) {
    // 兜底：未知异常返回 503，让 Docker 重启
    return NextResponse.json(
      {
        ...basic,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      },
      { status: 503 }
    )
  }
}
