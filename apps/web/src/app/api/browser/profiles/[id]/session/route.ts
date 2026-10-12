/**
 * Browser Session API — 创建 Live Browser Session
 *
 * 三域边界：apps/web 路由薄壳。
 * - 基于 BrowserProfile 创建活动会话
 * - 会话默认 30 分钟过期
 * - 创建时写 AuditLog，profile 必须属于当前 user+workspace
 *
 * Phase 1 改造点 B1：
 * - 真正调 openclaw-adapter 启动 Playwright + 创建 BrowserSession（之前只写 Prisma 记账行）
 * - 进程内 registry 维护 sessionId → BrowserSession 映射，供 preview / stop API 复用
 * - 扩展 channelMetadata 与返回 JSON（liveViewerUrl / viewerWsUrl / cdpEndpoint / cookiesInjected）
 */

import { z } from "zod"
import crypto from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { decryptCookies } from "@/lib/server/browser-cookie-crypto"
import { startCookieCheckpoint, isRestorableLastUrl, isLoginBarrierUrl } from "@/lib/server/browser/cookie-checkpoint"
// Phase 1：进程内 registry（sessionId → BrowserSession）
// 2026-09-10：改为统一从 session-registry import（此前 6 处各自 declare global 导致类型冲突）
import { getSessionRegistry } from "@/lib/server/browser/session-registry"

const CreateSessionSchema = z.object({
  workflowRunId: z.string().optional(),
  taskId: z.string().optional(),
  engineStack: z.string().max(200).optional(),
  proxyUrl: z.string().url().optional(),
  ttlMs: z.number().int().min(60_000).max(4 * 60 * 60 * 1000).optional(),
})

/**
 * 签发 Screencast WS 短时效连接 token（HMAC-SHA256，AUTH_SECRET 签名）。
 *
 * 安全加固（2026-08-10）：
 *   - server.js 的 /api/browser/screencast/ws 升级路径此前零鉴权，任何拿到 sessionId
 *     的连接者都能接管他人实时浏览器。
 *   - token payload 绑定 sessionId + userId + 过期时间，不可伪造、不可重放到其他 session。
 *   - token 随 viewerWsUrl 一并返回前端，前端 `new WebSocket(wsUrl)` 零改动。
 *   - TTL 与 session 生命周期一致（DEFAULT_TTL_MS = 30min）：前端网络抖动重连时，
 *     60s 内未重连成功的连接会因 token 过期被 4003 拒绝且永久断开（功能不可用）。
 *     30min TTL 覆盖正常重连窗口，同时保持绑定 sid+uid 的防重放核心（upgrade 路径
 *     另有 Origin + session cookie 两层前置鉴权）。
 */
function signScreencastWsToken(sessionId: string, userId: string): string | null {
  const secret = process.env.AUTH_SECRET
  if (!secret) return null
  const payload = Buffer.from(
    JSON.stringify({
      sid: sessionId,
      uid: userId,
      exp: Date.now() + 30 * 60_000,
    }),
  ).toString("base64url")
  const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url")
  return `${payload}.${signature}`
}

type CreateSessionInput = z.infer<typeof CreateSessionSchema>

const DEFAULT_TTL_MS = 30 * 60 * 1000

