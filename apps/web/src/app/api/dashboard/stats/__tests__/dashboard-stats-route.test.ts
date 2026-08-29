/**
 * P5-5/P6-1 回归测试：/api/dashboard/stats 动态 import 行业包链路
 *
 * 验证点（RT-501 底座剥离后 + Phase 6 能力缝正式化）：
 *   1. 路由通过动态 import 加载行业包 handler（路径按 ctx.industryId 解析，路由零行业常量）
 *   2. workspace 安装行业包后返回 200 且 KPI 数据结构与前端 DashboardStats 契约对齐
 *   3. workspace 无行业包安装记录时降级 503（不抛 500）
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"
import { prisma } from "@/lib/prisma"
import request from "supertest"
import { createServer, IncomingMessage, ServerResponse } from "http"

const currentMockUser = {
  id: "user-admin-ds",
  email: "admin-ds@hermesclaw.ai",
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

    const { GET } = await import("@/app/api/dashboard/stats/route")
    await writeWebResponse(res, await GET(webReq, { params: {} } as any))
  } catch (error: any) {
    res.statusCode = 500
    res.end(JSON.stringify({ error: error.message }))
  }
})

const workspaceId = "ws-test-ds"
const workspaceIdNoPack = "ws-test-ds-nopack"

async function cleanData() {
  try {
    await prisma.industryPackInstallation.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.inquiry.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.task.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.project.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.workflowRun.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.marketIntelligence.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.workspaceSettings.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, workspaceIdNoPack] } } })
    await prisma.user.deleteMany({ where: { id: "user-admin-ds" } })
  } catch (err) {
    console.error("[cleanData] Error:", err)
  }
}

describe("P5-5: /api/dashboard/stats 行业包动态加载链路", () => {
  beforeAll(async () => {
    await cleanData()
    await prisma.user.create({
      data: { id: "user-admin-ds", name: "Admin DS", email: "admin-ds@hermesclaw.ai", role: "ADMIN" }
    })
    await prisma.workspace.create({
      data: { id: workspaceId, name: "Stats Workspace", automationLevel: "L2" }
    })
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: "user-admin-ds", role: "ADMIN" }
    })
    await prisma.workspaceSettings.create({
      data: { workspaceId, defaultModel: "deepseek-chat", taskProviderMap: "{}", workflowEngine: "local" }
    })
    // P6-1：industryId 由 IndustryPackInstallation 推导，安装记录是行业 KPI 可用的前提
    await prisma.industryPackInstallation.create({
      data: {
        installationId: `install-${workspaceId}-ds`,
        workspaceId,
        packId: "foreign-trade",
        packName: "外贸行业包",
        packVersion: "1.2.0",
        status: "installed",
        installedAt: new Date(),
        manifest: { packId: "foreign-trade", version: "1.2.0" },
      }
    })
    // 负向用例 workspace：有成员关系但无行业包安装记录
    await prisma.workspace.create({
      data: { id: workspaceIdNoPack, name: "Stats Workspace No Pack", automationLevel: "L2" }
    })
    await prisma.workspaceMember.create({
      data: { workspaceId: workspaceIdNoPack, userId: "user-admin-ds", role: "ADMIN" }
    })
    await prisma.workspaceSettings.create({
      data: { workspaceId: workspaceIdNoPack, defaultModel: "deepseek-chat", taskProviderMap: "{}", workflowEngine: "local" }
    })
    // 2 条询盘（今天 1 条 + 昨天 1 条）
    const now = new Date()
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0)
    await prisma.inquiry.create({
      data: {
        id: "inq-ds-1", workspaceId, summary: "T1", priority: "mid",
        channel: "email", replied: false,
        companyName: "Acme", fromCountry: "US", countryFlag: "🇺🇸",
        createdAt: new Date(todayStart.getTime() + 3600_000),
        receivedAt: new Date(todayStart.getTime() + 3600_000)
      }
    })
    await prisma.inquiry.create({
      data: {
        id: "inq-ds-2", workspaceId, summary: "T2", priority: "high",
        channel: "email", replied: false,
        companyName: "Beta", fromCountry: "DE", countryFlag: "🇩🇪",
        createdAt: new Date(todayStart.getTime() - 86400_000),
        receivedAt: new Date(todayStart.getTime() - 86400_000)
      }
    })
  })

  afterAll(async () => {
    await cleanData()
  })

  it("行业包可用时返回 200，KPI 结构与前端 DashboardStats 契约对齐", async () => {
    const res = await request(app).get("/api/dashboard/stats").set("x-workspace-id", workspaceId)

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    const data = res.body.data
    expect(data.todayInquiries).toBe(1)
    expect(data.followingCustomers).toBe(2)
    expect(data.urgentCount).toBe(1) // 1 条 high 未回复
    expect(Array.isArray(data.weeklyWorkflowRuns)).toBe(true)
    expect(Array.isArray(data.dailyInquiryTrend)).toBe(true)
    expect(data.dailyInquiryTrend).toHaveLength(14)
    expect(Array.isArray(data.geoDistribution)).toBe(true)
    expect(Array.isArray(data.riskRadar)).toBe(true)
    expect(Array.isArray(data.industrySentiments)).toBe(true)
    expect(Array.isArray(data.predictiveIndicators)).toBe(true)
    expect(data.sparklines).toBeDefined()
    expect(data.trends).toBeDefined()
    expect(data.comparisons).toBeDefined()
  })

  it("P6-1：workspace 无行业包安装记录时降级 503（industryId 为空，不抛 500）", async () => {
    const res = await request(app).get("/api/dashboard/stats").set("x-workspace-id", workspaceIdNoPack)

    expect(res.status).toBe(503)
    expect(res.body.success).toBe(false)
  })
})
