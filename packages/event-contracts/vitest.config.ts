import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
  },
  resolve: {
    alias: {
      // 自引用：测试经包名 import 自身公共 API，解析到源码（dist 被 gitignore 且 test 不 build 自身）
      '@hermesclaw/event-contracts': path.resolve(__dirname, 'src/index.ts'),
    },
  },
})
