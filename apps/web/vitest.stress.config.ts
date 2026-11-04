import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'
import { config as loadEnv } from 'dotenv'

// 外贸全链路压测专用配置 —— 与主 vitest.config.ts 同源别名/环境，
// 但 include 仅装载本压测套件（主配置 exclude 掉 src/test/e2e/**，
// 因 e2e 目录的其余套件需真实 PG，仅 release gate 运行；本套件无 PG 依赖）。
loadEnv({ path: path.resolve(__dirname, '.env.test.local') })
loadEnv({ path: path.resolve(__dirname, '.env.local') })
loadEnv({ path: path.resolve(__dirname, '.env') })

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    globals: true,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ['src/test/e2e/foreign-trade-fullchain-stress.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@foreign-trade': path.resolve(__dirname, '../../industry-packs/foreign-trade/src'),
      '@orrix/agent-os/event-contracts': path.resolve(__dirname, '../../packages/agent-os/src/event-contracts'),
      '@orrix/agent-os/kernel': path.resolve(__dirname, '../../packages/agent-os/src/kernel'),
      '@orrix/agent-os/adapter': path.resolve(__dirname, '../../packages/agent-os/src/adapter'),
      '@orrix/agent-os/sdk': path.resolve(__dirname, '../../packages/agent-os/src/sdk'),
      '@orrix/agent-os/runtime-pool': path.resolve(__dirname, '../../packages/agent-os/src/runtime-pool'),
      '@hermesclaw/shared-types': path.resolve(__dirname, '../../packages/shared-types/src'),
      'bcryptjs': path.resolve(__dirname, './node_modules/bcryptjs'),
      'server-only': path.resolve(__dirname, './src/test/stubs/server-only.ts'),
    },
  },
  server: {
    deps: {
      external: ['next-auth', '@auth/prisma-adapter'],
      inline: [
        '@orrix/agent-os',
        '@hermesclaw/shared-types',
        'bcryptjs',
      ],
    },
  },
})
