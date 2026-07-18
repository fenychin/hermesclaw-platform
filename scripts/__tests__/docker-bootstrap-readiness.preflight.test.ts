/**
 * docker-bootstrap-readiness.preflight.test.ts
 *
 * v5 Docker integration 前置条件检查（P0-3 修复）：
 *   单一 guard test，始终运行（不 skip）。
 *   缺授权时 1 个 fail，报精确缺失环境变量。
 *
 * v5 第三轮修复：
 *   - 删除"缺环境变量时五个预期失败测试"的设计
 *   - 改为单一测试，调用 assertDockerIntegrationPrerequisites()
 *   - guard 按 7 项顺序检查，首次失败时抛出精确、脱敏的错误
 *
 * 行为矩阵：
 *   条件                                      | 预期
 *   ------------------------------------------|----------------------------------
 *   未设 V5_DOCKER_INTEGRATION=1               | 1 个 test fail，报精确缺失环境变量
 *   已设 opt-in 但缺 endpoint                  | 1 个 test fail
 *   已设 opt-in 但缺隔离 DATABASE_URL           | 1 个 test fail
 *   已设 opt-in 但 DATABASE_URL 不匹配 RUN_ID   | 1 个 test fail
 *   已设 opt-in 但 endpoint URL 含敏感信息      | 1 个 test fail
 *   已设 opt-in 但 endpoint 不绑定 Gateway      | 1 个 test fail
 *   条件齐全                                    | 1 个 test pass（不执行 Docker）
 *
 * 与 integration.test.ts 的区别：
 *   - preflight：始终运行，诊断环境变量配置状态（不执行 Docker）
 *   - integration：beforeAll guard，通过后真实执行 Docker build/run
 *
 * CI 调度策略：
 *   正式 CI 未授权执行时，应在 CI workflow 层显式 exclude 本文件：
 *     pnpm test:scripts -- docker-bootstrap-readiness.preflight.test.ts
 *   或通过 --exclude '**/*.preflight.test.ts' 排除
 *   而不是在测试内部 skip。
 *
 * 注意：
 *   preflight 未授权失败只表示"未执行 Docker integration"，
 *   不得在报告中表述为通过。
 */

import { describe, test } from 'vitest'

// ── 环境变量读取 ──

const V5_DOCKER_INTEGRATION = process.env.V5_DOCKER_INTEGRATION
const V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT = process.env.V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT
const DATABASE_URL = process.env.DATABASE_URL
const OPENCLAW_GATEWAY_URL = process.env.OPENCLAW_GATEWAY_URL ?? 'ws://127.0.0.1:18789'

// ── 隔离资源名生成（与 integration.test.ts 一致） ──

const RUN_ID = `v5it-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
const DATABASE_NAME = `hermesclaw_v5_test_${RUN_ID}`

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
 * 按 7 项顺序检查，首次失败时抛出精确、脱敏的错误。
 *
 * 顺序：
 *   1. V5_DOCKER_INTEGRATION === "1"
 *   2. V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT 非空
 *   3. DATABASE_URL 非空
 *   4. DATABASE_URL pathname 严格匹配 /hermesclaw_v5_test_<RUN_ID>
 *   5. endpoint URL 不含 userinfo
 *   6. endpoint URL query 不含敏感 key
 *   7. endpoint 必须能规范化并绑定到 Gateway runtime
 *
 * 不调用 Docker，不连接数据库，不请求 endpoint，不使用 test.skip。
 */
function assertDockerIntegrationPrerequisites(): void {
  // 1. V5_DOCKER_INTEGRATION === "1"
  if (V5_DOCKER_INTEGRATION !== '1') {
    throw new Error(
      'V5_DOCKER_INTEGRATION=1 is required to run v5 Docker integration tests. ' +
        'Current value: ' + JSON.stringify(V5_DOCKER_INTEGRATION) + '. ' +
        'This test suite is opt-in and must be explicitly enabled. ' +
        'Refusing to run without explicit opt-in to prevent accidental Docker execution. ' +
        'To skip Docker integration in CI, exclude this file at the workflow level: ' +
        "--exclude '**/*.preflight.test.ts'",
    )
  }

  // 2. V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT 非空
  if (!V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT || V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT.trim() === '') {
    throw new Error(
      'V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT is required for v5 Docker integration tests. ' +
        'Must provide the official OpenClaw protocol health endpoint URL, or a controlled test fixture URL. ' +
        'Refusing to run without an explicit endpoint to avoid simulating production protocol readiness.',
    )
  }

  // 3. DATABASE_URL 非空
  if (!DATABASE_URL || DATABASE_URL.trim() === '') {
    throw new Error(
      'DATABASE_URL is required for v5 Docker integration tests. ' +
        'Must target an isolated hermesclaw_v5_test database.',
    )
  }

  // 4. DATABASE_URL pathname 严格匹配 /hermesclaw_v5_test_<RUN_ID>
  //    不得只检查 includes("hermesclaw_v5_test")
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
        '不得只检查 includes("hermesclaw_v5_test")，必须使用 hermesclaw_v5_test_<RUN_ID> 隔离标记。 ' +
        '禁止复用 staging、production 或任何非隔离测试数据库。',
    )
  }

  // 5. endpoint URL 不含 userinfo
  let endpointUrl: URL
  try {
    endpointUrl = new URL(V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT)
  } catch {
    throw new Error(
      `V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT 不是合法 URL: ${V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT}`,
    )
  }
  if (endpointUrl.username || endpointUrl.password) {
    throw new Error(
      'V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT 含 userinfo，禁止使用含凭据的 URL',
    )
  }

  // 6. endpoint URL query 不含敏感 key
  for (const key of SENSITIVE_QUERY_KEYS) {
    if (endpointUrl.searchParams.has(key)) {
      throw new Error(
        `V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT 含敏感 query key: ${key}`,
      )
    }
  }

  // 7. endpoint 必须能规范化并绑定到 Gateway runtime
  //    校验 host 和 port 与 OPENCLAW_GATEWAY_URL 一致
  let gatewayUrl: URL
  try {
    gatewayUrl = new URL(OPENCLAW_GATEWAY_URL)
  } catch {
    throw new Error(
      `OPENCLAW_GATEWAY_URL 不是合法 URL: ${OPENCLAW_GATEWAY_URL}`,
    )
  }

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

  // scheme 正规化：ws -> http, wss -> https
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

// ── 测试套件：单一 guard test ──

describe('v5 Docker integration preflight', () => {
  test('requires explicit authorized isolated integration prerequisites', () => {
    assertDockerIntegrationPrerequisites()
  })
})
