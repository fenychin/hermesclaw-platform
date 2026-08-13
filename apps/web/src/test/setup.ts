import '@testing-library/jest-dom'
import { vi } from 'vitest'
import { createElement, useEffect, useState } from 'react'
import type { ComponentType } from 'react'

/**
 * 模拟 next/dynamic：在 jsdom 测试环境中，next/dynamic(ssr:false) 不会触发 chunk 加载，
 * 导致依赖懒加载的组件永远卡在 loading 态。这里将其映射为 useEffect + useState 驱动的
 * 动态加载，避免 React.lazy + Suspense 在并发测试运行时的时序抖动，同时不改动生产代码。
 * 注意：setup.ts 不能写 JSX，故使用 createElement。
 */
vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: vi.fn(
    (
      dynamicOptions: unknown,
      options?: unknown,
    ) => {
      const loader = dynamicOptions as () => Promise<{ default: ComponentType<unknown> }>
      const opts = options as { loading?: ComponentType<unknown> } | undefined
      const Loading = opts?.loading

      return function DynamicComponent(props: Record<string, unknown>) {
        const [resolved, setResolved] = useState<ComponentType<unknown> | null>(null)
        const [error, setError] = useState<Error | null>(null)

        useEffect(() => {
          let cancelled = false
          loader()
            .then((mod) => {
              if (!cancelled) setResolved(() => mod.default)
            })
            .catch((err) => {
              if (!cancelled) setError(err)
            })
          return () => {
            cancelled = true
          }
        }, [])

        if (error) throw error
        if (!resolved) return Loading ? createElement(Loading) : null

        return createElement(resolved, props)
      }
    },
  ),
}))

vi.mock('@/lib/auth', () => {
  return {
    auth: vi.fn(async () => ({
      user: {
        id: 'user-e2e-123',
        email: 'e2e-admin@hermesclaw.ai',
        name: 'E2E Admin',
        role: 'ADMIN'
      }
    })),
    handlers: {
      GET: vi.fn(),
      POST: vi.fn()
    },
    signIn: vi.fn(),
    signOut: vi.fn()
  }
})

// 全局模拟 matchMedia，支持 prefers-reduced-motion 等响应式查询
// 仅在 jsdom 环境下注入（node 环境的 e2e 测试不需要 window）
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

// 全局模拟 fetch 请求，防止在单元与集成测试中发起真实跨网物理请求导致测试超时与挂起
global.fetch = vi.fn().mockImplementation(async (url) => {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ success: true, mock: true, url }),
    json: async () => ({ success: true, mock: true, url }),
  } as Response
})

