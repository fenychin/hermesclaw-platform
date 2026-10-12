/**
 * Dynamic Browser E2E Fixtures（Phase 5.5）
 *
 * 与 apps/web/e2e/fixtures/projection-fixtures.ts 风格一致：
 * - 用 pg 直连 PostgreSQL 做 seed + cleanup（绕过 Prisma TS 编译问题）
 * - 测试 DB：hermesclaw_test（dev bypass 模式下）
 *
 * Mock 策略（CLAUDE.md §11.4 同款）：
 * - 不真实启动 Chromium（避免与 dev server 的 openclaw-adapter 冲突）
 * - page.route() 拦截 session / preview / stop API
 * - 返回固定 viewer URL + 1x1 PNG 字节
 *
 * 与 projection-fixtures 的差异：
 * - 不 seed BrowserProfile（dev bypass 下 dev-bypass-user 自动归属）
 * - 用 page.context().route() 而不是直接调 dev server API
 */

import { Pool, type PoolClient } from "pg"
import type { Page } from "@playwright/test"

// ============================================================
// Prisma 连接
// ============================================================

const connectionString =
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@localhost:5432/hermesclaw"

// 修复：与 projection-fixtures.ts 一致——Playwright 单 worker 串行运行多个 spec 文件，
// 每个 spec 在 afterAll 中调用 closeBrowserE2EPool() → pool.end()。下一个 spec 复用此
// module 时 pool 已关闭，抛 "Cannot use a pool after calling end on the pool"。
// 解决：用 lazy getter + ended 标记，每次使用前检查 pool 是否已关闭，若是则重建。
let pool: Pool = new Pool({ connectionString, max: 5 })
let poolEnded = false

/** 获取当前可用的 pool（若已 end 则重建） */
function getPool(): Pool {
  if (poolEnded) {
    pool = new Pool({ connectionString, max: 5 })
    poolEnded = false
  }
  return pool
}

// ============================================================
// 测试常量
// ============================================================

/** Phase 5.5 专用 workspace（避免与 projection 测试互踩） */
export const TEST_WORKSPACE_ID = "ws-playwright-dynamic-browser"

/** Dev bypass 模式下 buildWorkspaceContext 返回的固定 userId */
export const DEV_BYPASS_USER_ID = "dev-bypass-user"

/** Mock session / profile ID（与 dev server 真实 ID 隔离） */
export const MOCK_PROFILE_ID = "prof-e2e-dynamic-browser"
export const MOCK_SESSION_ID = "sess-e2e-dynamic-browser"

// ============================================================
// 1x1 透明 PNG 字节（避免前端 fetch onError）
// ============================================================

const PNG_1X1_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49,
  0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

// ============================================================
// Workspace + BrowserProfile seed / cleanup
// ============================================================

/**
 * 直接 SQL 写入 workspace + member + BrowserProfile。
 * 不依赖 Prisma 编译（避免 Prisma 7 编译问题；与 projection-fixtures 同模式）。
 */
