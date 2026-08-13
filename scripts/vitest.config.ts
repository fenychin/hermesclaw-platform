import { defineConfig } from 'vitest/config'

// scripts/ 独立 vitest 配置。
//
// 根 vitest.config.ts 用 projects 限定范围至 apps/web 与 packages/*，
// 不扫描 scripts/。本配置让 scripts/__tests__/ 下的测试通过
// `pnpm test:scripts` 运行。
//
// 测试目录契约（P0-1 修复）：
//   include 指向 `__tests__` 子目录下所有 `.test.ts` 文件
//   （glob：`__tests__` + `/` + `**` + `/` + `*.test.ts`）
//   所有测试文件物理位于 scripts/__tests__/ 下，不存在 scripts/tests/ 目录。
//   验收时必须执行 `pnpm test:scripts -- --list` 并精确列出 6 个测试文件。
//
// v5 fail-fast 契约（P0-3 / P0-4）：
//   - PG 集成测试（seed-deliverable-workflows.integration.test.ts）：
//     DATABASE_URL 缺失或不含 hermesclaw_v5_test 标记时 fail-fast，不 skip。
//   - Docker 测试拆分为三层（P0-2 修复）：
//     - static（docker-bootstrap-readiness.static.test.ts）：始终运行，静态分析 Dockerfile
//     - preflight（docker-bootstrap-readiness.preflight.test.ts）：始终运行，
//       缺 V5_DOCKER_INTEGRATION=1 / endpoint / 隔离 DB 时 fail（不 skip）
//     - integration（docker-bootstrap-readiness.integration.test.ts）：
//       模块加载时 guard，未设 opt-in 时 fail-fast（不 skip），
//       opt-in 后真实执行隔离 Docker build/run
//   - 单元测试（*.unit.test.ts）无前置条件。
//
// 测试文件清单（6 个）：
//   1. deliverable-workflow-bootstrap.unit.test.ts
//   2. openclaw-gateway-health-check.unit.test.ts
//   3. docker-bootstrap-readiness.static.test.ts
//   4. docker-bootstrap-readiness.preflight.test.ts
//   5. seed-deliverable-workflows.integration.test.ts
//   6. docker-bootstrap-readiness.integration.test.ts
//
// 运行建议：
//   - 仅单元 + 静态（排除 preflight + integration）：
//     pnpm test:scripts -- --exclude '**/*.integration.test.ts' --exclude '**/*.preflight.test.ts'
//   - 含 PG 集成：DATABASE_URL=postgresql://.../hermesclaw_v5_test pnpm test:scripts -- seed-deliverable-workflows.integration.test.ts
//   - 含 Docker 集成（需人工批准）：
//     V5_DOCKER_INTEGRATION=1 V5_DOCKER_OPENCLAW_HEALTH_ENDPOINT=http://... DATABASE_URL=... pnpm test:scripts -- docker-bootstrap-readiness.integration.test.ts
export default defineConfig({
  test: {
    root: __dirname,
    environment: 'node',
    include: ['__tests__/**/*.test.ts'],
    // v5 bootstrap：默认排除 integration 与 preflight。
    // - integration 需 DATABASE_URL 与 V5_DOCKER_INTEGRATION 显式 opt-in
    // - preflight 缺 endpoint / 隔离 DB 时 fail（不 skip），由 test:scripts:docker-preflight 显式调用
    // test:scripts:pg / test:scripts:docker / test:scripts:docker-preflight 通过命令行 file 过滤精确加载
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/*.integration.test.ts',
      '**/*.preflight.test.ts',
    ],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
})
