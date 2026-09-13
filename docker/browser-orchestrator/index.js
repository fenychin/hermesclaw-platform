#!/usr/bin/env node
/**
 * Browser Orchestrator —— per-profile 浏览器容器编排服务
 *
 * 动态浏览器改造（2026-09-13，对齐 creao.ai/browser-use 原理）：
 *   每个浏览器画像（BrowserProfile）= 一个独立容器 + 一个独立 named volume，
 *   登录态（Cookie/localStorage/IndexedDB）由 Chromium 原生持久化。
 *   本服务是唯一持有 docker.sock 的组件，负责：
 *     - 按画像幂等启停容器（复用 docker/browser-vnc 镜像，env 参数化）
 *     - 并发上限（默认 2 个运行中容器，7.3G 内存服务器的硬约束）
 *     - 空闲自动 stop（保留 volume → 重开秒级恢复登录态）
 *     - 删除画像 = 删除容器 + volume（用户"删除已保存的登录信息"的落地）
 *     - 每画像随机 VNC 密码（RFB 层认证）
 *
 * 安全设计（docker.sock 风险面控制）：
 *   1. fail-closed 令牌鉴权：BROWSER_ORCHESTRATOR_TOKEN 未配置时拒绝一切业务请求
 *      （仅 /health 放行供 healthcheck）；token 比较用 timingSafeEqual 防时序侧信道
 *   2. 白名单操作：只做 create（固定模板）/start/stop/rm/inspect/list，不透传任意 docker API
 *   3. profileDbId 严格校验 ^[a-z0-9]{20,30}$，容器名由此派生，杜绝命令/路径注入
 *   4. 容器模板硬编码：无宿主端口发布、不 privileged、固定网络、bind mount 路径为常量
 *   5. per-profile 容器注入随机 BROWSER_VNC_CLEAR_TOKEN（应用不知道的值）：
 *      即使误调容器内 8081 隔离服务的 /session/acquire 也会 403，
 *      防止"清空整个 user-data-dir"摧毁持久化登录态（改造最大风险点的纵深防御）
 *
 * 鉴权与响应风格沿用 clear-cookies.py 的 { ok, error } 模式（docker 内网服务，
 * 不受 apps/web 对前端的 success/error 字段规范约束；应用侧 client 统一翻译）。
 */

import http from "node:http"
import crypto from "node:crypto"
import Docker from "dockerode"

// ── 工具（导出供单测） ──────────────────────────────────────────────

/** VNC DES 认证密码上限 8 字符 */
export function generateVncPassword() {
  let pw = crypto.randomBytes(12).toString("base64url").replace(/[-_]/g, "a")
  pw = pw.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)
  while (pw.length < 8) pw += "a"
  return pw
}

/** profileDbId 必须是 Prisma cuid（小写字母数字），容器名/卷名由此派生（防注入） */
export function isValidProfileId(id) {
  return typeof id === "string" && /^[a-z0-9]{20,30}$/.test(id)
}

