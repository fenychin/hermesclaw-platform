// @vitest-environment node
/**
 * AgentLog 租户归属回归测试（P2-5 同源修复）
 *
 * 复盘背景:
 *   AgentLog.workspaceId 此前依赖 DB 层 @default("default")，所有未显式传入
 *   workspaceId 的运行日志静默落入 default 租户：
 *     - 测试库（无 default workspace）→ 直接违反 AgentLog_workspaceId_fkey 外键
 *       （harness-approve-p0-smoke 曾因此失败）
 *     - 生产库 → 跨租户归属污染（Harness 评估引擎按 workspace 读不到日志）
 *
 * 修复三层防线（本套件逐一回归）:
 *   L1 接口守卫: writeAgentLog 在 workspaceId 缺失/为空时拒绝写入
 *   L2 调用点贯通: 路由级 e2e（POST /api/conversations）→ 日志归属请求租户
 *   L3 DB 防线: schema 移除 @default("default") 后，绕过接口的裸 INSERT
 *      缺 workspaceId 时被 NOT NULL 约束直接拒绝
 *
 * 约束（项目硬性约定）:
 *   - 路由用例发真实 HTTP 请求到 route handler（非直调底层 lib）
 *   - DB 真实连接（DATABASE_URL_TEST），无 DB 时整套跳过
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { prisma } from "@/lib/prisma"
import { writeAgentLog } from "@/lib/server/agent-log"
import { POST as conversationsPOST } from "@/app/api/conversations/route"

const TEST_USER_ID = "user-e2e-123" // 与 setup.ts mock auth().user.id 对齐
const RUN = Date.now()
const WS_A = `ws-agentlog-e2e-a-${RUN}` // 主 workspace（归属正确性）
const WS_B = `ws-agentlog-e2e-b-${RUN}` // 对照 workspace（不得串租）

// 唯一 taskName 前缀，避免污染既有数据导致断言误判
const TAG = `agentlog-e2e-${RUN}`

function makeRequest(url: string, method: "POST", workspaceId: string, body?: unknown): Request {
  const init: RequestInit = {
    method,
    headers: { "content-type": "application/json", "x-workspace-id": workspaceId },
  }
  if (body !== undefined) init.body = JSON.stringify(body)
  return new Request(`http://localhost${url}`, init)
}

/** 轮询等待 fire-and-forget 日志落库。 */
async function pollAgentLog(taskName: string, workspaceId?: string, timeoutMs = 5000) {
  const t0 = Date.now()
  for (;;) {
    const rows = await prisma.agentLog.findMany({
      where: { taskName, ...(workspaceId ? { workspaceId } : {}) },
    })
    if (rows.length > 0) return rows
    if (Date.now() - t0 > timeoutMs) return rows
    await new Promise((r) => setTimeout(r, 100))
  }
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[agentlog-tenant] DATABASE_URL_TEST not set, skipping E2E suite")
    return
  }

  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `agentlog-e2e-${RUN}@hermesclaw.test`,
      name: "AgentLog E2E User",
      role: "admin",
    },
  })

  for (const ws of [WS_A, WS_B]) {
    await prisma.workspace.upsert({
      where: { id: ws },
      update: {},
      create: { id: ws, name: `AgentLog E2E ${ws}`, plan: "free", automationLevel: "L2", status: "active" },
    })
    await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: ws, userId: TEST_USER_ID } },
      update: { role: "ADMIN" },
      create: { workspaceId: ws, userId: TEST_USER_ID, role: "ADMIN" },
    })
  }
})

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return
  // 按 workspace 清理：测试专用 workspace 的所有 AgentLog（含路由写入的
  // taskName="对话创建" 等无 TAG 前缀行）都属于本次运行，一并删除
  await prisma.agentLog.deleteMany({ where: { workspaceId: { in: [WS_A, WS_B] } } })
  await prisma.auditLog.deleteMany({ where: { workspaceId: { in: [WS_A, WS_B] } } })
  await prisma.conversation.deleteMany({ where: { workspaceId: { in: [WS_A, WS_B] } } })
  await prisma.workspaceMember.deleteMany({ where: { workspaceId: { in: [WS_A, WS_B] } } })
  await prisma.workspace.deleteMany({ where: { id: { in: [WS_A, WS_B] } } })
  await prisma.$disconnect()
})

describe("L1 接口守卫：workspaceId 缺失拒绝写入", () => {
  it("workspaceId 为空字符串 → 拒绝写入，不落库", async () => {
    if (!process.env.DATABASE_URL_TEST) return
    const taskName = `${TAG}-guard-empty`
    await writeAgentLog({
      workspaceId: "",
      source: "hermes-chat",
      taskName,
      status: "success",
      duration: "0s",
    })
    const rows = await prisma.agentLog.findMany({ where: { taskName } })
    expect(rows).toHaveLength(0)
  })

  it("workspaceId 为 undefined（模拟旧调用方漏传）→ 拒绝写入，不落库", async () => {
    if (!process.env.DATABASE_URL_TEST) return
    const taskName = `${TAG}-guard-undefined`
    await writeAgentLog({
      source: "hermes-chat",
      taskName,
      status: "success",
      duration: "0s",
    } as any)
    const rows = await prisma.agentLog.findMany({ where: { taskName } })
    expect(rows).toHaveLength(0)
  })
})

describe("L2 租户归属：显式传入 workspaceId 落到正确租户", () => {
  it("写入 WS_A → 日志归属 WS_A，不串 WS_B / default", async () => {
    if (!process.env.DATABASE_URL_TEST) return
    const taskName = `${TAG}-attribution`
    await writeAgentLog({
      workspaceId: WS_A,
      source: "hermes-chat",
      taskName,
      status: "success",
      duration: "0.1s",
      riskLevel: "low",
    })
    const rows = await prisma.agentLog.findMany({ where: { taskName } })
    expect(rows).toHaveLength(1)
    expect(rows[0].workspaceId).toBe(WS_A)
    expect(rows[0].workspaceId).not.toBe(WS_B)
    expect(rows[0].workspaceId).not.toBe("default")
  })
})

describe("L3 DB 防线：@default(\"default\") 已移除，裸 INSERT 被拒", () => {
  it("缺 workspaceId 的原生 INSERT → NOT NULL 约束拒绝（23502）", async () => {
    if (!process.env.DATABASE_URL_TEST) return
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO "AgentLog" ("id", "taskName", "status", "duration")
         VALUES ('${TAG}-raw-sql', '${TAG}-raw-insert', 'success', '0s')`,
      ),
    ).rejects.toThrow()
  })
})

describe("L2 路由级 e2e：POST /api/conversations → 日志归属请求租户", () => {
  it("对话创建 → AgentLog 落入请求租户 WS_A（不落 default）", async () => {
    if (!process.env.DATABASE_URL_TEST) return
    const title = `${TAG}-conversation`
    const res = await conversationsPOST(
      makeRequest("/api/conversations", "POST", WS_A, { title }),
    )
    expect(res.status).toBe(201)

    // writeAgentLog 为 fire-and-forget，轮询等待落库
    const rows = await pollAgentLog("对话创建", WS_A)
    const hit = rows.find((r) => r.detail === title)
    expect(hit).toBeDefined()
    expect(hit!.workspaceId).toBe(WS_A)
    expect(hit!.workspaceId).not.toBe("default")
    expect(hit!.source).toBe("conversation")
  })
})
