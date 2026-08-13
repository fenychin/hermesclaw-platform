import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'
import { config as loadEnv } from 'dotenv'

// 让 vitest 进程在解析配置阶段就拿到 apps/web/.env.local 与 .env 中的
// DATABASE_URL 等关键变量。当从 turbo / monorepo 根目录 spawn 时，Next.js 的
// .env 链路不在生效范围内，会导致 Prisma 适配器拿到空密码并抛 SASL 错误
// （CLAUDE.md §13.4 洞察 3）。dotenv 默认不覆盖已存在的 env 变量，CI 中
// 注入的 DATABASE_URL_TEST 仍优先。
loadEnv({ path: path.resolve(__dirname, '.env.test.local') })
loadEnv({ path: path.resolve(__dirname, '.env.local') })
loadEnv({ path: path.resolve(__dirname, '.env') })

// E2E 套件必须使用独立测试库：若 CI/本地显式配置了 DATABASE_URL_TEST，
// 则覆盖默认的 DATABASE_URL，避免污染生产/开发数据库。
process.env.DATABASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    globals: true,
    include: ['src/**/*.{test,spec}.{ts,tsx}', '../../tests/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', 'src/__tests__/perf/**'],
    // 防止 694 个测试集中运行时单个 worker 堆内存耗尽（默认 ~2GB）。
    // fork 池配合 --max-old-space-size，确保每个 worker 有充足内存且崩溃互不影响。
    pool: 'forks',
    poolOptions: {
      forks: {
        execArgv: ['--max-old-space-size=4096'],
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@foreign-trade': path.resolve(__dirname, '../../industry-packs/foreign-trade/src'),
      // monorepo workspace 包解析到源码（dist 被 gitignore 且 CI test 不 build），
      // 避免 "Failed to resolve entry for package @hermesclaw/*" 错误。
      '@hermesclaw/event-contracts': path.resolve(__dirname, '../../packages/event-contracts/src/index.ts'),
      '@hermesclaw/hermes-kernel': path.resolve(__dirname, '../../packages/hermes-kernel/src/index.ts'),
      '@hermesclaw/openclaw-adapter': path.resolve(__dirname, '../../packages/openclaw-adapter/src/index.ts'),
      '@hermesclaw/industry-pack-sdk': path.resolve(__dirname, '../../packages/industry-pack-sdk/src/index.ts'),
      '@hermesclaw/hermes-runtime-pool': path.resolve(__dirname, '../../packages/hermes-runtime-pool/src/index.ts'),
      '@hermesclaw/shared-types': path.resolve(__dirname, '../../packages/shared-types/src/index.ts'),
      'bcryptjs': path.resolve(__dirname, './node_modules/bcryptjs'),
      'server-only': path.resolve(__dirname, './src/test/stubs/server-only.ts'),
    },
  },
  server: {
    deps: {
      external: ['next-auth', '@auth/prisma-adapter'],
      inline: [
        '@hermesclaw/event-contracts',
        '@hermesclaw/hermes-kernel',
        '@hermesclaw/openclaw-adapter',
        '@hermesclaw/industry-pack-sdk',
        '@hermesclaw/hermes-runtime-pool',
        '@hermesclaw/shared-types',
        'bcryptjs',
      ],
    },
  },
})
