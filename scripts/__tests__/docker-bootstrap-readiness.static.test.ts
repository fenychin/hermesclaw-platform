/**
 * docker-bootstrap-readiness.static.test.ts
 *
 * v5 Docker 静态边界测试（P0-4 / D4 static 部分）：
 *   通过静态分析 Dockerfile + 验证 scripts/dist 产物结构。
 *   不构建真实 Docker 镜像，不运行容器。
 *
 * 注意：此文件仅为静态边界测试，不是 runtime integration。
 *   runtime integration 见 docker-bootstrap-readiness.integration.test.ts，
 *   需要 V5_DOCKER_INTEGRATION=1 显式 opt-in。
 *
 * 用例对照：
 *   10. Dist provenance —— tsconfig、package.json、dist/config 目录结构
 *   15. Docker ordering —— CMD 步骤顺序
 *   16. Docker fail-fast —— 禁止 || true 吞错（seed-deliverable、health-check）
 *       保留 seed-auto-workflow.js 既有 || true 行为
 *       COPY 只复制 scripts/dist 与 scripts/config，不复制 scripts/src
 */

import { describe, test, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const DOCKERFILE_PATH = resolve(__dirname, '..', '..', 'docker', 'Dockerfile')
const PACKAGE_JSON_PATH = resolve(__dirname, '..', '..', 'package.json')
const TSCONFIG_PATH = resolve(__dirname, '..', 'tsconfig.json')
const DIST_DIR = resolve(__dirname, '..', 'dist')
const CONFIG_DIR = resolve(__dirname, '..', 'config')

function readDockerfile(): string {
  if (!existsSync(DOCKERFILE_PATH)) {
    throw new Error(`Dockerfile 不存在: ${DOCKERFILE_PATH}`)
  }
  return readFileSync(DOCKERFILE_PATH, 'utf-8')
}

function readPackageJson(): { scripts: Record<string, string> } {
  return JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf-8'))
}

// ── 静态边界测试 ──

describe('docker-bootstrap-readiness static (v5 P0-4 static)', () => {
  // 用例 10: Dist provenance
  test('10a. tsconfig.json 配置 rootDir=src, outDir=dist, allowJs=false', () => {
    const tsconfig = JSON.parse(readFileSync(TSCONFIG_PATH, 'utf-8'))
    expect(tsconfig.compilerOptions.rootDir).toBe('./src')
    expect(tsconfig.compilerOptions.outDir).toBe('./dist')
    expect(tsconfig.compilerOptions.allowJs).toBe(false)
  })

  test('10b. package.json 含 build:scripts 脚本', () => {
    const pkg = readPackageJson()
    expect(pkg.scripts['build:scripts']).toBeDefined()
    expect(pkg.scripts['build:scripts']).toContain('tsc -p scripts/tsconfig.json')
    expect(pkg.scripts['seed:deliverable-workflows']).toBeDefined()
    expect(pkg.scripts['gateway:health-check']).toBeDefined()
    expect(pkg.scripts['typecheck:scripts']).toBeDefined()
  })

  test('10c. scripts/dist 目录存在编译产物（需先执行 pnpm build:scripts）', () => {
    // 此测试验证 dist 目录结构；若未构建则跳过（静态测试不强制 dist 存在）
    if (!existsSync(DIST_DIR)) {
      console.warn('scripts/dist 不存在；请先执行 pnpm build:scripts')
      return
    }

    // lib 子目录的文件
    expect(existsSync(resolve(DIST_DIR, 'lib', 'deliverable-workflow-bootstrap.js'))).toBe(true)
    // 顶层文件
    expect(existsSync(resolve(DIST_DIR, 'seed-deliverable-workflows.js'))).toBe(true)
    expect(existsSync(resolve(DIST_DIR, 'openclaw-gateway-health-check.js'))).toBe(true)
  })

  test('10d. scripts/config 目录存在 deliverable-workflows.config.json', () => {
    const configPath = resolve(CONFIG_DIR, 'deliverable-workflows.config.json')
    expect(existsSync(configPath)).toBe(true)
    const config = JSON.parse(readFileSync(configPath, 'utf-8'))
    expect(config.version).toBe('v5')
    expect(config.workflows).toHaveLength(2)
  })

  // 用例 15: Docker ordering
  test('15a. Dockerfile CMD 顺序：migrate → verify-tables → seed-auto → seed-deliverable → gateway & → GATEWAY_PID → health-check → next start', () => {
    const dockerfile = readDockerfile()
    const cmdMatch = dockerfile.match(/CMD \["sh", "-c", "(.*?)"\]/s)
    expect(cmdMatch).not.toBeNull()
    const cmd = cmdMatch![1]

    // 提取关键步骤的索引
    const steps = [
      'prisma migrate deploy',
      'm10-verify-tables.js',
      'seed-auto-workflow.js',
      'seed-deliverable-workflows.js',
      'openclaw gateway run',
      'GATEWAY_PID=$!',
      'openclaw-gateway-health-check.js',
      'next start',
    ]

    let lastIdx = -1
    for (const step of steps) {
      const idx = cmd.indexOf(step)
      expect(idx).toBeGreaterThan(-1)
      expect(idx).toBeGreaterThan(lastIdx)
      lastIdx = idx
    }
  })

  test('15b. Dockerfile 不含 sleep 5', () => {
    const dockerfile = readDockerfile()
    const cmdMatch = dockerfile.match(/CMD \["sh", "-c", "(.*?)"\]/s)
    expect(cmdMatch).not.toBeNull()
    const cmd = cmdMatch![1]
    expect(cmd).not.toMatch(/sleep\s+5/)
  })

  test('15c. Dockerfile CMD 使用 set -eu（非 set -e）', () => {
    const dockerfile = readDockerfile()
    const cmdMatch = dockerfile.match(/CMD \["sh", "-c", "(.*?)"\]/s)
    expect(cmdMatch).not.toBeNull()
    const cmd = cmdMatch![1]
    // CMD 内容可能以行续行符 \ 和换行开头，使用 trim 后匹配
    expect(cmd.trim().replace(/^\\\s*/m, '').trim()).toMatch(/^set -eu/)
  })

  test('15d. Dockerfile CMD 使用 exec 替换 shell 进程', () => {
    const dockerfile = readDockerfile()
    const cmdMatch = dockerfile.match(/CMD \["sh", "-c", "(.*?)"\]/s)
    expect(cmdMatch).not.toBeNull()
    const cmd = cmdMatch![1]
    expect(cmd).toMatch(/exec node/)
  })

  // 用例 16: Docker fail-fast
  test('16a. seed-deliverable-workflows.js 失败时不被 || true 吞掉', () => {
    const dockerfile = readDockerfile()
    const cmdMatch = dockerfile.match(/CMD \["sh", "-c", "(.*?)"\]/s)
    expect(cmdMatch).not.toBeNull()
    const cmd = cmdMatch![1]

    // seed-deliverable-workflows.js 不应被 || true 包裹
    const seedDeliverableMatch = cmd.match(/node scripts\/dist\/seed-deliverable-workflows\.js(\s*\|\|\s*true)?/)
    expect(seedDeliverableMatch).not.toBeNull()
    expect(seedDeliverableMatch![1]).toBeUndefined() // 不含 || true
  })

  test('16b. health-check 失败时不被 || true 吞掉', () => {
    const dockerfile = readDockerfile()
    const cmdMatch = dockerfile.match(/CMD \["sh", "-c", "(.*?)"\]/s)
    expect(cmdMatch).not.toBeNull()
    const cmd = cmdMatch![1]

    const healthCheckMatch = cmd.match(/node scripts\/dist\/openclaw-gateway-health-check\.js(\s*\|\|\s*true)?/)
    expect(healthCheckMatch).not.toBeNull()
    expect(healthCheckMatch![1]).toBeUndefined()
  })

  test('16c. seed-auto-workflow.js 保留既有 || true 行为', () => {
    const dockerfile = readDockerfile()
    const cmdMatch = dockerfile.match(/CMD \["sh", "-c", "(.*?)"\]/s)
    expect(cmdMatch).not.toBeNull()
    const cmd = cmdMatch![1]

    // seed-auto-workflow.js 应保留 || true（既有行为）
    const seedAutoMatch = cmd.match(/\(node scripts\/seed-auto-workflow\.js \|\| true\)/)
    expect(seedAutoMatch).not.toBeNull()
  })

  test('16d. Dockerfile COPY 只复制 scripts/dist 与 scripts/config，不复制 scripts/src', () => {
    const dockerfile = readDockerfile()
    // 应有 COPY --from=builder .../scripts/dist scripts/dist
    expect(dockerfile).toMatch(/COPY --from=builder \S*scripts\/dist scripts\/dist/)
    // 应有 COPY --from=builder .../scripts/config scripts/config
    expect(dockerfile).toMatch(/COPY --from=builder \S*scripts\/config scripts\/config/)
    // 不应 COPY scripts/src
    expect(dockerfile).not.toMatch(/COPY .* scripts\/src/)
  })

  test('16e. Dockerfile builder 阶段执行 pnpm -w build:scripts', () => {
    const dockerfile = readDockerfile()
    expect(dockerfile).toMatch(/pnpm -w build:scripts/)
  })

  // v5 新增：OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 不得有默认值
  test('16f. Dockerfile 不为 OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 设置默认值', () => {
    const dockerfile = readDockerfile()
    // 不应出现 ENV OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL=...
    expect(dockerfile).not.toMatch(/ENV\s+OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL\s*=/)
  })

  // v5 新增：Dockerfile 必须包含 protocol health URL 注入说明
  test('16g. Dockerfile 包含 OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL 必须由 env_file 注入的说明', () => {
    const dockerfile = readDockerfile()
    // 应有注释说明该变量必须由 docker-compose env_file 注入
    expect(dockerfile).toMatch(/OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL.*env_file|env_file.*OPENCLAW_GATEWAY_PROTOCOL_HEALTH_URL/s)
  })
})