export async function seedBrowserE2EFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    // 0. User（dev-bypass-user 必须先存在，WorkspaceMember.userId 有外键约束）
    await client.query(
      `INSERT INTO "User" (id, name, email, role, status, "createdAt")
       VALUES ($1, $2, $3, 'USER', 'active', NOW())
       ON CONFLICT (id) DO NOTHING`,
      [DEV_BYPASS_USER_ID, "E2E Bypass User", "e2e-bypass@test.local"],
    )
    // 1. Workspace（字段：id, name, plan, createdAt, automationLevel, status, kind, memoryPolicy）
    await client.query(
      `INSERT INTO "Workspace" (id, name, plan, "createdAt", "automationLevel", status, kind, "memoryPolicy")
       VALUES ($1, $2, $3, NOW(), 'L2', 'active', 'STANDARD', NULL)
       ON CONFLICT (id) DO NOTHING`,
      [TEST_WORKSPACE_ID, "Dynamic Browser E2E", "free"],
    )
    // 2. WorkspaceMember（字段：id, workspaceId, userId, role, createdAt）
    await client.query(
      `INSERT INTO "WorkspaceMember" (id, "workspaceId", "userId", role, "createdAt")
       VALUES (gen_random_uuid()::text, $1, $2, 'MEMBER', NOW())
       ON CONFLICT ("workspaceId", "userId") DO NOTHING`,
      [TEST_WORKSPACE_ID, DEV_BYPASS_USER_ID],
    )
    // 3. BrowserProfile（active 状态，让 add-menu-popover "动态浏览器" 能选到）
    await client.query(
      `INSERT INTO "BrowserProfile"
        (id, "profileId", "workspaceId", "ownerUserId", name, description,
         "targetSites", "cookieScopes", "userAgent", "javaScriptEnabled",
         "encryptedCookies", status, "createdAt", "updatedAt")
       VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8, true, NULL, 'active', NOW(), NOW())
       ON CONFLICT ("workspaceId", "ownerUserId", name) DO UPDATE
         SET status = 'active'`,
      [
        MOCK_PROFILE_ID,
        TEST_WORKSPACE_ID,
        DEV_BYPASS_USER_ID,
        "E2E Test Profile",
        "Auto-created by Playwright dynamic-browser E2E",
        "[]",
        "[]",
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
      ],
    )
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

/**
 * 清理：删除 BrowserProfile / WorkspaceMember / Workspace
 */
export async function cleanupBrowserE2EFixtures(): Promise<void> {
  const client = await getPool().connect()
  try {
    await client.query("BEGIN")
    await client.query(
      `DELETE FROM "BrowserProfile" WHERE "profileId" = $1`,
      [MOCK_PROFILE_ID],
    )
    await client.query(
      `DELETE FROM "WorkspaceMember" WHERE "workspaceId" = $1`,
      [TEST_WORKSPACE_ID],
    )
    await client.query(`DELETE FROM "Workspace" WHERE id = $1`, [
      TEST_WORKSPACE_ID,
    ])
    await client.query(`DELETE FROM "User" WHERE id = $1`, [
      DEV_BYPASS_USER_ID,
    ])
    await client.query("COMMIT")
  } catch (err) {
    await client.query("ROLLBACK")
    throw err
  } finally {
    client.release()
  }
}

// ============================================================
// Dev bypass header（dev 模式下让 withRBAC 通过）
// ============================================================

/**
 * 注入 x-workspace-id header（dev bypass 模式）
 * 详见 apps/web/src/lib/workspace.ts:60-66
 */
export async function setupWorkspaceHeader(page: Page): Promise<void> {
  await page.setExtraHTTPHeaders({
    "x-workspace-id": TEST_WORKSPACE_ID,
  })
}

// ============================================================
// API Mock（page.route 拦截）
// ============================================================

/**
 * 拦截 4 个 API 端点：
 * 1. GET /api/browser/profiles —— 返回 mock profile 列表
 * 2. POST /api/browser/profiles/[id]/session —— 返回 mock sessionId + viewerUrl
 * 3. GET /api/browser/proxy/preview —— 返回 1x1 PNG
 * 4. DELETE /api/browser/sessions/[id] —— 返 200
 * 5. POST /api/browser/sessions/[id]/heartbeat —— 返 200
 */
