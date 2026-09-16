/**
 * Browser Orchestrator 单元测试（node:test，无外部测试框架依赖）
 *
 * 运行：npm test（docker/browser-orchestrator 目录内）
 *
 * 覆盖核心逻辑与安全防线：
 *   - profileDbId 校验（防注入）
 *   - 并发上限 409（capacity_exceeded）
 *   - 幂等 start（运行中 → 复用，不新建）
 *   - 停止容器重新 start（volume 保留 → 数据无损）
 *   - CDP 健康超时 → 清理半死容器（不占并发额度）
 *   - 空闲回收只 stop 不 rm
 *   - keepalive 续期
 *   - resize 服务端视口调整（exec xrandr --fb，NewFBSize 路径）
 *   - delete 删容器 + 删卷
 *   - fail-closed 令牌鉴权
 *   - selfHeal 按 label 重建 state
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import {
  createCore,
  createServer,
  generateVncPassword,
  isAuthorized,
  isValidProfileId,
  OrchestratorError,
} from "./index.js"

// ── fake dockerode ──────────────────────────────────────────────────

class FakeDocker {
  constructor() {
    this.containers = []
    this.volumes = new Map()
    this.createOpts = []
    this.execCalls = []
    this.execExitCode = 0
    this.restarts = 0
    this.seq = 0
  }

  async listContainers({ all = false, filters = {} } = {}) {
    let list = [...this.containers]
    if (!all) list = list.filter((c) => c.State === "running")
    if (filters.label) {
      for (const l of filters.label) {
        const [k, v] = l.split("=")
        list = list.filter((c) => (c.Labels || {})[k] === v)
      }
    }
    if (filters.name) {
      const n = filters.name[0]
      list = list.filter((c) => (c.Names || []).some((x) => x.replace(/^\//, "").includes(n)))
    }
    // 返回浅拷贝，防测试直接改内部状态
    return list.map((c) => ({ ...c, Labels: { ...(c.Labels || {}) }, Names: [...(c.Names || [])] }))
  }

  // ⚠️ getContainer/getVolume 必须同步返回句柄（与 dockerode 语义一致）：
  // index.js 里是 `docker.getContainer(id).start()` / `await docker.getVolume(n).inspect()`
  // 若这里是 async，句柄变成 Promise，属性访问变成 undefined，还会产生
  // 从未被 await 的 rejected promise（unhandledRejection）。
  getContainer(ref) {
    const c = this.containers.find(
      (x) => x.Id === ref || (x.Names || []).some((n) => n.replace(/^\//, "") === ref),
    )
    const notFound = async () => {
      throw Object.assign(new Error("no such container"), { statusCode: 404 })
    }
    if (!c) return { start: notFound, stop: notFound, remove: notFound, restart: notFound, inspect: notFound, exec: notFound }
    const self = this
    return {
      async start() {
        c.State = "running"
      },
      async stop() {
        c.State = "exited"
      },
      async restart() {
        self.restarts += 1
        c.State = "running"
      },
      async remove() {
        self.containers = self.containers.filter((x) => x !== c)
      },
      async inspect() {
        return c
      },
      async exec(opts) {
        self.execCalls.push(opts)
        const code = self.execExitCode
        return {
          async start() {
            return { end() {}, destroy() {}, on() {} }
          },
          async inspect() {
            return { Running: false, ExitCode: code }
          },
        }
      },
    }
  }

  async createContainer(opts) {
    const c = {
      Id: `cid-${++this.seq}`,
      Names: [`/${opts.name}`],
      State: "created",
      Labels: opts.Labels || {},
    }
    this.containers.push(c)
    this.createOpts.push(opts)
    return this.getContainer(c.Id)
  }

  getVolume(name) {
    const self = this
    return {
      async inspect() {
        if (!self.volumes.has(name)) {
          throw Object.assign(new Error("no such volume"), { statusCode: 404 })
        }
        return { Name: name }
      },
      async remove() {
        self.volumes.delete(name)
      },
    }
  }

  async createVolume({ Name }) {
    this.volumes.set(Name, {})
  }
}

// ── 测试工具 ────────────────────────────────────────────────────────

const PID = "clxxxxxxxxxxxxxxxxxxxx21" // 合法 cuid 形态（25 位小写字母数字）
const PID2 = "clxxxxxxxxxxxxxxxxxxxx22"

function makeCore(docker, overrides = {}) {
  return createCore(docker, {
    maxRunning: 2,
    idleStopMs: 600_000,
    startHealthTimeoutMs: 500,
    pollIntervalMs: 10,
    fetchImpl: async () => ({ ok: true }),
    log: () => {},
    ...overrides,
  })
}

// ── 工具函数 ────────────────────────────────────────────────────────

test("isValidProfileId：仅接受 20-30 位小写字母数字（防注入）", () => {
  assert.ok(isValidProfileId(PID))
  assert.ok(!isValidProfileId("short"))
  assert.ok(!isValidProfileId("CL-UPPER-CASE-XXXXXXXXX"))
  assert.ok(!isValidProfileId("../etc/passwd"))
  assert.ok(!isValidProfileId(`a;rm -rf`))
  assert.ok(!isValidProfileId(null))
})

test("generateVncPassword：恒为 8 位字母数字（VNC DES 上限）", () => {
  for (let i = 0; i < 50; i++) {
    const pw = generateVncPassword()
    assert.match(pw, /^[A-Za-z0-9]{8}$/)
  }
})

test("isAuthorized：常数时间令牌比较 + fail-closed", () => {
  const req = (token) => ({ headers: token ? { "x-orchestrator-token": token } : {} })
  assert.ok(isAuthorized(req("secret"), "secret"))
  assert.ok(!isAuthorized(req("wrong"), "secret"))
  assert.ok(!isAuthorized(req("secret"), "")) // 未配置 token → 拒绝一切
  assert.ok(!isAuthorized(req(undefined), "secret"))
})

// ── ensureStarted ──────────────────────────────────────────────────

test("ensureStarted：新建容器（含卷、标签、env、资源限制）", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  const r = await core.ensureStarted(PID)

  assert.equal(r.container, `hermes-browser-${PID}`)
  assert.equal(r.cdpEndpoint, `http://hermes-browser-${PID}:9222`)
  assert.equal(r.reused, false)
  assert.match(r.vncPassword, /^[A-Za-z0-9]{8}$/)
  assert.ok(docker.volumes.has(`hermes-browser-profile-${PID}`), "必须创建持久化卷")

  const opts = docker.createOpts[0]
  assert.equal(opts.name, `hermes-browser-${PID}`)
  assert.equal(opts.Labels["hermesclaw.profile-id"], PID)
  assert.equal(opts.Labels["hermesclaw.vnc-password"], r.vncPassword)
  const env = Object.fromEntries(opts.Env.map((e) => e.split("=")))
  assert.equal(env.PER_PROFILE_MODE, "1")
  assert.equal(env.VNC_PASSWORD, r.vncPassword)
  assert.ok(env.BROWSER_VNC_CLEAR_TOKEN.length >= 24, "必须注入应用不知道的随机隔离令牌")
  // 卷挂载
  assert.ok(
    opts.HostConfig.Binds.some((b) => b.startsWith(`hermes-browser-profile-${PID}:`)),
    "必须挂载 per-profile 卷",
  )
  // 资源限制（2026-09-14：CPU 4 核 = 宿主机全核，CFS 可压缩；内存 2G 是 7.4G 宿主硬约束）
  assert.equal(opts.HostConfig.Memory, 2 * 1024 ** 3)
  assert.equal(opts.HostConfig.NanoCpus, 4_000_000_000)
  assert.equal(opts.HostConfig.MemorySwap, 2560 * 1024 ** 2)
  assert.equal(opts.HostConfig.ShmSize, 512 * 1024 ** 2)
})

test("ensureStarted：幂等——运行中直接复用，不新建", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  const r1 = await core.ensureStarted(PID)
  const r2 = await core.ensureStarted(PID)

  assert.equal(docker.createOpts.length, 1, "第二次 start 不得再建容器")
  assert.equal(r2.reused, true)
  assert.equal(r2.vncPassword, r1.vncPassword, "复用须返回同一随机密码（label 恢复）")
})

test("ensureStarted：容器 running 但 CDP 不可达 → 重启容器自愈（绝不返回死端点）", async () => {
  const docker = new FakeDocker()
  let dead = false
  const core = makeCore(docker, {
    cdpProbeTimeoutMs: 20,
    // Chromium 死掉后（dead=true）探测失败；重启容器（restarts>0）后恢复
    fetchImpl: async () => {
      if (dead && docker.restarts === 0) throw new Error("ECONNREFUSED")
      return { ok: true }
    },
  })
  const r1 = await core.ensureStarted(PID)
  assert.equal(r1.reused, false)

  dead = true // 模拟「容器仍 running，但 Chromium 已死」
  const r2 = await core.ensureStarted(PID)
  assert.equal(r2.reused, true)
  assert.equal(docker.restarts, 1, "CDP 不可达必须重启容器自愈，而非直接复用")
  assert.equal(docker.createOpts.length, 1, "重启不得新建容器（volume = 登录态）")
})

test("ensureStarted：running 但 CDP 重启后仍不可达 → start_timeout", async () => {
  const docker = new FakeDocker()
  let dead = false
  const core = makeCore(docker, {
    cdpProbeTimeoutMs: 20,
    startHealthTimeoutMs: 150,
    fetchImpl: async () => {
      if (dead) throw new Error("ECONNREFUSED")
      return { ok: true }
    },
  })
  await core.ensureStarted(PID)
  dead = true
  await assert.rejects(
    () => core.ensureStarted(PID),
    (err) => err instanceof OrchestratorError && err.code === "start_timeout",
  )
  assert.equal(docker.restarts, 1)
})

test("ensureStarted：已停止容器重新 start（volume 数据无损）", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  await core.ensureStarted(PID)
  await docker.getContainer(`hermes-browser-${PID}`).stop()

  const r = await core.ensureStarted(PID)
  assert.equal(docker.createOpts.length, 1, "不得新建容器（会丢 volume）")
  assert.equal(r.reused, true)
  assert.equal(
    (await docker.listContainers({ all: true })).find((c) =>
      c.Names.includes(`/${`hermes-browser-${PID}`}`),
    ).State,
    "running",
  )
})

test("ensureStarted：并发上限满 → 409 capacity_exceeded", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  await core.ensureStarted(PID)
  await core.ensureStarted(PID2)

  await assert.rejects(
    () => core.ensureStarted("clxxxxxxxxxxxxxxxxxxxx23"),
    (err) => err instanceof OrchestratorError && err.status === 409 && err.code === "capacity_exceeded",
  )
})

test("ensureStarted：CDP 健康超时 → 清理半死容器，不占并发额度", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker, {
    fetchImpl: async () => {
      throw new Error("unreachable")
    },
    startHealthTimeoutMs: 100,
    pollIntervalMs: 10,
  })

  await assert.rejects(
    () => core.ensureStarted(PID),
    (err) => err.code === "start_timeout",
  )
  assert.equal(
    (await docker.listContainers({ all: true })).filter((c) => c.Names.includes(`/${`hermes-browser-${PID}`}`)).length,
    0,
    "半死容器必须被清理",
  )

  // 清理后额度可用：再次 start（fetch 恢复）应成功
  const core2 = makeCore(docker)
  const r = await core2.ensureStarted(PID)
  assert.equal(r.reused, false)
})

test("ensureStarted：同一画像并发 start 去重（in-flight 复用）", async () => {
  const docker = new FakeDocker()
  let starts = 0
  // gate 提前创建：无论 createContainer 是否已执行，release 都安全
  let release
  const gate = new Promise((r) => (release = r))
  const slowDocker = {
    listContainers: docker.listContainers.bind(docker),
    getContainer: docker.getContainer.bind(docker),
    getVolume: docker.getVolume.bind(docker),
    createVolume: docker.createVolume.bind(docker),
    async createContainer(opts) {
      starts += 1
      await gate
      return docker.createContainer(opts)
    },
  }
  const core = makeCore(slowDocker)
  const p1 = core.ensureStarted(PID)
  const p2 = core.ensureStarted(PID)
  release()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(starts, 1, "并发去重：只建一次")
  assert.equal(r1.container, r2.container)
})

// ── keepalive / sweepIdle ──────────────────────────────────────────

test("keepalive 续期：空闲回收只 stop 不 rm，keepalive 阻止回收", async () => {
  const docker = new FakeDocker()
  let clock = 0
  const core = makeCore(docker, { now: () => clock })
  await core.ensureStarted(PID) // lastActiveAt = 0
  await core.ensureStarted(PID2) // lastActiveAt = 0

  // 模拟 1 分钟后：PID 用户持续心跳，PID2 用户消失（lastActiveAt 停在 0）
  clock += 60_000
  await core.keepalive(PID) // PID lastActiveAt = 60_000
  // 再过 550 秒：PID 空闲 550s < 600s 阈值；PID2 空闲 610s > 阈值
  clock += 550_000
  await core.sweepIdle()

  const all = await docker.listContainers({ all: true })
  const byName = (id) => all.find((c) => c.Names.includes(`/hermes-browser-${id}`))
  assert.equal(byName(PID).State, "running", "有心跳的容器不得回收")
  assert.equal(byName(PID2).State, "exited", "无心跳容器应被 stop")
  assert.ok(byName(PID2), "只 stop 不 rm（volume 数据保留）")
  assert.ok(docker.volumes.has(`hermes-browser-profile-${PID2}`), "卷必须保留")
})

// ── resizeProfile ──────────────────────────────────────────────────

test("resizeProfile：exec xrandr --fb（服务端视口调整，NewFBSize 推给 noVNC）", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  await core.ensureStarted(PID)

  const r = await core.resizeProfile(PID, 960, 720)
  assert.equal(r.ok, true)
  assert.equal(r.container, `hermes-browser-${PID}`)
  assert.equal(r.width, 960)
  assert.equal(r.height, 720)

  assert.equal(docker.execCalls.length, 1)
  assert.deepEqual(docker.execCalls[0].Cmd, [
    "/usr/bin/xrandr",
    "--display",
    ":99",
    "--fb",
    "960x720",
  ])
  assert.equal(docker.execCalls[0].AttachStdin, false, "纯命令执行，不挂 stdin")
})

test("resizeProfile：分辨率越界/非法 → 400 invalid_resolution（不触达 docker）", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  await core.ensureStarted(PID)

  const badCases = [
    [100, 720], // w 低于下限
    [5000, 720], // w 高于上限
    [960, 100], // h 低于下限
    [960, 0],
    [NaN, 720],
    [Infinity, 720],
    [undefined, undefined],
    ["abc", 720],
  ]
  for (const [w, h] of badCases) {
    await assert.rejects(
      () => core.resizeProfile(PID, w, h),
      (err) =>
        err instanceof OrchestratorError && err.status === 400 && err.code === "invalid_resolution",
      `${w}x${h} 必须被拒绝`,
    )
  }
  assert.equal(docker.execCalls.length, 0, "校验失败不得触达 docker exec")
})

test("resizeProfile：容器不存在 → 404；存在但未运行 → 409", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  await core.ensureStarted(PID)
  await docker.getContainer(`hermes-browser-${PID}`).stop()

  await assert.rejects(
    () => core.resizeProfile("clxxxxxxxxxxxxxxxxxxxx99", 960, 720),
    (err) => err instanceof OrchestratorError && err.status === 404 && err.code === "not_found",
  )
  await assert.rejects(
    () => core.resizeProfile(PID, 960, 720),
    (err) => err instanceof OrchestratorError && err.status === 409 && err.code === "not_running",
  )
  assert.equal(docker.execCalls.length, 0)
})

test("resizeProfile：xrandr 退出码非 0 → 500 resize_failed", async () => {
  const docker = new FakeDocker()
  docker.execExitCode = 1
  const core = makeCore(docker)
  await core.ensureStarted(PID)

  await assert.rejects(
    () => core.resizeProfile(PID, 960, 720),
    (err) => err instanceof OrchestratorError && err.status === 500 && err.code === "resize_failed",
  )
})

// ── deleteProfile ──────────────────────────────────────────────────

test("deleteProfile：删容器 + 删卷（用户'删除已保存登录信息'落地）", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  await core.ensureStarted(PID)

  const r = await core.deleteProfile(PID)
  assert.equal(r.ok, true)
  assert.equal((await docker.listContainers({ all: true })).length, 0, "容器必须删除")
  assert.ok(!docker.volumes.has(`hermes-browser-profile-${PID}`), "卷必须删除")
})

test("deleteProfile：容器/卷不存在时不抛错（幂等）", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  const r = await core.deleteProfile(PID)
  assert.equal(r.ok, true)
})

// ── selfHeal ───────────────────────────────────────────────────────

test("selfHeal：按 label 重建 state（orchestrator 重启后接管）", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  await core.ensureStarted(PID)
  await core.ensureStarted(PID2)
  // 模拟 orchestrator 重启：state 清空，容器仍在跑
  core.state.clear()

  const core2 = makeCore(docker)
  const count = await core2.selfHeal()
  assert.equal(count, 2)
  assert.ok(core2.state.has(PID))
  assert.ok(core2.state.has(PID2))
  // 自愈后立刻 sweep 不误杀（lastActiveAt=now，给完整 idle 窗口）
  await core2.sweepIdle()
  assert.equal((await docker.listContainers()).length, 2, "自愈后不得立即回收")
})

// ── HTTP 层 ────────────────────────────────────────────────────────

import * as http from "node:http"

function request(server, method, path, token, json) {
  return new Promise((resolve, reject) => {
    const addr = server.address()
    const payload = json === undefined ? null : JSON.stringify(json)
    const r = http.request(
      {
        host: "127.0.0.1",
        port: addr.port,
        method,
        path,
        headers: {
          ...(token ? { "x-orchestrator-token": token } : {}),
          ...(payload
            ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        let raw = ""
        res.on("data", (d) => (raw += d))
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(raw || "{}") }))
      },
    )
    r.on("error", reject)
    r.end(payload)
  })
}

test("HTTP：/health 免鉴权；业务端点 fail-closed + 令牌", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  const server = createServer(core, { token: "secret" })
  await new Promise((r) => server.listen(0, r))

  try {
    const health = await request(server, "GET", "/health")
    assert.equal(health.status, 200)
    assert.equal(health.body.ok, true)

    // 无 token → 403
    const noAuth = await request(server, "POST", `/profiles/${PID}/start`)
    assert.equal(noAuth.status, 403)

    // 错 token → 403
    const wrongAuth = await request(server, "POST", `/profiles/${PID}/start`, "wrong")
    assert.equal(wrongAuth.status, 403)

    // 合法 token → 200
    const ok = await request(server, "POST", `/profiles/${PID}/start`, "secret")
    assert.equal(ok.status, 200)
    assert.equal(ok.body.ok, true)
    assert.equal(ok.body.container, `hermes-browser-${PID}`)

    // 非法 profileDbId → 400
    const bad = await request(server, "POST", "/profiles/../../etc/start", "secret")
    assert.equal(bad.status, 404)

    const bad2 = await request(server, "POST", "/profiles/shortid/start", "secret")
    assert.equal(bad2.status, 400)

    // resize：非对象 body → 400 invalid_body；合法 body → 200；非法分辨率 → 400
    const badBody = await request(server, "POST", `/profiles/${PID}/resize`, "secret", "i-am-a-string")
    assert.equal(badBody.status, 400)
    assert.equal(badBody.body.error, "invalid_body")

    const okResize = await request(server, "POST", `/profiles/${PID}/resize`, "secret", {
      width: 960,
      height: 720,
    })
    assert.equal(okResize.status, 200)
    assert.equal(okResize.body.ok, true)
    assert.equal(okResize.body.width, 960)
    assert.equal(okResize.body.height, 720)

    const badRes = await request(server, "POST", `/profiles/${PID}/resize`, "secret", {
      width: 9999,
      height: 720,
    })
    assert.equal(badRes.status, 400)
    assert.equal(badRes.body.code, "invalid_resolution")

    // keepalive / DELETE
    const ka = await request(server, "POST", `/profiles/${PID}/keepalive`, "secret")
    assert.equal(ka.status, 200)
    const del = await request(server, "DELETE", `/profiles/${PID}`, "secret")
    assert.equal(del.status, 200)
    assert.equal(del.body.removedVolume, true)
  } finally {
    server.close()
  }
})

test("HTTP：token 未配置 → 业务请求全部 403（fail-closed）", async () => {
  const docker = new FakeDocker()
  const core = makeCore(docker)
  const server = createServer(core, { token: "" })
  await new Promise((r) => server.listen(0, r))
  try {
    const res = await request(server, "POST", `/profiles/${PID}/start`)
    assert.equal(res.status, 403)
    assert.equal(res.body.error, "token_not_configured")
  } finally {
    server.close()
  }
})