export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { id } = await params
      if (!id) return errorResponse("缺少 profile ID", 400)

      const rawBody = await request.json().catch(() => null)
      const input: CreateSessionInput = rawBody && typeof rawBody === "object"
        ? (() => {
            const r = CreateSessionSchema.safeParse(rawBody)
            if (!r.success) {
              throw new Error(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`)
            }
            return r.data
          })()
        : {}

      // profile 必须属于当前 user + workspace
      const profile = await prisma.browserProfile.findFirst({
        where: {
          OR: [{ profileId: id }, { id }],
          workspaceId: ctx.workspaceId,
          ownerUserId: ctx.userId,
        },
      })
      if (!profile) return errorResponse("浏览器 profile 不存在或无权访问", 404)
      if (profile.status !== "active") {
        return errorResponse("当前 profile 状态不可创建会话", 409)
      }

      const sessionId = `sess-${crypto.randomUUID()}`
      const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS
      const expiresAt = new Date(Date.now() + ttlMs)

      const actor = await actorFromSession()
      const entry = await createAuditEntry({
        actor,
        action: "browser.session.create",
        targetType: "browser_session",
        targetId: sessionId,
        detail: `基于 profile=${profile.profileId} 创建 live session`,
        riskLevel: profile.encryptedCookies ? "high" : "medium",
        workspaceId: ctx.workspaceId,
        triggeredBy: "user",
        contextSnapshot: {
          profileId: profile.profileId,
          ttlMs,
          workflowRunId: input.workflowRunId,
          taskId: input.taskId,
        },
      })

      try {
        const session = await prisma.liveBrowserSession.create({
          data: {
            sessionId,
            profileId: profile.id,
            workspaceId: ctx.workspaceId,
            userId: ctx.userId!,
            workflowRunId: input.workflowRunId,
            taskId: input.taskId,
            status: "starting",
            engineStack: input.engineStack ?? "playwright-stealth+patchright",
            proxyUrl: input.proxyUrl,
            expiresAt,
          },
        })

        // Phase 5.5 修复：dev 模式下跳过真实 Chromium 启动 + 提前 return
        // 1) Chromium 启动 5-10s，dev HMR 每次重建会卡
        // 2) Next.js Turbopack 多 worker 让 in-memory registry 跨 worker 不可见
        // 3) 真实启动保留到 production
        // Phase 5.6：新增 LIVE_BROWSER_REAL=true 开关，让 dev 模式也能走真实 Chromium（用于本地真实环境测试）
        if (process.env.NODE_ENV === "development" && process.env.LIVE_BROWSER_REAL !== "true") {
          const cdpEndpoint = "http://localhost:0/dev-bypass"
          const viewerWsUrl = "ws://localhost:0/dev-bypass"
          const liveViewerUrl = `/api/browser/proxy/preview?sessionId=${encodeURIComponent(sessionId)}`
          const cookiesInjected = Boolean(profile.encryptedCookies)
          await prisma.liveBrowserSession.update({
            where: { id: session.id },
            data: { status: "running" },
          })
          // [M4 双写] dev bypass 路径
          // 修复（2026-08-21）：channelMetadata 只保留 BrowserChannelMetadataSchema 认可的字段，
          //   与 production 路径保持一致，避免额外字段触发 Zod 校验失败。
          try {
            const { writeDeliverySessionDual } = await import(
              "@/lib/server/session-migration-adapter"
            )
            await writeDeliverySessionDual({
              deliverySessionId: sessionId,
              workspaceId: ctx.workspaceId,
              channelType: "browser",
              status: "opening",
              userId: ctx.userId!,
              channelMetadata: {
                channelType: "browser",
                profileId: profile.profileId,
                engineStack: "dev-bypass",
                proxyUrl: undefined,
                browserSessionId: sessionId,
              },
            })
          } catch (err) {
            logger.warn("[browser/profiles/session] dev bypass M4 双写失败（不阻塞）", {
              deliverySessionId: sessionId,
              error: err instanceof Error ? err.message : String(err),
            })
          }
          // 写 AuditLog
          await updateAuditEntry({
            auditId: entry.auditId,
            status: "success",
            detail: `session 创建成功 (dev bypass): ${session.sessionId}`,
          })
          void writeAuditLog({
            actor,
            action: "browser.session.starting",
            targetType: "browser_session",
            targetId: sessionId,
            detail: `profileId=${profile.profileId} (dev bypass)`,
            riskLevel: profile.encryptedCookies ? "high" : "medium",
            workspaceId: ctx.workspaceId,
            workflowRunId: input.workflowRunId ?? undefined,
          }).catch(() => {})

          logger.info("[browser/profiles/session] dev bypass：跳过 Chromium 启动", {
            sessionId,
            profileId: profile.profileId,
          })
          // 直接返 200，跳过 M4/audit/registry 真实路径
          return successResponse({
            sessionId: session.sessionId,
            profileId: profile.profileId,
            status: "running",
            engineStack: "dev-bypass",
            expiresAt: session.expiresAt,
            startedAt: session.startedAt,
            liveViewerUrl,
            viewerWsUrl,
            cdpEndpoint,
            cookiesInjected,
          })
        }
        // === production 路径（dev 模式已在上面 return）===
        let liveViewerUrl: string | undefined
        let viewerWsUrl: string | undefined
        let cdpEndpoint: string | undefined
        let cookiesInjected = false

        // Phase 5.8 / 5.8.1：浏览器模式判断
        // LIVE_BROWSER_MODE=vnc → 强制 VNC（需 Docker 容器）
        // LIVE_BROWSER_MODE=vnc-profile → per-profile 独立容器（2026-09-13，对齐 creao 原理，
        //   需 browser-orchestrator 服务；旧 vnc 共享路径完整保留作回退开关）
        // LIVE_BROWSER_MODE=screencast → 强制 CDP Screencast 双向转发（纯 Node.js，推荐）
        // LIVE_BROWSER_MODE=auto → 优先 screencast（无外部依赖），失败降级 img
        // LIVE_BROWSER_MODE=img（默认）→ 走原有 Playwright 截图轮询
        const browserMode = process.env.LIVE_BROWSER_MODE ?? "img"
        let useMode: "vnc" | "screencast" | "img" | "vnc-profile" = "img"
        if (browserMode === "vnc") {
          useMode = "vnc"
        } else if (browserMode === "vnc-profile") {
          useMode = "vnc-profile"
        } else if (browserMode === "screencast") {
          useMode = "screencast"
        } else if (browserMode === "auto") {
          // auto：优先 screencast（纯本地，无外部依赖）
          // screencast 失败会抛错，由外层 catch 降级到 img
          useMode = "screencast"
          logger.info("[browser/profiles/session] auto 模式：使用 screencast 模式", { sessionId })
        }

        try {
          if (useMode === "vnc-profile") {
            // ════════════════════════════════════════════════════════════
            // per-profile 模式（2026-09-13 动态浏览器改造，对齐 creao/browser-use 原理）
            // 每个画像 = 独立容器 + 独立数据卷，登录态由 Chromium 原生持久化：
            //   - 无独占锁、无清空重启、无 cookie 加解密搬运（旧架构三大问题根除）
            //   - 关闭面板立刻重开 → 容器仍在跑（或从卷恢复）→ 秒级恢复登录态
            //   - 容器由 browser-orchestrator 按需启停（并发上限 2、空闲 10 分钟回收）
            // ════════════════════════════════════════════════════════════
            const adapter = await import("@orrix/agent-os/adapter/browser")
            const { createProfileVncBrowserSession, getVncConfigFromEnv } = adapter
            const { ensureProfileContainerStarted, keepaliveProfileContainer } = await import(
              "@/lib/server/browser/orchestrator-client"
            )

            // 1. 幂等启动画像容器（运行中→复用；停止→start；不存在→create）；
            //    并发上限满 → OrchestratorCapacityError → 外层 409（前端 BUSY 链路）
            const orch = await ensureProfileContainerStarted(profile.id)
            cdpEndpoint = orch.cdpEndpoint
            // viewerWsUrl 沿用公网 /vnc 入口（server.js 按 token tgt 定向到专属容器；
            // 不得携带 sessionId= —— 前端 page-client 以此区分 screencast 面板）
            const vncWsUrl = getVncConfigFromEnv().vncWsUrl
            viewerWsUrl = vncWsUrl
            liveViewerUrl = vncWsUrl

            // 2. 一次性迁移：旧 encryptedCookies（应用层从此不再存储会话 cookie）。
            //    仅在该画像从未迁移过（cookieMigratedAt 为 null）且存在旧数据时执行；
            //    IndexedDB 无法经 CDP 迁移（Google 系站点可能需人工登录一次，已知代价）
            type MigrateCookie = NonNullable<Parameters<typeof createProfileVncBrowserSession>[0]["cookies"]>[number]
            type MigrateOrigin = NonNullable<Parameters<typeof createProfileVncBrowserSession>[0]["localStorageOrigins"]>[number]
            let migrateCookies: MigrateCookie[] = []
            let migrateOrigins: MigrateOrigin[] = []
            const needsMigration = Boolean(profile.encryptedCookies) && !profile.cookieMigratedAt
            if (needsMigration) {
              try {
                const raw = decryptCookies(
                  profile.encryptedCookies!,
                  profile.workspaceId,
                  profile.ownerUserId,
                )
                const parsed = JSON.parse(raw) as {
                  cookies?: MigrateCookie[]
                  origins?: MigrateOrigin[]
                }
                if (Array.isArray(parsed?.cookies)) migrateCookies = parsed.cookies
                if (Array.isArray(parsed?.origins)) migrateOrigins = parsed.origins
                cookiesInjected = migrateCookies.length > 0
              } catch (err) {
                // 解密失败不阻塞会话：用户重新登录一次即可（原生持久化接管后不再依赖旧数据）
                logger.warn("[browser/profiles/session] vnc-profile：旧登录态解密失败（跳过迁移）", {
                  sessionId,
                  error: err instanceof Error ? err.message : String(err),
                })
              }
            }

            // 3. 恢复上次停留的页面（与 vnc 模式相同的查询逻辑）
            //    2026-09-15：取最近 5 条会话的 lastUrl，跳过登录屏障页（历史数据可能
            //    已被污染成 sessionexpired / signin challenge 等「重新输入密码」页），
            //    回退到最近一次正常浏览的页面 —— 否则用户重开面板直接面对登录墙，
            //    即使 cookie 仍然有效也会误以为「没记住登录」。
            let restoreUrl: string | undefined
            try {
              const recentSessions = await prisma.liveBrowserSession.findMany({
                where: { profileId: profile.id, lastUrl: { not: null } },
                orderBy: { createdAt: "desc" },
                take: 5,
                select: { lastUrl: true },
              })
              restoreUrl = recentSessions
                .map((row) => row.lastUrl)
                .find((url): url is string => isRestorableLastUrl(url) && !isLoginBarrierUrl(url))
            } catch (err) {
              logger.warn("[browser/profiles/session] vnc-profile：读取上次页面 URL 失败（降级为起始页）", {
                sessionId,
                error: err instanceof Error ? err.message : String(err),
              })
            }

            // 4. 建立 CDP 会话（不 acquire、不清空、不注入共享状态）
            const browserSession = await createProfileVncBrowserSession({
              cdpEndpoint: orch.cdpEndpoint,
              vncWsUrl,
              sessionId,
              profileId: profile.profileId,
              cookies: needsMigration && migrateCookies.length > 0 ? migrateCookies : undefined,
              localStorageOrigins: needsMigration && migrateOrigins.length > 0 ? migrateOrigins : undefined,
              initialUrl: restoreUrl,
              keepalive: () => keepaliveProfileContainer(profile.id),
            })

            // 5. 迁移完成打标记（幂等：仅首次；失败不写标记下次重试）
            if (needsMigration) {
              await prisma.browserProfile.update({
                where: { id: profile.id },
                data: { cookieMigratedAt: new Date() },
              })
              void writeAuditLog({
                actor,
                action: "browser.profile.cookie_migrated",
                targetType: "browser_profile",
                targetId: profile.profileId,
                detail: `旧登录态一次性迁移至 per-profile 专属容器 cookieCount=${migrateCookies.length} originCount=${migrateOrigins.length}`,
                riskLevel: "high",
                workspaceId: ctx.workspaceId,
              }).catch(() => {})
              logger.info("[browser/profiles/session] vnc-profile：旧登录态一次性迁移完成", {
                sessionId,
                profileId: profile.profileId,
                cookieCount: migrateCookies.length,
                originCount: migrateOrigins.length,
              })
            }

            // 6. 写入进程内 registry（供 preview / stop / heartbeat API 复用）
            const registry = getSessionRegistry()
            registry.set(sessionId, {
              sessionId,
              workspaceId: ctx.workspaceId,
              userId: ctx.userId!,
              profileId: profile.id,
              browser: null,
              browserSession,
              createdAt: Date.now(),
            })

            await prisma.liveBrowserSession.update({
              where: { id: session.id },
              data: { status: "running", engineStack: "vnc-per-profile" },
            })
          } else if (useMode === "vnc") {
            // === VNC 模式：通过 CDP 连接 Docker 容器内的 Chromium ===
            const adapter = await import("@orrix/agent-os/adapter/browser")
            const { createVncBrowserSession, getVncConfigFromEnv } = adapter
            const vncConfig = getVncConfigFromEnv()
            cdpEndpoint = vncConfig.cdpEndpoint
            // VNC 模式下 viewerWsUrl 指向 websockify（前端 noVNC 连接）
            // 从后端角度，返回的是 VNC WebSocket URL；前端会据此选择 VncBrowserPanel
            viewerWsUrl = vncConfig.vncWsUrl
            // liveViewerUrl 也指向 VNC WS（前端判断 viewerWsUrl 以区分 VNC/img 模式）
            liveViewerUrl = vncConfig.vncWsUrl

            // 解密 BrowserProfile.encryptedCookies（如有），通过 CDP 注入
            let decryptedCookies: Array<{
              name: string
              value: string
              domain: string
              path: string
              expires?: number
              httpOnly?: boolean
              secure?: boolean
              sameSite?: "Strict" | "Lax" | "None"
            }> = []
            if (profile.encryptedCookies) {
              try {
                const raw = decryptCookies(profile.encryptedCookies, profile.workspaceId, profile.ownerUserId)
                const parsed = JSON.parse(raw)
                if (Array.isArray(parsed?.cookies)) {
                  decryptedCookies = parsed.cookies as typeof decryptedCookies
                  cookiesInjected = decryptedCookies.length > 0
                }
              } catch (err) {
                logger.warn("[browser/profiles/session] VNC 模式：解密 encryptedCookies 失败", {
                  sessionId,
                  error: err instanceof Error ? err.message : String(err),
                })
              }
            }

            // 僵尸持有者接管（2026-09-10 修复"提示被占用但实际没人用"）：
            //   共享容器锁是**全局**的；VNC 面板关闭时曾不通知后端，旧会话的心跳会一直停在
            //   创建时刻，其锁却可能被续期（历史缺陷）或长期占用，导致新会话被 409 拒绝。
            //   这里在新会话建立前，把"心跳已超时"的会话判定为僵尸：释放它们的容器锁并标记
            //   expired，避免用户看到无解释的"被占用"。
            //   阈值取 90s：新版前端每 15s 心跳一次，90s 足以排除"客户端仍在用"的误判。
            const STALE_HEARTBEAT_MS = 90_000
            try {
              const staleSessions = await prisma.liveBrowserSession.findMany({
                where: {
                  sessionId: { not: sessionId },
                  status: { in: ["starting", "running", "idle"] },
                  lastHeartbeatAt: { lt: new Date(Date.now() - STALE_HEARTBEAT_MS) },
                },
                select: { id: true, sessionId: true },
                take: 10,
              })
              if (staleSessions.length > 0) {
                const { forceReleaseVncContainerLock } = await import("@orrix/agent-os/adapter/browser")
                await forceReleaseVncContainerLock(staleSessions.map((s) => s.sessionId))
                await prisma.liveBrowserSession.updateMany({
                  where: { id: { in: staleSessions.map((s) => s.id) } },
                  data: {
                    status: "expired",
                    stoppedAt: new Date(),
                    stopReason: "stale_heartbeat_released",
                  },
                })
                logger.info("[browser/profiles/session] 已接管僵尸会话持有的容器锁", {
                  sessionId,
                  staleCount: staleSessions.length,
                  staleSessionIds: staleSessions.map((s) => s.sessionId.slice(0, 18)),
                })
              }
            } catch (staleErr) {
              // 接管失败不阻塞新会话建立（服务端另有 TTL 与无客户端看门狗兜底）
              logger.warn("[browser/profiles/session] 僵尸锁接管失败（不阻塞）", {
                sessionId,
                error: staleErr instanceof Error ? staleErr.message : String(staleErr),
              })
            }

            // 创建 VNC BrowserSession（通过 CDP 连接容器）
            // 安全加固（2026-08-10）：
            //   1. 传入 profileId + cookies：会话建立时清空共享容器内残留的全局 Cookie，
            //      并按当前 profile 注入其自己的 cookie（替代对共享容器持久化状态的依赖）。
            //      阻断「新用户看到管理员 cookie 登录态」的共享泄漏闭环。
            //   2. cookiesInjected 仅在有 cookie 时置 true；无 cookie 时也因清空共享状态
            //      保证新会话不会暴露他人登录态。
            // 恢复上次停留的页面（2026-09-11 治「经常跳出新页面」）：
            //   建立会话时 /session/acquire 会 pkill chromium 并以
            //   --start-url=file:///app/start-page.html 重启浏览器，
            //   用户每次打开面板都被丢回起始页。这里取该 profile 最近一次会话落库的
            //   lastUrl（由 checkpoint / close 两条路径写入）作为恢复目标。
            //   2026-09-15：取最近 5 条并跳过登录屏障页（污染数据回退到最近正常页面），
            //   非法值 / 查不到就照旧停在起始页。
            let restoreUrl: string | undefined
            try {
              const recentSessions = await prisma.liveBrowserSession.findMany({
                where: { profileId: profile.id, lastUrl: { not: null } },
                orderBy: { createdAt: "desc" },
                take: 5,
                select: { lastUrl: true },
              })
              restoreUrl = recentSessions
                .map((row) => row.lastUrl)
                .find((url): url is string => isRestorableLastUrl(url) && !isLoginBarrierUrl(url))
            } catch (err) {
              // 恢复失败不影响新建会话（降级为起始页）
              logger.warn("[browser/profiles/session] 读取上次页面 URL 失败（降级为起始页）", {
                sessionId,
                error: err instanceof Error ? err.message : String(err),
              })
            }

            const browserSession = await createVncBrowserSession({
              ...vncConfig,
              sessionId,
              profileId: profile.profileId,
              cookies: decryptedCookies,
              initialUrl: restoreUrl,
            })

            if (restoreUrl) {
              logger.info("[browser/profiles/session] VNC 模式：已请求恢复上次页面", {
                sessionId,
                restoreUrl,
              })
            }

            if (decryptedCookies.length > 0) {
              // cookie 注入已在 createVncBrowserSession 内完成（通过 context.addCookies）
              logger.info("[browser/profiles/session] VNC 模式：cookies 已注入到会话 context", {
                sessionId,
                cookieCount: decryptedCookies.length,
              })
            } else {
              logger.info("[browser/profiles/session] VNC 模式：无 profile cookie，已清空共享容器状态", {
                sessionId,
              })
            }

            // 写入进程内 registry（供 preview / stop API 反查）
            const registry = getSessionRegistry()
            registry.set(sessionId, {
              sessionId,
              workspaceId: ctx.workspaceId,
              userId: ctx.userId!,
              profileId: profile.id,
              browser: null, // VNC 模式不持有 browser 实例
              browserSession,
              createdAt: Date.now(),
            })

            await prisma.liveBrowserSession.update({
              where: { id: session.id },
              data: { status: "running" },
            })
          } else if (useMode === "screencast") {
            // === Screencast 模式：CDP 双向转发（不依赖 Docker/VNC）===
            const adapter = await import("@orrix/agent-os/adapter/browser")
            const { createScreencastBrowserSession } = adapter
            const { registerScreencastSession, getScreencastServerPort } = await import(
              "@/lib/server/browser-screencast-server"
            )

            // 创建 screencast session
            // 支持两种模式：
            //   1. BROWSER_CDP_ENDPOINT 设置 → connect_over_cdp（推荐，接管用户已登录的 Chrome）
            //   2. 未设置 → launchPersistentContext（回退，Playwright 启动新 Chrome）
            //
            // profileId 透传（2026-07-24）：screencast-session 使用 profileId 构建 user-data-dir，
            //   同一 profile 的所有 session 共享目录，保留 Cookie/登录状态。
            //   ❗ 禁止改回 sessionId 隔离：会破坏 Cookie 记忆功能（见 screencast-session.ts 注释）
            const screencastCdpEndpoint = process.env.BROWSER_CDP_ENDPOINT  // 如 http://localhost:9222
            if (screencastCdpEndpoint) {
              logger.info("[browser/profiles/session] screencast 模式：connect_over_cdp", { sessionId, cdpEndpoint: screencastCdpEndpoint })
            }
            // 解密 profile cookie 传给 screencast session，注入到按 profileId 隔离的 context
            let screencastCookies: Array<{
              name: string
              value: string
              domain: string
              path: string
              expires?: number
              httpOnly?: boolean
              secure?: boolean
              sameSite?: "Strict" | "Lax" | "None"
            }> = []
            if (profile.encryptedCookies) {
              try {
                const raw = decryptCookies(profile.encryptedCookies, profile.workspaceId, profile.ownerUserId)
                const parsed = JSON.parse(raw)
                if (Array.isArray(parsed?.cookies)) {
                  screencastCookies = parsed.cookies as typeof screencastCookies
                }
              } catch (err) {
                logger.warn("[browser/profiles/session] screencast 模式：解密 cookies 失败", {
                  sessionId,
                  error: err instanceof Error ? err.message : String(err),
                })
              }
            }
            const browserSession = await createScreencastBrowserSession({
              sessionId,
              profileId: profile.profileId,  // 透传 profileId 实现 Cookie 持久化
              cdpEndpoint: screencastCdpEndpoint,
              cookies: screencastCookies,    // 注入本 profile 登录态（2026-08-10 安全加固）
            })

            // 注册到 WS 服务器 registry（前端连接 wss://域名/api/browser/screencast/ws?sessionId=xxx）
            registerScreencastSession(sessionId, {
              attachViewer: browserSession.attachViewer.bind(browserSession),
              detachViewer: browserSession.detachViewer.bind(browserSession),
            }, {
              // 2026-08-10 安全加固：记录 session 归属，供 WS connection 校验防止越权接管
              workspaceId: ctx.workspaceId,
              userId: ctx.userId!,
            })

            // viewerWsUrl 指向 screencast WS 端点（前端据此选择 ScreencastBrowserPanel）
            // 修复（2026-08-05）：用相对路径，前端自动构造 wss://当前域名/api/browser/screencast/ws
            //   之前用 ws://localhost:7001，生产环境前端无法访问（端口未映射 + mixed content）
            //   现在通过 custom server 的 HTTP upgrade 处理 WS，走标准 443 端口
            // 安全加固（2026-08-10）：追加 60 秒有效 HMAC token（绑定 sessionId+userId），
            //   server.js 升级时校验，防止未授权者凭 sessionId 接管他人浏览器
            const wsToken = signScreencastWsToken(sessionId, ctx.userId!)
            viewerWsUrl = `/api/browser/screencast/ws?sessionId=${encodeURIComponent(sessionId)}${wsToken ? `&token=${encodeURIComponent(wsToken)}` : ""}`
            // liveViewerUrl 也设为 ws:// 协议（前端判断 ws:// 前缀切换交互面板）
            //   前端收到相对路径会自动转换为 wss://当前域名/api/browser/screencast/ws
            liveViewerUrl = viewerWsUrl
            cdpEndpoint = undefined // screencast 模式不暴露 CDP 端点（内部使用）
            cookiesInjected = screencastCookies.length > 0

            // 写入进程内 registry（供 preview / stop API 反查）
            const registry = getSessionRegistry()
            registry.set(sessionId, {
              sessionId,
              workspaceId: ctx.workspaceId,
              userId: ctx.userId!,
              profileId: profile.id,
              browser: null, // screencast 模式 browser 由 BrowserSession 内部管理
              browserSession,
              createdAt: Date.now(),
            })

            await prisma.liveBrowserSession.update({
              where: { id: session.id },
              data: { status: "running" },
            })
          } else {
            // === img 轮询模式：原有 Playwright 启动 ===
            const adapter = await import("@orrix/agent-os/adapter/browser")
            const { createPlaywrightBrowser, createPlaywrightSession } = adapter
            // P1-2 修复：生产容器以 non-root user hermes 运行，Chromium 启动需要 --no-sandbox
            // —— 之前未传 args 导致容器内 Chromium 启动失败，前端看到 500 + SVG 占位图反复刷新
            // —— 频闪问题的真正根因：每次轮询都拿到错误占位图
            const browserHandle = await createPlaywrightBrowser({
              headless: true,
              args: [
                "--no-sandbox",
                "--disable-setuid-sandbox",
                "--disable-dev-shm-usage", // Docker 环境 /dev/shm 默认 64M 不够
                "--disable-gpu",
              ],
            } as never)
            // browserHandle 是 PlaywrightBrowserHandle；apps/web 不引入 playwright-core，
            // 通过 unknown 取出 cdpHttpEndpoint / browser 实例
            const handleRaw = browserHandle as unknown as {
              browser: unknown
              port: number
              cdpHttpEndpoint: string
            }
            cdpEndpoint = handleRaw.cdpHttpEndpoint
            // Phase 1：viewerWsUrl 暂指向 cdpHttpEndpoint（同源 HTTP 端点，phase 3 升级为 ws://）
            viewerWsUrl = handleRaw.cdpHttpEndpoint
            liveViewerUrl = `/api/browser/proxy/preview?sessionId=${encodeURIComponent(sessionId)}`

            // 解密 BrowserProfile.encryptedCookies（如有），注入到 BrowserContext
            let decryptedCookies: Array<{
              name: string
              value: string
              domain: string
              path: string
              expires?: number
              httpOnly?: boolean
              secure?: boolean
              sameSite?: "Strict" | "Lax" | "None"
            }> = []
            if (profile.encryptedCookies) {
              try {
                const raw = decryptCookies(profile.encryptedCookies, profile.workspaceId, profile.ownerUserId)
                const parsed = JSON.parse(raw)
                // Playwright storageState { cookies: [...], origins: [...] }；
                // 我们约定 encryptedCookies 存的是 storageState 序列化（与 close() 返回格式一致）
                if (Array.isArray(parsed?.cookies)) {
                  decryptedCookies = parsed.cookies as typeof decryptedCookies
                  cookiesInjected = decryptedCookies.length > 0
                }
              } catch (err) {
                // 解密失败不应阻塞 session 创建；仅记日志，cookiesInjected=false
                logger.warn("[browser/profiles/session] 解密 encryptedCookies 失败，跳过注入", {
                  sessionId,
                  error: err instanceof Error ? err.message : String(err),
                })
              }
            }

            const browserSession = await createPlaywrightSession({
              browser: handleRaw.browser as never,
              profile: {
                sessionId,
                isolated: true,
                javaScriptEnabled: profile.javaScriptEnabled,
                allowedCookieDomains: [],
                userAgent: profile.userAgent ?? undefined,
                decryptedCookies,
              } as never,
              proxyUrl: input.proxyUrl,
            })

            // 写入进程内 registry（供 preview / stop API 反查）
            const registry = getSessionRegistry()
            registry.set(sessionId, {
              sessionId,
              workspaceId: ctx.workspaceId,
              userId: ctx.userId!,
              profileId: profile.id,
              browser: handleRaw.browser,
              browserSession,
              createdAt: Date.now(),
            })

            // 启动成功：把 LiveBrowserSession.status 更新为 running
            await prisma.liveBrowserSession.update({
              where: { id: session.id },
              data: { status: "running" },
            })
          }
        } catch (engineErr) {
          // 引擎启动失败：保留 status=starting 不变（让后续 sweeper 或 stop 清理），
          // 但返回 500，避免给前端误以为浏览器可用
          const engineErrName = engineErr instanceof Error ? engineErr.name : ""
          // 2026-09-10：区分"隔离/独占冲突"与真正的引擎故障，避免把可恢复的业务冲突记成 failed
          const isIsolationConflict =
            engineErrName === "VncSessionBusyError" ||
            (engineErr instanceof Error &&
              (engineErr.message.includes("跨账号 Cookie 泄漏") || engineErr.message.includes("独占共享浏览器容器")))
          logger.error("[browser/profiles/session] 启动 Playwright 失败", {
            sessionId,
            error: engineErr instanceof Error ? engineErr.message : String(engineErr),
            stack: engineErr instanceof Error ? engineErr.stack : undefined,
            errorType: engineErr?.constructor?.name,
            errorKeys: engineErr ? Object.keys(engineErr) : [],
            isIsolationConflict,
          })
          console.error("[DEBUG] 完整错误对象:", engineErr)
          console.error("[DEBUG] 错误堆栈:", engineErr instanceof Error ? engineErr.stack : "无堆栈")
          // 清理 Prisma 记账行（避免泄漏）
          await prisma.liveBrowserSession.update({
            where: { id: session.id },
            data: {
              status: "failed",
              lastError: engineErr instanceof Error ? engineErr.message : String(engineErr),
              stoppedAt: new Date(),
              stopReason: isIsolationConflict ? "isolation_conflict" : "engine_launch_failed",
            },
          }).catch(() => {})
          throw engineErr
        }

        // ─── 2026-09-10 根因修复：启动周期性 Cookie checkpoint（img/screencast/vnc 模式） ───
        // 背景：此前登录态只在"用户显式关闭面板"时回写，刷新/关标签/容器重启/会话过期
        //   全部丢失；VNC 模式 close() 恒返回 {} → 从未回写过。
        // 现在会话成功启动后立即挂 15s 周期 checkpoint，与前端行为完全解耦。
        // 2026-09-13 vnc-profile 模式【跳过】：登录态由 Chromium 原生持久化在专属 volume，
        //   应用层不再搬运 cookie（exportStorageState 恒 undefined，checkpoint 无意义）。
        try {
          const startedHandle = getSessionRegistry().get(sessionId)
          if (startedHandle && useMode !== "vnc-profile") {
            const checkpoint = startCookieCheckpoint({
              sessionId,
              profileDbId: profile.id,
              profileId: profile.profileId,
              workspaceId: ctx.workspaceId,
              // 加解密 key 必须与解密侧一致：以 profile 归属为准，而非会话发起人
              ownerUserId: profile.ownerUserId,
              browserSession: startedHandle.browserSession,
            })
            startedHandle.stopCookieCheckpoint = () => checkpoint.stop()
            logger.info("[browser/profiles/session] Cookie checkpoint 已启动", {
              sessionId,
              profileId: profile.profileId,
              supportsExport: typeof startedHandle.browserSession.exportStorageState === "function",
            })
          }
        } catch (cpErr) {
          // checkpoint 启动失败不影响会话可用性（关闭路径仍有兜底导出）
          logger.warn("[browser/profiles/session] Cookie checkpoint 启动失败（不阻塞会话）", {
            sessionId,
            error: cpErr instanceof Error ? cpErr.message : String(cpErr),
          })
        }

        // [M4 双写] 同步写入 OpenClawDeliverySession（新表优先，失败抛错）
        // 修复（2026-08-21）：channelMeta 只保留 BrowserChannelMetadataSchema 认可的字段，
        //   避免 cdpEndpoint/wsEndpoint/viewerUrl/headless 等额外字段触发 Zod discriminatedUnion
        //   校验失败（Zod 4 在某些 edge case 下对额外字段行为不一致）。
        try {
          const { writeDeliverySessionDual } = await import(
            "@/lib/server/session-migration-adapter"
          )
          const channelMeta = {
            channelType: "browser" as const,
            profileId: profile.profileId,
            engineStack: input.engineStack ?? "playwright-stealth+patchright",
            proxyUrl: input.proxyUrl ?? undefined,
            browserSessionId: session.sessionId,
          }
          await writeDeliverySessionDual({
            deliverySessionId: sessionId,
            workspaceId: ctx.workspaceId,
            channelType: "browser",
            status: "opening",
            userId: ctx.userId!,
            channelMetadata: channelMeta,
          })
        } catch (err) {
          // 修复（2026-08-28）：浏览器会话此时已成功启动（status=running）。
          //   OpenClawDeliverySession 是"新表优先"的 telemetry/ledger 同步写入，
          //   若此处抛错会让用户看到 500，且已经 running 的浏览器会话失去响应（泄漏）。
          //   改为非致命：记录错误 + 双写失败统计，不再向上抛出阻塞整个会话创建。
          const errMsg = err instanceof Error ? err.message : String(err)
          logger.error("[M4] OpenClawDeliverySession 双写失败（已降级为非致命，不阻塞会话）", {
            deliverySessionId: sessionId,
            error: errMsg,
            stack: err instanceof Error ? err.stack : undefined,
          })
        }

        await updateAuditEntry({
          auditId: entry.auditId,
          status: "success",
          detail: `session 创建成功: ${session.sessionId}`,
        })

        void writeAuditLog({
          actor,
          action: "browser.session.starting",
          targetType: "browser_session",
          targetId: session.sessionId,
          detail: `profileId=${profile.profileId} cookiesInjected=${cookiesInjected}`,
          riskLevel: profile.encryptedCookies ? "high" : "medium",
          workspaceId: ctx.workspaceId,
          workflowRunId: input.workflowRunId ?? undefined,
        }).catch(() => {})

        return successResponse({
          sessionId: session.sessionId,
          profileId: profile.profileId,
          status: "running",
          engineStack: session.engineStack,
          expiresAt: session.expiresAt,
          startedAt: session.startedAt,
          // Phase 1 扩展返回：viewer 流入口 + CDP endpoint + cookie 注入状态
          liveViewerUrl,
          viewerWsUrl,
          cdpEndpoint,
          cookiesInjected,
        })
      } catch (error) {
        await updateAuditEntry({
          auditId: entry.auditId,
          status: "failed",
          detail: `session 创建失败: ${error instanceof Error ? error.message : "未知错误"}`,
        })
        logger.error("[browser/profiles/session] 创建失败", {
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
          errorType: error?.constructor?.name,
        })
        // 2026-09-10：隔离/独占类冲突是可恢复的业务状态，返回 409/503 而非 500，
        //   让前端按"稍后重试/换账号"提示，而不是"服务器内部错误"。
        // 2026-09-13 vnc-profile：orchestrator 容量满 → 409（前端 BUSY 链路）；
        //   启动超时/服务不可达 → 503（可重试，不降级到共享模式）。
        const errName = error instanceof Error ? error.name : ""
        const errMsg = error instanceof Error ? error.message : String(error)
        if (
          errName === "VncSessionBusyError" ||
          errName === "OrchestratorCapacityError"
        ) {
          return errorResponse(errMsg, 409)
        }
        if (
          errMsg.includes("跨账号 Cookie 泄漏") ||
          errMsg.includes("独占共享浏览器容器") ||
          errName === "OrchestratorStartTimeoutError" ||
          errName === "OrchestratorUnavailableError"
        ) {
          return errorResponse(errMsg, 503)
        }
        // 修复（2026-08-28）：把真实错误信息透出到响应，便于前端/日志定位根因，
        //   而不是只返回无诊断价值的通用文案。
        return errorResponse(
          `创建 live browser session 失败: ${errMsg}`,
          500,
        )
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知错误"
      if (message.startsWith("参数校验失败")) {
        return errorResponse(message, 400)
      }
      logger.error("[browser/profiles/session] 路由异常", {
        error: message,
        stack: error instanceof Error ? error.stack : undefined,
        errorType: error?.constructor?.name,
      })
      return errorResponse(`创建 live browser session 失败: ${message}`, 500)
    }
  },
  "MEMBER",
)
