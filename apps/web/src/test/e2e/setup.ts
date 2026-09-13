import { vi } from "vitest"

/**
 * 路由级 e2e 专用 setup（node 环境）
 *
 * 只 mock e2e 需要的东西：
 * - @/lib/auth：固定 ADMIN 身份（user-e2e-123），与主 setup.ts 的 mock 对齐，
 *   使 buildWorkspaceContext / actorFromSession 在测试中行为可预测
 *
 * 不引入 jsdom 相关 mock（next/dynamic 等）—— 路由级 e2e 不渲染组件。
 */
vi.mock("@/lib/auth", () => {
  return {
    auth: vi.fn(async () => ({
      user: {
        id: "user-e2e-123",
        email: "e2e-admin@hermesclaw.ai",
        name: "E2E Admin",
        role: "admin",
      },
    })),
    handlers: {
      GET: vi.fn(),
      POST: vi.fn(),
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }
})
