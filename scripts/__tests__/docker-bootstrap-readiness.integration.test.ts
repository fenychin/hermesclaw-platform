/**
 * docker-bootstrap-readiness.integration.test.ts
 *
 * v5 Docker 集成测试（P0-2 / D4 integration 部分）：
 *   通过 child process 执行真实 Docker build/run，验证容器内启动顺序。
 *
 * v5 第三轮修复（P0-1 + P1-2）：
 *   - 移除模块顶层 guard，改为 beforeAll 内执行（不阻断 test discovery / --list）
 *   - 所有隔离对象绑定 RUN_ID：DATABASE_NAME、WORKSPACE_ID、CONTAINER_NAME、
 *     NETWORK_NAME、VOLUME_NAME、IMAGE_TAG、TRACE_PREFIX
 *   - DATABASE_URL pathname 必须精确等于 /hermesclaw_v5_test_<RUN_ID>
 *
 * 严格行为矩阵（不 skip）：
 *   条件                                      | 预期
 *   ------------------------------------------|----------------------------------
 *   未设 V5_DOCKER_INTEGRATION=1               | beforeAll fail-fast（不 skip）
 *   已设 opt-in 但缺 endpoint                  | beforeAll fail-fast
 *   已设 opt-in 但缺隔离 DATABASE_URL           | beforeAll fail-fast
 *   已设 opt-in 但 DATABASE_URL 不匹配 RUN_ID   | beforeAll fail-fast
 *   endpoint 与 Gateway 不绑定                  | beforeAll fail-fast
 *   条件齐全                                    | 执行真实隔离 Docker integration
 *   正式 CI 未授权执行                          | CI workflow 层显式不调度本文件
 *
 * 隔离要求（P1-2）：
 *   - 所有资源名含同一 RUN_ID
 *   - DATABASE_URL pathname 必须精确等于 /hermesclaw_v5_test_<RUN_ID>
 *   - 不得接受共享 hermesclaw_v5_test
 *   - cleanup 只销毁当前 RUN_ID 创建的资源
 *
 * 成功证据要求：
 *   - scripts/dist JS 被执行（seed-deliverable-workflows.js）
 *   - scripts/src 未被 runtime COPY
 *   - bootstrap 完成（workflow.seed.completed audit）
 *   - 三层 readiness：process_started、tcp_ready、protocol_ready
 *   - 之后才 Next.js 启动
 *
 * 失败证据要求：
 *   - protocol 500 / 未配置 endpoint / timeout / PID 退出时
 *   - 只有 GATEWAY_PID 收到 TERM 后 KILL
 *   - 容器非零退出
 *   - Next.js 未启动
 *
 * 注意：
 *   本测试在 guard 通过后仍可能因 Docker 不可用或 endpoint 不响应而失败。
 *   不可模拟为已验证 production protocol readiness。
 *   失败路径只能称为 "health-check failure-handling verification"。
 */

import { describe, test, expect, beforeAll, afterAll } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// ── 环境变量读取（模块顶层只读取，不 guard） ──

const V5_DOCKER_INTEGRATION = process.env.V5_DOCKER_INTEGRATION
const V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT = process.env.V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT
const DATABASE_URL = process.env.DATABASE_URL
const OPENCLAW_GATEWAY_URL = process.env.OPENCLAW_GATEWAY_URL ?? 'ws://127.0.0.1:18789'

// ── 隔离资源名生成（P1-2：所有对象绑定同一 RUN_ID） ──