export async function installBrowserApiMocks(page: Page): Promise<void> {
  // 1. 列出 profiles —— 返回 mock profile
  await page.route("**/api/browser/profiles", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: {
            profiles: [
              {
                profileId: MOCK_PROFILE_ID,
                name: "E2E Test Profile",
                status: "active",
                targetSites: [],
                cookieScopes: [],
                userAgent: "E2E Mock",
              },
            ],
          },
        }),
      })
    } else {
      await route.continue() // POST /api/browser/profiles 让 dev server 真处理
    }
  })

  // 2. 创建 session —— 返回固定 viewer URL
  await page.route(
    "**/api/browser/profiles/*/session",
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: {
            sessionId: MOCK_SESSION_ID,
            profileId: MOCK_PROFILE_ID,
            liveViewerUrl: `/api/browser/proxy/preview?sessionId=${MOCK_SESSION_ID}`,
            viewerWsUrl: null,
            cdpEndpoint: null,
            cookiesInjected: true,
            status: "running",
            engineStack: "playwright-stealth+patchright",
            expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
            startedAt: new Date().toISOString(),
          },
        }),
      })
    },
  )

  // 3. 预览帧 —— 返回 1x1 PNG
  await page.route("**/api/browser/proxy/preview**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: PNG_1X1_BYTES,
    })
  })

  // 4. DELETE session —— 返 200
  await page.route(
    "**/api/browser/sessions/*",
    async (route) => {
      if (route.request().method() === "DELETE") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            success: true,
            data: { sessionId: MOCK_SESSION_ID, status: "stopped" },
          }),
        })
      } else {
        await route.continue()
      }
    },
  )

  // 5. 心跳 —— 返 200
  await page.route(
    "**/api/browser/sessions/*/heartbeat",
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          success: true,
          data: {
            sessionId: MOCK_SESSION_ID,
            status: "running",
            lastHeartbeatAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
            renewed: false,
          },
        }),
      })
    },
  )
}

/**
 * Phase 5.8：拦截 /api/agent/browser-tools/* 路由，返回 mock 数据。
 *
 * 覆盖工具：navigate / click / input_text / list_inputs / list_clickables
 * 不拦截 extract_text / screenshot（这些不在 Phase 5.8 测试范围）
 *
 * @param overrides 可选：按工具名覆盖默认 mock 响应（用于测试错误分支）
 */
export async function installBrowserToolsApiMocks(
  page: Page,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await page.route("**/api/agent/browser-tools/*", async (route) => {
    const url = route.request().url()
    // 从 URL 提取工具名：/api/agent/browser-tools/{tool}
    const match = url.match(/\/api\/agent\/browser-tools\/([^/?]+)/)
    const tool = match?.[1] ?? ""
    const method = route.request().method()

    if (method !== "POST") {
      await route.continue()
      return
    }

    // 解析请求 body（用于 click/input_text 校验）
    let body: Record<string, unknown> = {}
    try {
      body = route.request().postDataJSON() ?? {}
    } catch {
      // ignore parse error
    }

    // 默认 mock 响应
    const responses: Record<string, unknown> = {
      navigate: { success: true, data: { ok: true, statusCode: 200, finalUrl: "https://example.com", title: "Example" } },
      click: { success: true, data: { ok: true, url: "https://example.com/clicked" } },
      input_text: { success: true, data: { ok: true, url: "https://example.com" } },
      list_inputs: {
        success: true,
        data: {
          ok: true,
          url: "https://example.com",
          inputs: [
            {
              selector: "#email",
              tag: "input",
              type: "email",
              name: "email",
              id: "email",
              placeholder: "邮箱",
              ariaLabel: "",
              value: "",
              label: "邮箱",
            },
            {
              selector: "#password",
              tag: "input",
              type: "password",
              name: "password",
              id: "password",
              placeholder: "密码",
              ariaLabel: "",
              value: "",
              label: "密码",
            },
          ],
        },
      },
      list_clickables: {
        success: true,
        data: {
          ok: true,
          url: "https://example.com",
          clickables: [
            {
              selector: "a[href=\"/login\"]",
              tag: "a",
              type: "",
              id: "",
              name: "",
              ariaLabel: "",
              href: "/login",
              role: "",
              label: "Sign in",
            },
            {
              selector: "#submit-btn",
              tag: "button",
              type: "",
              id: "submit-btn",
              name: "",
              ariaLabel: "提交",
              href: "",
              role: "",
              label: "提交",
            },
          ],
        },
      },
      ...overrides,
    }

    const resp = responses[tool]
    if (!resp) {
      // 未 mock 的工具透传给 dev server（但 dev server 可能返回 404，测试时需注意）
      await route.continue()
      return
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(resp),
    })
  })
}

// ============================================================
// 收尾
// ============================================================

export async function closeBrowserE2EPool(): Promise<void> {
  await pool.end()
  poolEnded = true
}