/**
 * P6-1 回归测试：/api/inquiries 动态 import 行业包链路（能力缝正式化）
 *
 * 验证点：
 *   1. handler 路径按 ctx.industryId 动态解析（路由零行业常量）
 *   2. workspace 安装行业包后 GET 返回 200，列表结构与前端契约对齐
 *      （items/total/page/limit + customerName/product/country 别名映射）
 *   3. workspace 无行业包安装记录时降级 503（不抛 500）
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"
import { prisma } from "@/lib/prisma"
import request from "supertest"
import { createServer, IncomingMessage, ServerResponse } from "http"

const currentMockUser = {
  id: "user-admin-inq",
  email: "admin-inq@hermesclaw.ai",
  role: "ADMIN"
}

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: {
      id: currentMockUser.id,
      email: currentMockUser.email,
      name: "Mock User",
      role: currentMockUser.role
    }
  })),
  handlers: { GET: vi.fn(), POST: vi.fn() },
  signIn: vi.fn(),
  signOut: vi.fn()
}))

function getRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ""
    req.on("data", (chunk) => { body += chunk })
    req.on("end", () => resolve(body))
    req.on("error", (err) => reject(err))
  })
}

async function writeWebResponse(res: ServerResponse, webRes: Response) {
  res.statusCode = webRes.status
  webRes.headers.forEach((value, key) => res.setHeader(key, value))
  const text = await webRes.text()
  res.end(text)
}

const app = createServer(async (req, res) => {
  try {
    const method = req.method || "GET"
    const headers = new Headers()
    Object.entries(req.headers).forEach(([key, val]) => {
      if (typeof val === "string") headers.set(key, val)
      else if (Array.isArray(val)) val.forEach((v) => headers.append(key, v))
    })
    let body: string | undefined
    if (["POST", "PUT", "PATCH"].includes(method)) body = await getRequestBody(req)
    const webReq = new Request(`http://localhost${req.url}`, { method, headers, body })

    const { GET } = await import("@/app/api/inquiries/route")
    await writeWebResponse(res, await GET(webReq, { params: {} } as any))
  } catch (error: any) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: error.message }))
  }
})

const workspaceId = "ws-test-inq"
const workspaceIdNoPack = "ws-test-inq-nopack"

async function cleanData() {
  try {
    await prisma.industryPackInstallation.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.quotation.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.inquiry.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.workspaceSettings.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.user.deleteMany({ where: { id: "user-admin-inq" } })
  } catch (err) {
    console.error("[cleanData] Error:", err)
  }
}

describe("P6-1: /api/inquiries 行业包动态加载链路", () => {
  beforeAll(async () => {
    await cleanData()
    await prisma.user.create({
      data: { id: "user-admin-inq", name: "Admin Inq", email: "admin-inq@hermesclaw.ai", role: "ADMIN" }
    })

    // 正向 workspace：安装行业包 + 2 条询盘
    await prisma.workspace.create({
      data: { id: workspaceId, name: "Inq Workspace", automationLevel: "L2" }
    })
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: "user-admin-inq", role: "ADMIN" }
    })
    await prisma.workspaceSettings.create({
      data: { workspaceId, defaultModel: "deepseek-chat", taskProviderMap: "{}", workflowEngine: "local" }
    })
    // P6-1：industryId 由 IndustryPackInstallation 推导，安装记录是 handler 可加载的前提
    await prisma.industryPackInstallation.create({
      data: {
        installationId: `install-${workspaceId}-inq`,
        workspaceId,
        packId: "foreign-trade",
        packName: "外贸行业包",
        packVersion: "1.2.0",
        status: "installed",
        installedAt: new Date(),
        manifest: { packId: "foreign-trade", version: "1.2.0" },
      }
    })
    const now = new Date()
    await prisma.inquiry.create({
      data: {
        id: "inq-p61-1", workspaceId, summary: "报价咨询 quotation", priority: "high",
        channel: "email", replied: false,
        companyName: "Gamma", fromCountry: "US", countryFlag: "🇺🇸",
        createdAt: now, receivedAt: now,
      }
    })
    await prisma.inquiry.create({
      data: {
        id: "inq-p61-2", workspaceId, summary: "样品 sample request", priority: "low",
        channel: "email", replied: false,
        companyName: "Delta", fromCountry: "DE", countryFlag: "🇩🇪",
        createdAt: now, receivedAt: now,
      }
    })

    // 负向 workspace：有成员关系但无行业包安装记录
    await prisma.workspace.create({
      data: { id: workspaceIdNoPack, name: "Inq Workspace No Pack", automationLevel: "L2" }
    })
    await prisma.workspaceMember.create({
      data: { workspaceId: workspaceIdNoPack, userId: "user-admin-inq", role: "ADMIN" }
    })
    await prisma.workspaceSettings.create({
      data: { workspaceId: workspaceIdNoPack, defaultModel: "deepseek-chat", taskProviderMap: "{}", workflowEngine: "local" }
    })
  })

  afterAll(async () => {
    await cleanData()
  })

  it("行业包可用时 GET 返回 200，列表结构与前端契约对齐（别名映射 + 分页）", async () => {
    const res = await request(app).get("/api/inquiries").set("x-workspace-id", workspaceId)

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    const data = res.body.data
    expect(data.total).toBe(2)
    expect(data.items).toHaveLength(2)
    // BUG-01 别名映射：companyName→customerName、summary→product、fromCountry→country
    const first = data.items[0] // 优先级排序：high 在前
    expect(first.priority).toBe("high")
    const hasAliasFields = ["customerName", "product", "country"].every((k) => k in first)
    expect(hasAliasFields).toBe(true)
    // mid→medium 归一化
    const noMidPriority = data.items.every((i: any) => i.priority !== "mid")
    expect(noMidPriority).toBe(true)
  })

  it("workspace 无行业包安装记录时降级 503（industryId 为空，不抛 500）", async () => {
    const res = await request(app).get("/api/inquiries").set("x-workspace-id", workspaceIdNoPack)

    expect(res.status).toBe(503)
    expect(res.body.success).toBe(false)
  })
})
