/**
 * openclaw-gateway-health-check.unit.test.ts
 *
 * v5 单元测试（P0-2 / D2）：
 *   覆盖三层 readiness、protocol health URL 必填、PID 管理、源码防护。
 *   使用子进程模拟 Gateway 进程；使用 mock HTTP server 模拟 protocol endpoint。
 *
 * 用例对照（D2）：
 *   1. 缺少 OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL：
 *        - 不调用 HTTP
 *        - 不输出 protocol_ready
 *        - 只终止给定 PID
 *        - exit 1
 *   2. TCP 成功但 protocol 500：
 *        - 输出 process_started、tcp_ready
 *        - 不输出 protocol_ready
 *        - TERM -> wait -> KILL -> exit 1
 *   3. protocol 2xx：
 *        - 顺序输出三层 readiness
 *        - 不终止 PID
 *   4. PID 不存在：
 *        - 非零退出
 *        - 不扫描端口
 *   5. 源码防护：
 *        - 注释剥离后不得出现 lsof/netstat/fuser/ss 作为执行命令
 *        - 不得默认 /health
 */

import { describe, test, expect } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import * as http from 'node:http'
import * as fs from 'node:fs'
import * as path from 'node:path'
// v5 P1-1：直接导入 validateProtocolHealthBinding 纯函数进行单元测试
import { validateProtocolHealthBinding } from '../src/openclaw-gateway-health-check'

// ── 辅助：运行 health-check 并获取退出码 ──

interface RunHealthCheckOptions {
  gatewayPid?: string
  gatewayUrl?: string
  protocolHealthUrl?: string
  timeoutMs?: string
  retryMs?: string
  termGraceMs?: string
}

async function runHealthCheck(opts: RunHealthCheckOptions): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // 默认清空可能存在的环境变量，确保测试隔离
    GATEWAY_PID: '',
    OPENCLAW_GATEWAY_URL: '',
    OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL: '',
    ...(opts.gatewayPid !== undefined && { GATEWAY_PID: opts.gatewayPid }),
    ...(opts.gatewayUrl !== undefined && { OPENCLAW_GATEWAY_URL: opts.gatewayUrl }),
    ...(opts.protocolHealthUrl !== undefined && { OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL: opts.protocolHealthUrl }),
    ...(opts.timeoutMs !== undefined && { GATEWAY_HEALTH_TIMEOUT_MS: opts.timeoutMs }),
    ...(opts.retryMs !== undefined && { GATEWAY_HEALTH_RETRY_MS: opts.retryMs }),
    ...(opts.termGraceMs !== undefined && { GATEWAY_TERM_GRACE_MS: opts.termGraceMs }),
  }

  // 使用编译产物 dist/
  const distPath = path.resolve(__dirname, '..', 'dist', 'openclaw-gateway-health-check.js')

  // 必须用异步 spawn：execFileSync 会阻塞 vitest 事件循环，
  // 导致 mock HTTP server 无法处理子进程发出的 HTTP 请求
  return new Promise((resolve) => {
    const child = spawn('node', [distPath], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (data: Buffer) => {
      stdout += data.toString()
    })

    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString()
    })

    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve({ exitCode: 124, stdout, stderr })
    }, 30000)

    child.on('close', (code: number | null) => {
      clearTimeout(timer)
      resolve({
        exitCode: code ?? 1,
        stdout,
        stderr,
      })
    })

    child.on('error', (err: Error) => {
      clearTimeout(timer)
      resolve({
        exitCode: 1,
        stdout,
        stderr: stderr + '\n' + err.message,
      })
    })
  })
}

/** 启动一个占位进程作为 GATEWAY_PID（保持存活） */
function startPlaceholderProcess(): ChildProcess {
  const child = spawn('node', ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    detached: false,
  })
  return child
}

/** 启动一个 mock HTTP server 返回指定状态码 */
function startMockServer(port: number, statusCode: number): Promise<http.Server> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(statusCode, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: statusCode === 200 ? 'ok' : 'error' }))
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

/** 等待 placeholder 进程退出（最多 2s） */
async function waitForProcessExit(child: ChildProcess): Promise<boolean> {
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return true
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  return child.exitCode !== null || child.signalCode !== null
}

// ── 测试用例 ──

