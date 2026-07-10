import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'
import { config as loadEnv } from 'dotenv'

loadEnv({ path: path.resolve(__dirname, '.env.test.local') })
loadEnv({ path: path.resolve(__dirname, '.env.local') })
loadEnv({ path: path.resolve(__dirname, '.env') })

process.env.DATABASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    setupFiles: [],
    globals: true,
    include: [
      'src/lib/server/__tests__/e2e/invite-governance-e2e.test.ts',
      'src/lib/server/__tests__/e2e/invite-stage7-e2e.test.ts',
      'src/lib/server/__tests__/e2e/invite-trace-evidence.test.ts',
    ],
    pool: 'forks',
    poolOptions: {
      forks: {
        execArgv: ['--max-old-space-size=4096'],
      },
    },
    testTimeout: 60_000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@foreign-trade': path.resolve(__dirname, '../../industry-packs/foreign-trade/src'),
      'bcryptjs': path.resolve(__dirname, './node_modules/bcryptjs'),
    },
  } as any,
  server: {
    deps: {
      external: ['next-auth', '@auth/prisma-adapter'],
      inline: ['@hermesclaw/event-contracts', '@hermesclaw/hermes-kernel', 'bcryptjs'],
    },
  },
})