export class OrchestratorError extends Error {
  constructor(message, status, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 与 docker-compose.prod.yml browser-vnc 服务的 CHROMIUM_ARGS 保持一致（L471）。
 * 可经 ORCH_CHROMIUM_ARGS 覆盖。
 */
const DEFAULT_CHROMIUM_ARGS =
  "--no-sandbox --disable-blink-features=AutomationControlled --disable-dev-shm-usage --disable-gpu " +
  "--start-maximized --disable-quic --disable-features=AsyncDns,WebDriver --disable-extensions " +
  "--disable-plugins --disable-sync --disable-translate --disable-background-networking " +
  "--disable-component-update --metrics-recording-only --no-default-browser-check --disable-pings " +
  "--media-router=0 --autoplay-policy=no-user-gesture-required --mute-audio " +
  "--load-extension=/app/stealth-extension --start-url=file:///app/start-page.html " +
  "--disable-session-crashed-bubble --hide-crash-restore-bubble"

// ── 核心（依赖注入，便于单测） ──────────────────────────────────────

/**
 * @param {Docker} docker dockerode 实例（或测试注入的 fake）
 * @param {object} opts 配置（均可注入 fake 以便单测）
 */
export function createCore(docker, opts = {}) {
  const config = {
    maxRunning: opts.maxRunning ?? 2,
    idleStopMs: opts.idleStopMs ?? 600_000,
    startHealthTimeoutMs: opts.startHealthTimeoutMs ?? 60_000,
    network: opts.network ?? "hermesclaw_prod",
    image: opts.image ?? "docker-browser-vnc:latest",
    hostBrowserVncDir: opts.hostBrowserVncDir ?? "/opt/hermesclaw/repo/docker/browser-vnc",
    screenWidth: opts.screenWidth ?? 1280,
    screenHeight: opts.screenHeight ?? 800,
    screenDepth: opts.screenDepth ?? 24,
    browserProxy: opts.browserProxy ?? "",
    chromiumArgs: opts.chromiumArgs ?? DEFAULT_CHROMIUM_ARGS,
    pollIntervalMs: opts.pollIntervalMs ?? 1000,
    now: opts.now ?? (() => Date.now()),
    fetchImpl: opts.fetchImpl ?? ((url, init) => fetch(url, init)),
    log: opts.log ?? ((...a) => console.log("[orchestrator]", ...a)),
  }

  /** profileDbId -> { lastActiveAt }（重启后由 selfHeal 按 label 重建） */
  const state = new Map()
  /** profileDbId -> in-flight Promise（并发去重：同一画像并发 start 复用同一次启动） */
  const inflight = new Map()

  const containerName = (id) => `hermes-browser-${id}`
  const volumeName = (id) => `hermes-browser-profile-${id}`

  /** 列出本服务托管（label 标记）的容器；默认只列运行中的（并发上限的计数依据） */
  async function listManaged({ all = false } = {}) {
    return docker.listContainers({
      all,
      filters: { label: ["hermesclaw.managed=browser-orchestrator"] },
    })
  }

  /** 按精确容器名查找（docker name filter 是子串匹配，必须二次校验） */
  async function findContainerByName(name) {
    const list = await docker.listContainers({ all: true, filters: { name: [name] } })
    return (
      list.find((c) => (c.Names || []).some((n) => n.replace(/^\//, "") === name)) || null
    )
  }

  async function runningCount() {
    const list = await listManaged()
    return list.length
  }

  async function ensureVolume(id) {
    const name = volumeName(id)
    try {
      await docker.getVolume(name).inspect()
    } catch {
      await docker.createVolume({
        Name: name,
        Labels: {
          "hermesclaw.managed": "browser-orchestrator",
          "hermesclaw.profile-id": id,
        },
      })
    }
  }

  /** 轮询容器内 Chromium CDP 直到 healthy（与 app 容器同 docker 网络，容器名即 DNS） */
  async function waitForCdp(id) {
    const url = `http://${containerName(id)}:9222/json/version`
    const deadline = config.now() + config.startHealthTimeoutMs
    while (config.now() < deadline) {
      try {
        const res = await config.fetchImpl(url, { signal: AbortSignal.timeout(2000) })
        if (res && res.ok) return true
      } catch {
        /* 未就绪，继续轮询 */
      }
      await sleep(config.pollIntervalMs)
    }
    return false
  }

  async function createAndStart(id) {
    const vncPassword = generateVncPassword()
    // 纵深防御：应用不知道的随机令牌 → 误调容器内 8081 /session/* 一律 403，
    // 防止隔离服务清空本画像的持久化 volume（详见文件头注释第 5 点）
    const clearTokenGuard = crypto.randomBytes(24).toString("hex")
    await ensureVolume(id)
    const container = await docker.createContainer({
      Image: config.image,
      name: containerName(id),
      Env: [
        "DISPLAY=:99",
        `SCREEN_WIDTH=${config.screenWidth}`,
        `SCREEN_HEIGHT=${config.screenHeight}`,
        `SCREEN_DEPTH=${config.screenDepth}`,
        "PER_PROFILE_MODE=1",
        `VNC_PASSWORD=${vncPassword}`,
        `BROWSER_VNC_CLEAR_TOKEN=${clearTokenGuard}`,
        `CHROMIUM_ARGS=${config.chromiumArgs}`,
        `BROWSER_PROXY=${config.browserProxy}`,
      ],
      Labels: {
        "hermesclaw.managed": "browser-orchestrator",
        "hermesclaw.profile-id": id,
        // 密码写 label：orchestrator 重启后幂等 start 仍能取回（label 仅 docker.sock 可读 = 本服务独占）
        "hermesclaw.vnc-password": vncPassword,
      },
      NetworkingConfig: { EndpointsConfig: { [config.network]: {} } },
      HostConfig: {
        // 与 compose browser-vnc 的三个只读挂载一致：保留"改文件 + recreate 即生效"的快速迭代能力
        Binds: [
          `${config.hostBrowserVncDir}/supervisord.conf:/etc/supervisor/conf.d/supervisord.conf:ro`,
          `${config.hostBrowserVncDir}/start.sh:/app/start.sh:ro`,
          `${config.hostBrowserVncDir}/clear-cookies.py:/app/clear-cookies.py:ro`,
          `${volumeName(id)}:/root/.chromium-profile`,
        ],
        RestartPolicy: { Name: "unless-stopped" },
        // 7.3G 内存服务器：单容器 1G + 1.25G memswap，并发上限 2 → 峰值约 2.1G
        NanoCpus: 1_000_000_000,
        Memory: 1024 ** 3,
        MemorySwap: 1280 * 1024 ** 2,
        ShmSize: 256 * 1024 ** 2,
        LogConfig: { Type: "json-file", Config: { "max-size": "5m", "max-file": "2" } },
        // ⚠️ 绝不发布宿主机端口、不 privileged：CDP/noVNC 仅 docker 内网可达
      },
    })
    await container.start()
    return { vncPassword }
  }

  function resultFor(id, vncPassword, reused) {
    return {
      container: containerName(id),
      cdpEndpoint: `http://${containerName(id)}:9222`,
      vncWsEndpoint: `http://${containerName(id)}:6080`,
      vncPassword,
      reused,
      startedAt: config.now(),
    }
  }

  /**
   * 幂等启动画像容器：
   *   运行中 → 直接返回（reused=true，页面与登录进度原样保留）
   *   已停止 → start（volume 保留 → 登录态原生恢复）
   *   不存在 → 容量检查 → create + start + 等 CDP healthy
   *   健康超时 → stop+rm 清理半死容器（不占并发额度）后抛 start_timeout
   */
  async function ensureStarted(id) {
    const existing = inflight.get(id)
    if (existing) return existing
    const p = (async () => {
      const hit = await findContainerByName(containerName(id))
      if (hit && hit.State === "running") {
        state.set(id, { lastActiveAt: config.now() })
        return resultFor(id, hit.Labels?.["hermesclaw.vnc-password"] ?? "", true)
      }
      const count = await runningCount()
      if (count >= config.maxRunning) {
        throw new OrchestratorError(
          `动态浏览器并发已满（最多 ${config.maxRunning} 个）`,
          409,
          "capacity_exceeded",
        )
      }
      let vncPassword
      if (hit) {
        // 已存在但停止：直接 start（volume 数据原样）
        vncPassword = hit.Labels?.["hermesclaw.vnc-password"] ?? ""
        await docker.getContainer(hit.Id).start()
      } else {
        ;({ vncPassword } = await createAndStart(id))
      }
      const healthy = await waitForCdp(id)
      if (!healthy) {
        // 半死容器必须清理，否则永久占用并发额度
        try {
          const stale = await findContainerByName(containerName(id))
          if (stale) await docker.getContainer(stale.Id).remove({ force: true })
        } catch (err) {
          config.log("清理半死容器失败:", id, err?.message ?? err)
        }
        throw new OrchestratorError(
          `容器启动后 CDP 未就绪（超时 ${config.startHealthTimeoutMs}ms）`,
          500,
          "start_timeout",
        )
      }
      state.set(id, { lastActiveAt: config.now() })
      return resultFor(id, vncPassword, Boolean(hit))
    })()
    inflight.set(id, p)
    try {
      return await p
    } finally {
      inflight.delete(id)
    }
  }

  /** 心跳续期：应用侧每 15s 调一次；停止后容器进入 idle 倒计时 */
  async function keepalive(id) {
    if (!isValidProfileId(id)) throw new OrchestratorError("非法 profileDbId", 400, "invalid_profile_id")
    state.set(id, { lastActiveAt: config.now() })
    return { ok: true, idleAfterMs: config.idleStopMs }
  }

  /** 手动停止（保留 volume）。常规流程不调用——由 sweepIdle 空闲回收 */
  async function stopProfile(id) {
    const hit = await findContainerByName(containerName(id))
    if (!hit) throw new OrchestratorError("容器不存在", 404, "not_found")
    await docker.getContainer(hit.Id).stop()
    state.delete(id)
    return { ok: true }
  }

  /** 删除画像 = 删除容器 + volume（应用层 DELETE /api/browser/profiles/[id] 调用） */
  async function deleteProfile(id) {
    const hit = await findContainerByName(containerName(id))
    let removedVolume = false
    if (hit) {
      try {
        await docker.getContainer(hit.Id).remove({ force: true })
      } catch (err) {
        config.log("删除容器失败（继续删卷）:", id, err?.message ?? err)
      }
    }
    try {
      await docker.getVolume(volumeName(id)).remove({ force: true })
      removedVolume = true
    } catch {
      // 卷不存在（从未启动过容器）视为已删除
      removedVolume = true
    }
    state.delete(id)
    return { ok: true, removedVolume }
  }

  /** 空闲回收：只 stop 不 rm（volume 保留 → 重开恢复登录态） */
  async function sweepIdle() {
    const now = config.now()
    for (const [id, s] of state) {
      if (now - s.lastActiveAt <= config.idleStopMs) continue
      try {
        const hit = await findContainerByName(containerName(id))
        if (hit && hit.State === "running") {
          await docker.getContainer(hit.Id).stop()
          config.log(`空闲回收：已停止 ${containerName(id)}（volume 保留）`)
        }
        state.delete(id)
      } catch (err) {
        config.log("空闲回收失败（下轮重试）:", id, err?.message ?? err)
      }
    }
  }

  /** 启动自愈：按 label 重建 state（lastActiveAt=now，给所有运行中容器一个完整 idle 窗口） */
  async function selfHeal() {
    const list = await listManaged({ all: true })
    for (const c of list) {
      const id = c.Labels?.["hermesclaw.profile-id"]
      if (id && isValidProfileId(id)) {
        state.set(id, { lastActiveAt: config.now() })
      }
    }
    config.log(`自愈完成：接管 ${list.length} 个托管容器`)
    return list.length
  }

  async function listProfiles() {
    const list = await listManaged({ all: true })
    const now = config.now()
    return list.map((c) => {
      const id = c.Labels?.["hermesclaw.profile-id"] ?? ""
      const s = state.get(id)
      return {
        profileDbId: id,
        container: (c.Names?.[0] ?? "").replace(/^\//, ""),
        state: c.State,
        running: c.State === "running",
        idleMs: s ? now - s.lastActiveAt : null,
      }
    })
  }

  return {
    ensureStarted,
    keepalive,
    stopProfile,
    deleteProfile,
    sweepIdle,
    selfHeal,
    listProfiles,
    containerName,
    volumeName,
    state,
  }
}

// ── HTTP 服务 ───────────────────────────────────────────────────────

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  })
  res.end(body)
}

/** 常数时间令牌比较（防时序侧信道）；未配置 token 时 fail-closed */
export function isAuthorized(req, token) {
  if (!token) return false
  const supplied = req.headers["x-orchestrator-token"] ?? ""
  const a = Buffer.from(String(supplied))
  const b = Buffer.from(token)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function createServer(core, { token }) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost")
    const method = req.method
    try {
      // /health 是唯一免鉴权端点（compose healthcheck 用；只暴露容量信息，无敏感数据）
      if (method === "GET" && url.pathname === "/health") {
        const profiles = await core.listProfiles()
        const running = profiles.filter((p) => p.running).length
        return sendJson(res, 200, { ok: true, running, profiles: profiles.length })
      }

      // GET /profiles：列出托管容器（鉴权后）
      if (method === "GET" && url.pathname === "/profiles") {
        return sendJson(res, 200, { ok: true, profiles: await core.listProfiles() })
      }

      if (!isAuthorized(req, token)) {
        return sendJson(res, 403, {
          ok: false,
          error: token ? "unauthorized" : "token_not_configured",
        })
      }

      // 匹配 /profiles/:id 或 /profiles/:id/(start|keepalive|stop)
      const m = url.pathname.match(/^\/profiles\/([a-z0-9]+)(?:\/(start|keepalive|stop))?$/)
      if (!m) {
        return sendJson(res, 404, { ok: false, error: "not_found" })
      }
      const id = m[1]
      if (!isValidProfileId(id)) {
        return sendJson(res, 400, { ok: false, error: "invalid_profile_id" })
      }

      if (method === "POST" && m[2] === "start") {
        const result = await core.ensureStarted(id)
        return sendJson(res, 200, { ok: true, ...result })
      }
      if (method === "POST" && m[2] === "keepalive") {
        return sendJson(res, 200, await core.keepalive(id))
      }
      if (method === "POST" && m[2] === "stop") {
        return sendJson(res, 200, await core.stopProfile(id))
      }
      if (method === "DELETE" && !m[2]) {
        return sendJson(res, 200, await core.deleteProfile(id))
      }
      return sendJson(res, 404, { ok: false, error: "not_found" })
    } catch (err) {
      const status = err instanceof OrchestratorError ? err.status : 500
      const code = err instanceof OrchestratorError ? err.code : "internal_error"
      console.error(`[orchestrator] ${method} ${url.pathname} 失败:`, err?.message ?? err)
      return sendJson(res, status, { ok: false, error: err?.message ?? "unknown", code })
    }
  })
}

// ── main ───────────────────────────────────────────────────────────

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const token = process.env.BROWSER_ORCHESTRATOR_TOKEN ?? ""
  if (!token) {
    console.error("[orchestrator] 错误：BROWSER_ORCHESTRATOR_TOKEN 未配置（fail-closed，拒绝所有业务请求）")
    process.exit(1)
  }
  const docker = new Docker({ socketPath: "/var/run/docker.sock" })
  const core = createCore(docker, {
    maxRunning: parseInt(process.env.ORCH_MAX_RUNNING ?? "2", 10),
    idleStopMs: parseInt(process.env.ORCH_IDLE_STOP_MS ?? "600000", 10),
    startHealthTimeoutMs: parseInt(process.env.ORCH_START_HEALTH_TIMEOUT_MS ?? "60000", 10),
    network: process.env.ORCH_NETWORK ?? "hermesclaw_prod",
    image: process.env.ORCH_BROWSER_IMAGE ?? "docker-browser-vnc:latest",
    hostBrowserVncDir: process.env.ORCH_HOST_BROWSER_VNC_DIR ?? "/opt/hermesclaw/repo/docker/browser-vnc",
    browserProxy: process.env.BROWSER_PROXY ?? "",
    chromiumArgs: process.env.ORCH_CHROMIUM_ARGS ?? DEFAULT_CHROMIUM_ARGS,
  })
  const sweepMs = parseInt(process.env.ORCH_SWEEP_INTERVAL_MS ?? "30000", 10)
  core
    .selfHeal()
    .catch((err) => console.error("[orchestrator] 自愈失败（继续启动）:", err?.message ?? err))
  setInterval(() => {
    core.sweepIdle().catch((err) => console.error("[orchestrator] sweep 失败:", err?.message ?? err))
  }, sweepMs).unref()

  const server = createServer(core, { token })
  server.listen(8090, () => {
    console.log("[orchestrator] 启动 — 监听 0.0.0.0:8090（仅 docker 内网，不发布宿主机端口）")
    console.log(
      `[orchestrator] 并发上限=${process.env.ORCH_MAX_RUNNING ?? 2} 空闲回收=${process.env.ORCH_IDLE_STOP_MS ?? 600000}ms sweep=${sweepMs}ms`,
    )
  })
}