describe('openclaw-gateway-health-check unit (v5 P0-2)', () => {
  // 用例 1: 缺少 OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL
  test('1. 缺少 OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL：不调用 HTTP；不输出 protocol_ready；只终止给定 PID；exit 1', async () => {
    const placeholder = startPlaceholderProcess()
    const pid = placeholder.pid!
    // 启动一个 mock server，验证它不被调用
    const port = 19100 + Math.floor(Math.random() * 100)
    let serverHitCount = 0
    const server = await new Promise<http.Server>((resolve) => {
      const s = http.createServer((req, res) => {
        serverHitCount++
        res.writeHead(200)
        res.end('ok')
      })
      s.listen(port, '127.0.0.1', () => resolve(s))
    })

    try {
      const result = await runHealthCheck({
        gatewayPid: String(pid),
        gatewayUrl: `http://127.0.0.1:${port}`,
        // 显式不提供 protocolHealthUrl（环境变量被清空）
        protocolHealthUrl: '',
        timeoutMs: '3000',
        retryMs: '500',
        termGraceMs: '1000',
      })

      // 非零退出
      expect(result.exitCode).toBe(1)

      const combined = result.stdout + result.stderr

      // 输出 gateway_protocol_health_unconfigured
      expect(combined).toContain('gateway_protocol_health_unconfigured')

      // 不输出 protocol_ready
      expect(combined).not.toContain('protocol_ready')

      // 不调用 HTTP（server 未被命中）
      expect(serverHitCount).toBe(0)

      // 终止了 placeholder PID
      expect(combined).toContain('gateway_termination_requested')
      const exited = await waitForProcessExit(placeholder)
      expect(exited).toBe(true)
    } finally {
      server.close()
      try {
        placeholder.kill('SIGKILL')
      } catch {
        // 已退出
      }
    }
  }, 30000)

  // 用例 2: TCP 成功但 protocol 500
  test('2. TCP 成功但 protocol 500：输出 process_started、tcp_ready；不输出 protocol_ready；TERM -> wait -> KILL -> exit 1', async () => {
    const placeholder = startPlaceholderProcess()
    const pid = placeholder.pid!
    const port = 19200 + Math.floor(Math.random() * 100)

    // 启动 mock server 返回 500
    const server = await startMockServer(port, 500)

    try {
      const result = await runHealthCheck({
        gatewayPid: String(pid),
        gatewayUrl: `ws://127.0.0.1:${port}`,
        protocolHealthUrl: `http://127.0.0.1:${port}/health`,
        timeoutMs: '3000',
        retryMs: '500',
        termGraceMs: '1000',
      })

      expect(result.exitCode).toBe(1)
      const combined = result.stdout + result.stderr

      // 输出 process_started 和 tcp_ready
      expect(combined).toContain('gateway_process_started')
      expect(combined).toContain('gateway_tcp_ready')

      // 不输出 protocol_ready 成功事件（允许失败事件 gateway_protocol_ready_timeout）
      expect(combined).not.toContain('"protocol_ready":true')
      // 解析每行 JSON，事件级精确断言：不存在 event === "gateway_protocol_ready"
      const protocolReadySeen = result.stdout
        .split('\n')
        .map((line) => {
          try {
            return JSON.parse(line) as { event?: string }
          } catch {
            return null
          }
        })
        .some((entry) => entry?.event === 'gateway_protocol_ready')
      expect(protocolReadySeen).toBe(false)

      // 输出 protocol_ready_timeout 错误
      expect(combined).toContain('gateway_protocol_ready_timeout')

      // 终止 PID：TERM -> wait -> KILL
      expect(combined).toContain('gateway_termination_requested')
      expect(combined).toContain('SIGTERM')

      // 进程已退出
      const exited = await waitForProcessExit(placeholder)
      expect(exited).toBe(true)
    } finally {
      server.close()
      try {
        placeholder.kill('SIGKILL')
      } catch {
        // 已退出
      }
    }
  }, 30000)

  // 用例 3: protocol 2xx
  test('3. protocol 2xx：顺序输出三层 readiness；不终止 PID', async () => {
    const placeholder = startPlaceholderProcess()
    const pid = placeholder.pid!
    const port = 19300 + Math.floor(Math.random() * 100)

    const server = await startMockServer(port, 200)

    try {
      const result = await runHealthCheck({
        gatewayPid: String(pid),
        gatewayUrl: `ws://127.0.0.1:${port}`,
        protocolHealthUrl: `http://127.0.0.1:${port}/health`,
        timeoutMs: '5000',
        retryMs: '200',
      })

      expect(result.exitCode).toBe(0)
      const combined = result.stdout + result.stderr

      // 顺序输出三层 readiness
      const processIdx = combined.indexOf('gateway_process_started')
      const tcpIdx = combined.indexOf('gateway_tcp_ready')
      const protocolIdx = combined.indexOf('gateway_protocol_ready')
      expect(processIdx).toBeGreaterThan(-1)
      expect(tcpIdx).toBeGreaterThan(processIdx)
      expect(protocolIdx).toBeGreaterThan(tcpIdx)

      // 输出 gateway_all_layers_ready
      expect(combined).toContain('gateway_all_layers_ready')

      // 不终止 PID
      expect(combined).not.toContain('gateway_termination_requested')

      // placeholder 仍存活
      expect(placeholder.exitCode).toBeNull()
      expect(placeholder.signalCode).toBeNull()
    } finally {
      server.close()
      try {
        placeholder.kill('SIGKILL')
      } catch {
        // 已退出
      }
    }
  }, 30000)

  // 用例 4: PID 不存在
  test('4. PID 不存在：非零退出；不扫描端口', async () => {
    // 使用一个几乎不可能存在的 PID
    const result = await runHealthCheck({
      gatewayPid: '999999',
      gatewayUrl: 'ws://127.0.0.1:18789',
      protocolHealthUrl: 'http://127.0.0.1:18789/health',
      timeoutMs: '3000',
      retryMs: '500',
    })

    expect(result.exitCode).toBe(1)
    const combined = result.stdout + result.stderr

    // 输出 gateway_process_not_alive
    expect(combined).toContain('gateway_process_not_alive')

    // 不输出 tcp_ready 或 protocol_ready
    expect(combined).not.toContain('gateway_tcp_ready')
    expect(combined).not.toContain('gateway_protocol_ready')

    // 不输出 termination_requested（PID 已不存在）
    expect(combined).not.toContain('gateway_termination_requested')
  }, 15000)

  // 用例 5: 源码防护
  test('5. 源码防护：注释剥离后不出现 lsof/netstat/fuser/ss 执行命令；不默认 /health', () => {
    const srcPath = path.resolve(__dirname, '..', 'src', 'openclaw-gateway-health-check.ts')
    const source = fs.readFileSync(srcPath, 'utf-8')

    // 剥离注释后再检查，避免文档说明中提及命令名被误判为使用
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, '') // 块注释
      .replace(/\/\/.*$/gm, '') // 行注释

    // 禁止在代码中调用这些命令（作为执行命令）
    // lsof -ti、netstat、fuser、ss -lntp 等典型端口扫描形式
    expect(codeOnly).not.toMatch(/lsof\s+-ti/)
    expect(codeOnly).not.toMatch(/netstat/)
    expect(codeOnly).not.toMatch(/fuser/)
    expect(codeOnly).not.toMatch(/ss\s+-lntp/)

    // 必须使用 process.kill(pid, ...) 而非 spawn('kill', ...)
    expect(source).toMatch(/process\.kill\(/)
    expect(codeOnly).not.toMatch(/spawn\(['"]kill['"]/)
    expect(codeOnly).not.toMatch(/execSync\(['"]kill['"]/)
    expect(codeOnly).not.toMatch(/exec\(['"]kill['"]/)

    // 不默认 /health：OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 不得有默认值
    // 检查源码中不得出现将 /health 作为 fallback 的字符串字面量
    expect(codeOnly).not.toMatch(/['"`]\/health['"`]\s*\)/)
    expect(codeOnly).not.toMatch(/default.*\/health/i)
    expect(codeOnly).not.toMatch(/fallback.*\/health/i)

    // 缺失时必须输出 gateway_protocol_health_unconfigured（这是错误码）
    expect(source).toContain('gateway_protocol_health_unconfigured')
  })

  // 补充：GATEWAY_PID 未设置时失败
  test('补充. GATEWAY_PID 未设置时非零退出', async () => {
    const result = await runHealthCheck({
      gatewayPid: '',
      gatewayUrl: 'http://127.0.0.1:18789',
      protocolHealthUrl: 'http://127.0.0.1:18789/health',
    })
    expect(result.exitCode).not.toBe(0)
    const combined = result.stdout + result.stderr
    expect(combined).toContain('env_missing:GATEWAY_PID')
  }, 10000)

  // 补充：protocol health URL 含敏感 query key 时拒绝
  test('补充. protocol health URL 含 token query key 时拒绝', async () => {
    const placeholder = startPlaceholderProcess()
    const pid = placeholder.pid!

    try {
      const result = await runHealthCheck({
        gatewayPid: String(pid),
        gatewayUrl: 'http://127.0.0.1:18789',
        protocolHealthUrl: 'http://127.0.0.1:18789/health?token=secret123',
        timeoutMs: '3000',
        retryMs: '500',
        termGraceMs: '1000',
      })

      expect(result.exitCode).toBe(1)
      const combined = result.stdout + result.stderr
      // 输出敏感 query 拒绝错误码
      expect(combined).toContain('gateway_protocol_health_url_contains_sensitive_query')
      // 不输出 protocol_ready
      expect(combined).not.toContain('gateway_protocol_ready')
    } finally {
      try {
        placeholder.kill('SIGKILL')
      } catch {
        // 已退出
      }
    }
  }, 15000)

  // 补充：protocol health URL 含 userinfo 时拒绝
  test('补充. protocol health URL 含 userinfo 时拒绝', async () => {
    const placeholder = startPlaceholderProcess()
    const pid = placeholder.pid!

    try {
      const result = await runHealthCheck({
        gatewayPid: String(pid),
        gatewayUrl: 'http://127.0.0.1:18789',
        protocolHealthUrl: 'http://user:pass@127.0.0.1:18789/health',
        timeoutMs: '3000',
        retryMs: '500',
        termGraceMs: '1000',
      })

      expect(result.exitCode).toBe(1)
      const combined = result.stdout + result.stderr
      expect(combined).toContain('gateway_protocol_health_url_contains_userinfo')
      expect(combined).not.toContain('gateway_protocol_ready')
    } finally {
      try {
        placeholder.kill('SIGKILL')
      } catch {
        // 已退出
      }
    }
  }, 15000)
})

// ── v5 P1-1：validateProtocolHealthBinding 纯函数单元测试 ──
//
// 规则：
//   1. Gateway scheme：ws / wss
//   2. Protocol health scheme：http / https
//   3. scheme 正规化：ws -> http, wss -> https
//   4. protocol health host 必须等于 Gateway host
//   5. protocol health effective port 必须等于 Gateway effective port
//   6. protocol health URL 必须无 userinfo
//   7. protocol health URL 不得含敏感 query
//   8. path 由人工提供和批准；代码不得硬编码或假设 /health
//
// 不发 HTTP 请求；绑定失败抛 gateway_protocol_health_unbound /
//   gateway_protocol_health_url_contains_userinfo /
//   gateway_protocol_health_url_contains_sensitive_query
describe('validateProtocolHealthBinding (v5 P1-1)', () => {
  // 用例 1: 同 host + 同 port + ws->http 成功
  test('1. 同 host + 同 port + ws->http 成功', () => {
    const gatewayUrl = new URL('ws://127.0.0.1:18789')
    const protocolHealthUrl = new URL('http://127.0.0.1:18789/health')
    // 不抛异常
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).not.toThrow()
  })

  // 用例 2: 同 host + 同 port + wss->https 成功
  test('2. 同 host + 同 port + wss->https 成功', () => {
    const gatewayUrl = new URL('wss://127.0.0.1:443')
    const protocolHealthUrl = new URL('https://127.0.0.1/health') // 省略 443，effective port 应等于 443
    // 不抛异常
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).not.toThrow()
  })

  // 用例 3: host 不同失败
  test('3. host 不同失败：抛 gateway_protocol_health_unbound', () => {
    const gatewayUrl = new URL('ws://127.0.0.1:18789')
    const protocolHealthUrl = new URL('http://10.0.0.1:18789/health')
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).toThrowError(
      /gateway_protocol_health_unbound/,
    )
  })

  // 用例 4: port 不同失败
  test('4. port 不同失败：抛 gateway_protocol_health_unbound', () => {
    const gatewayUrl = new URL('ws://127.0.0.1:18789')
    const protocolHealthUrl = new URL('http://127.0.0.1:19000/health')
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).toThrowError(
      /gateway_protocol_health_unbound/,
    )
  })

  // 用例 5: userinfo 失败
  test('5. userinfo 失败：抛 gateway_protocol_health_url_contains_userinfo', () => {
    const gatewayUrl = new URL('ws://127.0.0.1:18789')
    const protocolHealthUrl = new URL('http://user:pass@127.0.0.1:18789/health')
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).toThrowError(
      /gateway_protocol_health_url_contains_userinfo/,
    )
  })

  // 用例 6: 敏感 query 失败
  test('6. 敏感 query 失败：抛 gateway_protocol_health_url_contains_sensitive_query', () => {
    const gatewayUrl = new URL('ws://127.0.0.1:18789')
    const protocolHealthUrl = new URL('http://127.0.0.1:18789/health?token=secret')
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).toThrowError(
      /gateway_protocol_health_url_contains_sensitive_query/,
    )
  })

  // 用例 7: 不得默认 /health —— path 由人工提供，不硬编码
  // 此测试验证源码不包含将 /health 作为 fallback 的字符串字面量
  test('7. 不得默认 /health：源码不得将 /health 作为 fallback', () => {
    const srcPath = path.resolve(__dirname, '..', 'src', 'openclaw-gateway-health-check.ts')
    const source = fs.readFileSync(srcPath, 'utf-8')

    // 剥离注释后检查
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, '') // 块注释
      .replace(/\/\/.*$/gm, '') // 行注释

    // 不得出现将 /health 作为默认值或 fallback 的字面量
    expect(codeOnly).not.toMatch(/['"`]\/health['"`]\s*\)/)
    expect(codeOnly).not.toMatch(/default.*\/health/i)
    expect(codeOnly).not.toMatch(/fallback.*\/health/i)

    // validateProtocolHealthBinding 不应硬编码 path
    // path 完全由人工配置；函数只校验 scheme/host/port/userinfo/query
    const gatewayUrl = new URL('ws://127.0.0.1:18789')
    // 任意 path 都应通过（path 不参与校验）
    const arbitraryPath = new URL('http://127.0.0.1:18789/any/arbitrary/path')
    expect(() => validateProtocolHealthBinding(gatewayUrl, arbitraryPath)).not.toThrow()
  })

  // 用例 8: scheme 不匹配失败（ws vs https）
  test('8. scheme 正规化后不一致失败：ws Gateway + https health 抛 gateway_protocol_health_unbound', () => {
    const gatewayUrl = new URL('ws://127.0.0.1:18789')
    const protocolHealthUrl = new URL('https://127.0.0.1:18789/health')
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).toThrowError(
      /gateway_protocol_health_unbound/,
    )
  })

  // 用例 9: Gateway scheme 非 ws/wss 失败
  test('9. Gateway scheme 非 ws/wss 失败：抛 gateway_protocol_health_unbound', () => {
    const gatewayUrl = new URL('http://127.0.0.1:18789')
    const protocolHealthUrl = new URL('http://127.0.0.1:18789/health')
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).toThrowError(
      /gateway_protocol_health_unbound/,
    )
  })

  // 用例 10: protocol health scheme 非 http/https 失败
  test('10. protocol health scheme 非 http/https 失败：抛 gateway_protocol_health_unbound', () => {
    const gatewayUrl = new URL('ws://127.0.0.1:18789')
    const protocolHealthUrl = new URL('ftp://127.0.0.1:18789/health')
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).toThrowError(
      /gateway_protocol_health_unbound/,
    )
  })

  // 用例 11: effective port 相等（默认端口匹配）
  test('11. effective port 相等：ws:80 + http:80（显式）成功', () => {
    const gatewayUrl = new URL('ws://example.com:80')
    const protocolHealthUrl = new URL('http://example.com:80/health')
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).not.toThrow()
  })

  // 用例 12: 不发 HTTP 请求（纯函数，无副作用）
  // 通过验证一个不存在的 host 也能完成校验（不抛网络错误）
  test('12. 不发 HTTP 请求：对不存在的 host 也能完成校验', () => {
    const gatewayUrl = new URL('ws://nonexistent.invalid.local:18789')
    const protocolHealthUrl = new URL('http://nonexistent.invalid.local:18789/health')
    // 应快速完成，不发起任何 HTTP 请求
    // 成功路径：不抛异常
    expect(() => validateProtocolHealthBinding(gatewayUrl, protocolHealthUrl)).not.toThrow()
  })
})