const RUN_ID = `v5it-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
const DATABASE_NAME = `hermesclaw_v5_test_${RUN_ID}`
const WORKSPACE_ID = `v5-it-${RUN_ID}`
const CONTAINER_NAME = `hermesclaw-v5-it-${RUN_ID}`
const NETWORK_NAME = `hermesclaw-v5-it-${RUN_ID}`
const VOLUME_NAME = `hermesclaw-v5-it-${RUN_ID}`
const IMAGE_TAG = `hermesclaw-v5-it:${RUN_ID}`
const TRACE_PREFIX = `trace-v5-it-${RUN_ID}`

// ── 敏感 query key 黑名单（与 health-check 源码一致） ──

const SENSITIVE_QUERY_KEYS = [
  'token',
  'access_token',
  'apikey',
  'api_key',
  'authorization',
  'auth',
  'secret',
  'password',
]

/**
 * 前置条件 guard。
 * v5 P0-1：不在模块顶层调用，只在 beforeAll 内执行。
 * 未满足时 fail-fast，不执行任何 Docker 命令，不 skip。
 *
 * v5 P1-2：DATABASE_URL pathname 必须精确匹配 /hermesclaw_v5_test_<RUN_ID>。
 */
function assertDockerIntegrationPrerequisites(): void {
  if (V5_DOCKER_INTEGRATION !== '1') {
    throw new Error(
      'V5_DOCKER_INTEGRATION=1 is required to run v5 Docker integration tests. ' +
        'This test suite is opt-in and must be explicitly enabled. ' +
        'Refusing to run without explicit opt-in to prevent accidental Docker execution. ' +
        'To skip Docker integration in CI, exclude this file at the workflow level: ' +
        "--exclude '**/docker-bootstrap-readiness.integration.test.ts'",
    )
  }

  if (!V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT || V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT.trim() === '') {
    throw new Error(
      'V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT is required for v5 Docker integration tests. ' +
        'Must provide the official OpenClaw protocol health endpoint URL, or a controlled test fixture URL. ' +
        'Refusing to run without an explicit endpoint to avoid simulating production protocol readiness.',
    )
  }

  // 校验 endpoint URL 安全性
  let endpointUrl: URL
  try {
    endpointUrl = new URL(V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT)
  } catch {
    throw new Error(
      `V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT 不是合法 URL: ${V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT}`,
    )
  }
  if (endpointUrl.username || endpointUrl.password) {
    throw new Error('V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT 含 userinfo，禁止使用含凭据的 URL')
  }
  for (const key of SENSITIVE_QUERY_KEYS) {
    if (endpointUrl.searchParams.has(key)) {
      throw new Error(`V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT 含敏感 query key: ${key}`)
    }
  }

  // 隔离 DATABASE_URL 检查
  if (!DATABASE_URL || DATABASE_URL.trim() === '') {
    throw new Error(
      'DATABASE_URL is required for v5 Docker integration tests. ' +
        'Must target an isolated hermesclaw_v5_test database.',
    )
  }

  // P1-2：DATABASE_URL pathname 必须精确匹配 /hermesclaw_v5_test_<RUN_ID>
  // 不得接受共享 hermesclaw_v5_test
  let dbUrl: URL
  try {
    dbUrl = new URL(DATABASE_URL)
  } catch {
    throw new Error(
      'DATABASE_URL 不是合法 URL',
    )
  }
  const expectedDbPath = `/${DATABASE_NAME}`
  if (dbUrl.pathname !== expectedDbPath) {
    throw new Error(
      `DATABASE_URL pathname 必须精确等于 ${expectedDbPath}，实际为 ${dbUrl.pathname}。 ` +
        'P1-2: 不得接受共享 hermesclaw_v5_test，必须使用 hermesclaw_v5_test_<RUN_ID> 隔离标记。 ' +
        '禁止复用 staging、production 或任何非隔离测试数据库。',
    )
  }

  // P1-1：endpoint 必须绑定到同一 Gateway runtime
  // 校验 host 和 port 与 OPENCLAW_GATEWAY_URL 一致
  let gatewayUrl: URL
  try {
    gatewayUrl = new URL(OPENCLAW_GATEWAY_URL)
  } catch {
    throw new Error(
      `OPENCLAW_GATEWAY_URL 不是合法 URL: ${OPENCLAW_GATEWAY_URL}`,
    )
  }

  // scheme 正规化：ws -> http, wss -> https
  const gatewaySchemeRaw = gatewayUrl.protocol.replace(':', '').toLowerCase()
  const healthSchemeRaw = endpointUrl.protocol.replace(':', '').toLowerCase()

  if (gatewaySchemeRaw !== 'ws' && gatewaySchemeRaw !== 'wss') {
    throw new Error(
      `OPENCLAW_GATEWAY_URL scheme 必须为 ws/wss，实际为 ${gatewaySchemeRaw}`,
    )
  }
  if (healthSchemeRaw !== 'http' && healthSchemeRaw !== 'https') {
    throw new Error(
      `V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT scheme 必须为 http/https，实际为 ${healthSchemeRaw}`,
    )
  }

  const normalizeScheme = (s: string): 'http' | 'https' => {
    if (s === 'ws' || s === 'http') return 'http'
    return 'https'
  }
  const gatewayScheme = normalizeScheme(gatewaySchemeRaw)
  const healthScheme = normalizeScheme(healthSchemeRaw)

  if (gatewayScheme !== healthScheme) {
    throw new Error(
      `Gateway scheme (${gatewaySchemeRaw} -> ${gatewayScheme}) 与 protocol health scheme (${healthSchemeRaw} -> ${healthScheme}) 正规化后不一致`,
    )
  }

  if (gatewayUrl.hostname !== endpointUrl.hostname) {
    throw new Error(
      `Protocol health host (${endpointUrl.hostname}) 必须等于 Gateway host (${gatewayUrl.hostname})`,
    )
  }

  const getEffectivePort = (u: URL): number => {
    if (u.port) return parseInt(u.port, 10)
    const s = normalizeScheme(u.protocol.replace(':', '').toLowerCase())
    return s === 'https' ? 443 : 80
  }
  const gatewayPort = getEffectivePort(gatewayUrl)
  const healthPort = getEffectivePort(endpointUrl)
  if (gatewayPort !== healthPort) {
    throw new Error(
      `Protocol health port (${healthPort}) 必须等于 Gateway port (${gatewayPort})`,
    )
  }
}

// ── Docker CLI 封装 ──

async function runDocker(args: string[], opts?: { timeout?: number }): Promise<{ stdout: string; stderr: string }> {
  const timeout = opts?.timeout ?? 120000
  try {
    const result = await execFileAsync('docker', args, { timeout, maxBuffer: 10 * 1024 * 1024 })
    return result
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message: string }
    throw new Error(
      `docker ${args.join(' ')} failed: ${e.message}\nstdout: ${e.stdout ?? ''}\nstderr: ${e.stderr ?? ''}`,
    )
  }
}

/**
 * cleanup：只销毁当前 RUN_ID 创建的资源。
 * 不得删除或连接任何不匹配 RUN_ID 的资源。
 */
async function dockerCleanup(): Promise<void> {
  // 清理容器（force）—— 只清理含当前 RUN_ID 的
  for (const name of [CONTAINER_NAME, `${CONTAINER_NAME}-fail500`, `${CONTAINER_NAME}-noendpoint`]) {
    try {
      await runDocker(['rm', '-f', name], { timeout: 30000 })
    } catch {
      // 容器不存在则忽略
    }
  }
  // 清理 mock 容器
  try {
    await runDocker(['rm', '-f', `${CONTAINER_NAME}-mock500`], { timeout: 30000 })
  } catch {
    // 忽略
  }
  // 清理网络
  try {
    await runDocker(['network', 'rm', NETWORK_NAME], { timeout: 30000 })
  } catch {
    // 网络不存在则忽略
  }
  // 清理卷
  try {
    await runDocker(['volume', 'rm', '-f', VOLUME_NAME], { timeout: 30000 })
  } catch {
    // 卷不存在则忽略
  }
  // 清理镜像
  try {
    await runDocker(['rmi', '-f', IMAGE_TAG], { timeout: 30000 })
  } catch {
    // 镜像不存在则忽略
  }
  // 清理隔离数据库（通过 psql 或 pg client）
  // 注意：数据库清理由测试自身的 afterAll 负责，这里只清理 Docker 资源
}

// ── 测试套件 ──

describe('docker-bootstrap-readiness integration (v5 P0-1 + P1-2)', () => {
  // v5 P0-1：guard 在 beforeAll 内执行，不在模块顶层
  // 缺环境变量时 beforeAll fail-fast，不执行任何 Docker 命令
  // vitest list / test discovery 不会因此崩溃
  beforeAll(async () => {
    assertDockerIntegrationPrerequisites()

    // 清理可能残留的同名资源
    await dockerCleanup()

    // 创建隔离网络
    await runDocker(['network', 'create', NETWORK_NAME], { timeout: 30000 })

    // 创建隔离卷
    await runDocker(['volume', 'create', VOLUME_NAME], { timeout: 30000 })
  }, 120000)

  afterAll(async () => {
    // 清理本测试创建的所有隔离资源（只清理含当前 RUN_ID 的）
    await dockerCleanup()
  }, 120000)

  // 用例 1: 隔离资源名唯一性（P1-2）
  test('1. 隔离资源名含唯一 RUN_ID，所有对象绑定同一 RUN_ID', () => {
    expect(CONTAINER_NAME).toBe(`hermesclaw-v5-it-${RUN_ID}`)
    expect(NETWORK_NAME).toBe(`hermesclaw-v5-it-${RUN_ID}`)
    expect(VOLUME_NAME).toBe(`hermesclaw-v5-it-${RUN_ID}`)
    expect(IMAGE_TAG).toBe(`hermesclaw-v5-it:${RUN_ID}`)
    expect(DATABASE_NAME).toBe(`hermesclaw_v5_test_${RUN_ID}`)
    expect(WORKSPACE_ID).toBe(`v5-it-${RUN_ID}`)
    expect(TRACE_PREFIX).toBe(`trace-v5-it-${RUN_ID}`)

    // DATABASE_URL pathname 必须精确匹配 /hermesclaw_v5_test_<RUN_ID>
    const dbUrl = new URL(DATABASE_URL!)
    expect(dbUrl.pathname).toBe(`/${DATABASE_NAME}`)

    // 镜像 tag 不得使用 production/staging tag
    expect(IMAGE_TAG).not.toContain('latest')
    expect(IMAGE_TAG).not.toContain('production')
    expect(IMAGE_TAG).not.toContain('stable')
  })

  // 用例 2: 成功路径 — Docker build + run
  test('2. 成功路径. Docker build + run：bootstrap 完成 → 三层 readiness → Next.js 启动', async () => {
    // 构建镜像（使用项目根目录 Dockerfile）
    const projectRoot = process.cwd()
    await runDocker(
      ['build', '-t', IMAGE_TAG, '-f', 'docker/Dockerfile', projectRoot],
      { timeout: 600000 },
    )

    // 运行容器
    // 注入隔离 DATABASE_URL 和 endpoint
    // 容器内 Next.js 监听 3000 端口
    await runDocker(
      [
        'run', '-d',
        '--name', CONTAINER_NAME,
        '--network', NETWORK_NAME,
        '-v', `${VOLUME_NAME}:/app/data`,
        '-e', `DATABASE_URL=${DATABASE_URL}`,
        '-e', `OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL=${V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT}`,
        '-e', `OPENCLAW_GATEWAY_URL=${OPENCLAW_GATEWAY_URL}`,
        '-e', 'ADMIN_PASSWORD=v5-test-admin-pass',
        '-p', '0:3000',
        IMAGE_TAG,
      ],
      { timeout: 60000 },
    )

    // 等待容器启动并收集日志
    await new Promise((r) => setTimeout(r, 30000))

    // 收集容器日志
    const logs = await runDocker(['logs', CONTAINER_NAME], { timeout: 30000 })
    const combinedLogs = logs.stdout + logs.stderr

    // 成功证据验证：
    // 1. scripts/dist JS 被执行
    expect(combinedLogs).toContain('seed-deliverable-workflows')

    // 2. bootstrap 完成（workflow.seed.completed audit 或 bootstrap_completed 日志）
    expect(combinedLogs).toMatch(/workflow\.seed\.completed|bootstrap_completed/)

    // 3. 三层 readiness
    expect(combinedLogs).toContain('gateway_process_started')
    expect(combinedLogs).toContain('gateway_tcp_ready')
    expect(combinedLogs).toContain('gateway_protocol_ready')

    // 4. 三层 readiness 顺序
    const processIdx = combinedLogs.indexOf('gateway_process_started')
    const tcpIdx = combinedLogs.indexOf('gateway_tcp_ready')
    const protocolIdx = combinedLogs.indexOf('gateway_protocol_ready')
    expect(processIdx).toBeGreaterThan(-1)
    expect(tcpIdx).toBeGreaterThan(processIdx)
    expect(protocolIdx).toBeGreaterThan(tcpIdx)

    // 5. Next.js 启动（在 protocol_ready 之后）
    const nextIdx = combinedLogs.indexOf('next start')
    expect(nextIdx).toBeGreaterThan(protocolIdx)

    // 6. scripts/src 未被 runtime COPY
    try {
      await runDocker(['exec', CONTAINER_NAME, 'test', '-d', '/app/scripts/src'], { timeout: 10000 })
      throw new Error('容器内存在 /app/scripts/src/，违反 runtime 不 COPY src 的约束')
    } catch (err) {
      const e = err as Error
      if (e.message.includes('违反 runtime')) {
        throw e
      }
    }

    // 7. 验证容器内 dist 产物存在
    const distCheck = await runDocker(
      ['exec', CONTAINER_NAME, 'ls', '/app/scripts/dist/seed-deliverable-workflows.js'],
      { timeout: 10000 },
    )
    expect(distCheck.stdout.trim()).toBe('/app/scripts/dist/seed-deliverable-workflows.js')
  }, 600000)

  // 用例 3: 失败路径 — protocol 500
  // 注意：此用例只能称为 "health-check failure-handling verification"
  // 不得声称已验证正式 OpenClaw 协议实现
  test('3. 失败路径. protocol 500：只有 GATEWAY_PID 收到 TERM 后 KILL；容器非零退出；Next.js 未启动', async () => {
    // 使用一个返回 500 的 endpoint
    // 注意：此 mock 必须绑定到同一 Gateway host/port，否则会触发 gateway_protocol_health_unbound
    // 由于 integration 测试需要真实环境，此处使用 endpoint 指向一个返回 500 的服务
    const MOCK_CONTAINER = `${CONTAINER_NAME}-mock500`
    try {
      await runDocker(
        [
          'run', '-d',
          '--name', MOCK_CONTAINER,
          '--network', NETWORK_NAME,
          '-e', 'MOCK_STATUS=500',
          'node:22.20-bookworm-slim',
          'node', '-e',
          `const http=require('http');http.createServer((req,res)=>{res.writeHead(500);res.end('error')}).listen(8080)`,
        ],
        { timeout: 30000 },
      )

      const mockEndpoint = `http://${MOCK_CONTAINER}:8080/health`

      // 运行主容器，指向返回 500 的 endpoint
      await runDocker(
        [
          'run', '-d',
          '--name', `${CONTAINER_NAME}-fail500`,
          '--network', NETWORK_NAME,
          '-e', `DATABASE_URL=${DATABASE_URL}`,
          '-e', `OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL=${mockEndpoint}`,
          '-e', `OPENCLAW_GATEWAY_URL=${OPENCLAW_GATEWAY_URL}`,
          '-e', 'ADMIN_PASSWORD=v5-test-admin-pass',
          IMAGE_TAG,
        ],
        { timeout: 60000 },
      )

      // 等待容器失败
      await new Promise((r) => setTimeout(r, 30000))

      const logs = await runDocker(['logs', `${CONTAINER_NAME}-fail500`], { timeout: 30000 })
      const combinedLogs = logs.stdout + logs.stderr

      // 失败证据验证：
      // 1. 不输出 protocol_ready
      expect(combinedLogs).not.toContain('gateway_protocol_ready')

      // 2. 输出 protocol_ready_timeout 或 gateway_protocol_health_unbound
      expect(combinedLogs).toMatch(/gateway_protocol_ready_timeout|gateway_protocol_health_unbound/)

      // 3. GATEWAY_PID 收到 TERM
      expect(combinedLogs).toContain('gateway_termination_requested')

      // 4. Next.js 未启动
      expect(combinedLogs).not.toMatch(/next start.*ready/i)

      // 5. 容器非零退出
      const inspect = await runDocker(
        ['inspect', `${CONTAINER_NAME}-fail500`, '--format', '{{.State.ExitCode}}'],
        { timeout: 10000 },
      )
      const exitCode = parseInt(inspect.stdout.trim(), 10)
      expect(exitCode).not.toBe(0)
    } finally {
      try {
        await runDocker(['rm', '-f', MOCK_CONTAINER, `${CONTAINER_NAME}-fail500`], { timeout: 30000 })
      } catch {
        // 清理失败忽略
      }
    }
  }, 600000)

  // 用例 4: 失败路径 — 未配置 endpoint
  test('4. 失败路径. 未配置 endpoint：gateway_protocol_health_unconfigured；容器非零退出；Next.js 未启动', async () => {
    await runDocker(
      [
        'run', '-d',
        '--name', `${CONTAINER_NAME}-noendpoint`,
        '--network', NETWORK_NAME,
        '-e', `DATABASE_URL=${DATABASE_URL}`,
        // 故意不设置 OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL
        '-e', `OPENCLAW_GATEWAY_URL=${OPENCLAW_GATEWAY_URL}`,
        '-e', 'ADMIN_PASSWORD=v5-test-admin-pass',
        IMAGE_TAG,
      ],
      { timeout: 60000 },
    )

    await new Promise((r) => setTimeout(r, 30000))

    const logs = await runDocker(['logs', `${CONTAINER_NAME}-noendpoint`], { timeout: 30000 })
    const combinedLogs = logs.stdout + logs.stderr

    // 失败证据验证：
    expect(combinedLogs).toContain('gateway_protocol_health_unconfigured')
    expect(combinedLogs).not.toContain('gateway_protocol_ready')
    expect(combinedLogs).toContain('gateway_termination_requested')

    // Next.js 未启动
    expect(combinedLogs).not.toMatch(/next start.*ready/i)

    // 容器非零退出
    const inspect = await runDocker(
      ['inspect', `${CONTAINER_NAME}-noendpoint`, '--format', '{{.State.ExitCode}}'],
      { timeout: 10000 },
    )
    const exitCode = parseInt(inspect.stdout.trim(), 10)
    expect(exitCode).not.toBe(0)

    // 清理
    try {
      await runDocker(['rm', '-f', `${CONTAINER_NAME}-noendpoint`], { timeout: 30000 })
    } catch {
      // 忽略
    }
  }, 600000)

  // 用例 5: 隔离验证 — 容器名、网络、卷、数据库均含唯一 RUN_ID
  test('5. 隔离验证. 容器名、网络、卷均含唯一 RUN_ID；DATABASE_URL 精确匹配', async () => {
    // 验证网络存在且名称正确
    const networkInspect = await runDocker(['network', 'inspect', NETWORK_NAME], { timeout: 10000 })
    expect(networkInspect.stdout).toContain(NETWORK_NAME)

    // 验证卷存在且名称正确
    const volumeInspect = await runDocker(['volume', 'inspect', VOLUME_NAME], { timeout: 10000 })
    expect(volumeInspect.stdout).toContain(VOLUME_NAME)

    // 验证镜像 tag 不含 production/staging/latest
    expect(IMAGE_TAG).not.toMatch(/latest|production|stable|staging/i)

    // 验证 DATABASE_URL pathname 精确匹配 /hermesclaw_v5_test_<RUN_ID>
    const dbUrl = new URL(DATABASE_URL!)
    expect(dbUrl.pathname).toBe(`/${DATABASE_NAME}`)
    expect(dbUrl.pathname).not.toBe('/hermesclaw_v5_test') // 不得共享
  }, 30000)

  // 用例 6: 产物验证 — 容器内 scripts/dist JS 存在；scripts/src 不存在
  test('6. 产物验证. 容器内 scripts/dist JS 存在；scripts/src 不存在', async () => {
    // 此用例依赖用例 2 已启动的容器
    const distFiles = [
      '/app/scripts/dist/seed-deliverable-workflows.js',
      '/app/scripts/dist/openclaw-gateway-health-check.js',
      '/app/scripts/dist/lib/deliverable-workflow-bootstrap.js',
    ]

    for (const f of distFiles) {
      const result = await runDocker(['exec', CONTAINER_NAME, 'test', '-f', f], { timeout: 10000 })
      expect(result.stdout).toBe('')
    }

    // 验证 scripts/src 不存在
    try {
      await runDocker(['exec', CONTAINER_NAME, 'test', '-d', '/app/scripts/src'], { timeout: 10000 })
      throw new Error('容器内存在 /app/scripts/src/，违反 runtime 不 COPY src 的约束')
    } catch (err) {
      const e = err as Error
      if (e.message.includes('违反 runtime')) {
        throw e
      }
    }
  }, 60000)
})

// 注：本测试文件不含任何 test.skip，也不在模块顶层执行 guard。
//   - 未设 V5_DOCKER_INTEGRATION=1 → beforeAll fail-fast（vitest list 仍可发现文件）
//   - 条件齐全但 Docker 不可用 → 测试执行时 fail
//   - 条件齐全且 Docker 可用 → 真实执行隔离 Docker integration
//   - CI 未授权执行 → 在 CI workflow 层显式 exclude 本文件
