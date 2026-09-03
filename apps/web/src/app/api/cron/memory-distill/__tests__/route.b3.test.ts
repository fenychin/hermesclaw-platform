/**
 * M11 B3 回归测试:/api/cron/memory-distill 生产调用点
 *
 * 验证:
 * 1. 鉴权:无 Bearer 或错误 Bearer 返回 401(真实 cron-auth + CRON_SECRET env)
 * 2. 正确鉴权下,窗口内无记忆 → 200 + 空汇总,不调用提炼服务
 * 3. 有活跃记忆 → MemoryDistillService.runDistillForWorkspace 被调用
 *    (job: trigger=cron / tierScope=agent+project+org;ctx: ACTOR + traceId 贯穿)
 * 4. Forge 联动产物计入 summary(forgeSubmitted/forgeRejected)
 * 5. 单 workspace 失败隔离 → partial AuditLog(riskLevel=medium),仍返回 200
 * 6. 整体失败 → 200 + CRON_MEMORY_DISTILL_FAILED + failed AuditLog(riskLevel=high)
 * 7. workspaceResults 聚合限制 ≤ 50 条
 *
 * @module apps/web
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// ============================================================
// Mock 依赖
// ============================================================

const mockRunDistillForWorkspace = vi.fn()
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined)

vi.mock("@/lib/prisma", () => ({
  prisma: {
    memory: {
      findMany: vi.fn(),
    },
  },
}))

vi.mock("@/lib/server/memory/memory-distill-service", () => ({
  MemoryDistillService: {
    runDistillForWorkspace: (...args: unknown[]) => mockRunDistillForWorkspace(...args),
  },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}))

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// ============================================================
// 导入被测对象(在 mock 之后)
// ============================================================
import { GET } from "../route"
import { prisma } from "@/lib/prisma"

// ============================================================
// 测试数据
// ============================================================

function distillOutput(over?: {
  status?: string
  findings?: number
  promoted?: string[]
  forgeSubmitted?: number
  forgeRejected?: number
}) {
  const forgeOutcomes = [
    ...Array.from({ length: over?.forgeSubmitted ?? 0 }, (_, i) => ({
      findingId: `fnd-s-${i}`,
      forgeResult: {
        contractVersion: "0.1.0",
        draftId: `sld-${i}`,
        reviewPath: "uirr-five-layer",
        status: "submitted",
        approvalCheckpointId: `acp-${i}`,
      },
    })),
    ...Array.from({ length: over?.forgeRejected ?? 0 }, (_, i) => ({
      findingId: `fnd-r-${i}`,
      forgeResult: {
        contractVersion: "0.1.0",
        draftId: `forge-rejected-${i}`,
        reviewPath: "uirr-five-layer",
        status: "rejected-precheck",
        reason: "uirr-duplicate:L2",
      },
    })),
  ]
  return {
    result: {
      contractVersion: "0.1.0",
      jobId: "mjd-1",
      status: over?.status ?? "completed",
      findings: Array.from({ length: over?.findings ?? 0 }, (_, i) => ({
        findingId: `fnd-${i}`,
        kind: "pattern",
        statement: `主题 ${i} 模式`,
        evidenceMemoryIds: ["m-1"],
        confidence: 0.65,
      })),
      promotedMemoryIds: over?.promoted ?? [],
      tokensConsumed: 0,
      degradedTo: ["memory-distill:heuristic-only"],
    },
    forgeOutcomes,
  }
}

const req = () =>
  new Request("http://localhost/api/cron/memory-distill", {
    method: "GET",
    headers: { Authorization: "Bearer test-cron-secret" },
  })

// ============================================================
// 测试用例
// ============================================================

describe("M11 B3: /api/cron/memory-distill 生产调用点回归测试", () => {
  const originalEnv = process.env.CRON_SECRET

  beforeEach(() => {
    vi.clearAllMocks()
    mockWriteAuditLog.mockResolvedValue(undefined)
    process.env.CRON_SECRET = "test-cron-secret"
  })

  afterEach(() => {
    process.env.CRON_SECRET = originalEnv
  })

  it("无 Authorization 头应返回 401", async () => {
    const res = await GET(new Request("http://localhost/api/cron/memory-distill"))

    expect(res.status).toBe(401)
    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.error.code).toBe("UNAUTHORIZED")
    expect(mockRunDistillForWorkspace).not.toHaveBeenCalled()
  })

  it("错误 Bearer 应返回 401", async () => {
    const res = await GET(
      new Request("http://localhost/api/cron/memory-distill", {
        headers: { Authorization: "Bearer wrong-secret" },
      }),
    )
    expect(res.status).toBe(401)
  })

  it("窗口内无活跃记忆 → 200 + 空汇总,不调用提炼服务,写 completed 审计", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([])

    const res = await GET(req())
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.data.traceId).toMatch(/^cron-mem-distill-\d+-/)
    expect(body.data.workspacesScanned).toBe(0)
    expect(body.data.distillAttempts).toBe(0)
    expect(body.data.window.from).toBeTruthy()
    expect(body.data.window.to).toBeTruthy()
    expect(mockRunDistillForWorkspace).not.toHaveBeenCalled()

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "maintenance.memory-distill.completed",
        riskLevel: "low",
      }),
    )
  })

  it("有活跃记忆 → 构造契约 Job 调用提炼服务,产物计入 summary", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { workspaceId: "ws-1" },
    ])
    mockRunDistillForWorkspace.mockResolvedValue(
      distillOutput({ findings: 2, promoted: ["m-1"], forgeSubmitted: 1, forgeRejected: 1 }),
    )

    const res = await GET(req())
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.data.workspacesScanned).toBe(1)
    expect(body.data.distillAttempts).toBe(1)
    expect(body.data.distillSuccesses).toBe(1)
    expect(body.data.findingsTotal).toBe(2)
    expect(body.data.forgeSubmitted).toBe(1)
    expect(body.data.forgeRejected).toBe(1)
    expect(body.data.promotedMemories).toBe(1)
    expect(body.data.workspaceResults[0]).toEqual(
      expect.objectContaining({
        workspaceId: "ws-1",
        status: "completed",
        findings: 2,
        promoted: 1,
        forgeSubmitted: 1,
        forgeRejected: 1,
      }),
    )

    // 契约 Job + 上下文注入断言
    expect(mockRunDistillForWorkspace).toHaveBeenCalledTimes(1)
    const [job, ctx] = mockRunDistillForWorkspace.mock.calls[0]
    expect(job).toEqual(
      expect.objectContaining({
        workspaceId: "ws-1",
        trigger: "cron",
        tierScope: ["agent", "project", "org"],
        jobId: expect.stringMatching(/^mjd-/),
        window: {
          from: body.data.window.from,
          to: body.data.window.to,
        },
      }),
    )
    expect(ctx).toEqual({
      actor: "system:cron-memory-distill",
      traceId: body.data.traceId,
    })
  })

  it("单 workspace 提炼抛错 → 失败隔离,partial 审计(riskLevel=medium),仍 200", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { workspaceId: "ws-1" },
      { workspaceId: "ws-2" },
    ])
    mockRunDistillForWorkspace
      .mockRejectedValueOnce(new Error("契约校验失败"))
      .mockResolvedValueOnce(distillOutput({ findings: 1 }))

    const res = await GET(req())
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.data.distillAttempts).toBe(2)
    expect(body.data.distillSuccesses).toBe(1)
    expect(body.data.errors).toHaveLength(1)
    expect(body.data.errors[0].workspaceId).toBe("ws-1")
    expect(body.data.errors[0].error).toContain("契约校验失败")

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "maintenance.memory-distill.partial",
        riskLevel: "medium",
      }),
    )
  })

  it("AuditLog contextSnapshot 贯穿 traceId", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([])

    const res = await GET(req())
    const body = await res.json()
    const traceId = body.data.traceId

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        targetId: traceId,
        contextSnapshot: expect.objectContaining({ traceId }),
      }),
    )
  })

  it("workspaceResults 限制 ≤ 50 条,避免响应膨胀", async () => {
    const workspaces = Array.from({ length: 60 }, (_, i) => ({ workspaceId: `ws-${i}` }))
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(workspaces)
    mockRunDistillForWorkspace.mockResolvedValue(distillOutput())

    const res = await GET(req())
    const body = await res.json()

    expect(body.data.workspacesScanned).toBe(60)
    expect(body.data.workspaceResults.length).toBeLessThanOrEqual(50)
    expect(body.data.workspacesInResponse).toBe(50)
  })

  it("扫描阶段整体失败 → 200 + CRON_MEMORY_DISTILL_FAILED + failed 审计(high)", async () => {
    ;(prisma.memory.findMany as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("数据库连接失败"),
    )

    const res = await GET(req())
    expect(res.status).toBe(200)

    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.error.code).toBe("CRON_MEMORY_DISTILL_FAILED")
    expect(body.error.message).toContain("数据库连接失败")
    expect(body.error.traceId).toMatch(/^cron-mem-distill-/)

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "maintenance.memory-distill.failed",
        riskLevel: "high",
      }),
    )
  })
})
