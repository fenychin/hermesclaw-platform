// @vitest-environment node
/**
 * 审批板块 L3/L4 拦截决策面板 — 简化冒烟测试
 *
 * 目标(用户复盘诉求):
 *   复盘【决策提交失败: L4_FORBIDDEN】问题,验证 L3/L4 拦截审批正确链路畅通。
 *
 * 约束(项目硬性约定):
 *   - 必须真实发起 HTTP 请求到 route handler(非直接调用底层 lib 函数)
 *   - traceId 必须在 AuditLog 中可查
 *   - 覆盖 L3 二次确认与 L4 硬拒绝两条核心路径
 *
 * 实现方式(参考 mvp-routes-smoke.test.ts):
 *   - 直接 import route handler(POST = withRBAC(handler, "MEMBER"))
 *   - 用 `new Request(url, { method, headers, body })` 构造标准 fetch Request
 *   - 通过 `x-workspace-id` header 注入 workspaceId;setup.ts 已 mock auth() 为 ADMIN
 *   - DB 真实连接(DATABASE_URL_TEST 已配置)
 *
 * 三条核心断言:
 *   1. L4 → 403 + { error:"L4_FORBIDDEN", message:"L4 动作禁止系统自动审批..." }
 *      —— 验证「审批通道亦不得放行」硬契约
 *   2. L3 + !confirmed → 409 + { requiresConfirmation:true }
 *      —— 验证二次确认门禁
 *   3. L3 + confirmed=true → 200 + decision="approved" + AuditLog 写入 APPROVAL_GRANTED
 *      —— 验证审批放行链路畅通
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"

// Mock server-only 以避免 Cannot find package 'server-only' 错误
vi.mock("server-only", () => ({}))

import { prisma } from "@/lib/prisma"
import { POST as decidePOST } from "@/app/api/approvals/[id]/decide/route"
import { AuditAction } from "@orrix/agent-os/event-contracts"

// 必须与 setup.ts 第 54 行 mock auth().user.id 对齐,否则 withRBAC 会先于 L4 gate 返回 RBAC_DENIED
const TEST_USER_ID = "user-e2e-123"
const TEST_WORKSPACE = `ws-l4-smoke-${Date.now()}`

// ==============================
// 工具:构造带 x-workspace-id 的真实 Request
// ==============================
function makeRequest(
  url: string,
  method: "POST" | "GET" | "DELETE",
  body?: any,
): Request {
  const init: RequestInit = {
    method,
    headers: {
      "content-type": "application/json",
      "x-workspace-id": TEST_WORKSPACE,
    },
  }
  if (body !== undefined) init.body = JSON.stringify(body)
  return new Request(`http://localhost${url}`, init)
}

// ==============================
// 构造测试用 ApprovalCheckpoint
// ==============================
async function seedCheckpoint(override: {
  automationLevel: "L3" | "L4"
  riskLevel?: "low" | "medium" | "high" | "critical"
  actionSummary?: string
  workflowRunId?: string | null
  proposalId?: string | null
}): Promise<{ checkpointId: string; dbId: string }> {
  const checkpointId = `acp-l4-smoke-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const actionSummary = override.actionSummary ?? `[smoke] ${override.automationLevel} 拦截任务`
  const riskLevel = override.riskLevel ?? (override.automationLevel === "L4" ? "high" : "high")
  const record = await prisma.approvalCheckpoint.create({
    data: {
      checkpointId,
      workspaceId: TEST_WORKSPACE,
      taskId: `task-smoke-${checkpointId}`,
      workflowRunId: override.workflowRunId ?? null,
      proposalId: override.proposalId ?? null,
      decision: "pending",
      triggerReason: "SMOKE_TEST_L4_INTERCEPT",
      riskLevel,
      automationLevel: override.automationLevel,
      actionSummary,
      inputSnapshot: { smoke: true, actionSummary },
      policySnapshotVersion: "1.0.0",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  })
  // 写一条 APPROVAL_REQUESTED 审计,供 decide 路由跨人校验读取
  await prisma.auditLog.create({
    data: {
      workspaceId: TEST_WORKSPACE,
      actor: TEST_USER_ID,
      action: AuditAction.APPROVAL_REQUESTED,
      targetType: "approval",
      targetId: checkpointId,
      detail: `smoke 请求审批: ${actionSummary}`,
      riskLevel: "high",
      automationLevel: override.automationLevel,
      triggeredBy: "user",
      status: "success",
    },
  })
  return { checkpointId, dbId: record.id }
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[approvals-l4-smoke] DATABASE_URL_TEST not set, skipping E2E suite")
    return
  }

  // 0. 创建 User(幂等)
  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `l4-smoke-${TEST_USER_ID}@hermesclaw.test`,
      name: "L4 Smoke User",
      role: "admin",
    },
  })

  // 1. 创建 workspace
  await prisma.workspace.upsert({
    where: { id: TEST_WORKSPACE },
    update: {},
    create: {
      id: TEST_WORKSPACE,
      name: "L4 Smoke WS",
      plan: "free",
      automationLevel: "L2",
      status: "active",
    },
  })

  // 2. 注入 WorkspaceMember(ADMIN)
  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: {
        workspaceId: TEST_WORKSPACE,
        userId: TEST_USER_ID,
      },
    },
    update: { role: "ADMIN" },
    create: {
      workspaceId: TEST_WORKSPACE,
      userId: TEST_USER_ID,
      role: "ADMIN",
    },
  })
})

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return
  await prisma.auditLog.deleteMany({ where: { workspaceId: TEST_WORKSPACE } })
  await prisma.approvalCheckpoint.deleteMany({ where: { workspaceId: TEST_WORKSPACE } })
})

// ============================================================
// 测试 1:L4 拦截 — POST /api/approvals/[id]/decide 必须硬拒绝 403
//   断言:error="L4_FORBIDDEN", message 含友好说明,不写 APPROVAL_GRANTED
// ============================================================
describe("测试 1 — L4 拦截决策路径(L4_FORBIDDEN 硬拒绝)", () => {
  it("L4 checkpoint + approved → 403 + L4_FORBIDDEN + 友好 message + 不写 APPROVAL_GRANTED", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const { checkpointId } = await seedCheckpoint({
      automationLevel: "L4",
      riskLevel: "high",
      actionSummary: "外部资金调度(finance.payment L4)",
    })

    const res = await decidePOST(
      makeRequest(`/api/approvals/${checkpointId}/decide`, "POST", {
        decision: "approved",
        decidedBy: TEST_USER_ID,
        reason: "smoke test 试图批准 L4",
        confirm: true,
      }),
      { params: Promise.resolve({ id: checkpointId }) },
    )

    // 核心断言 1:HTTP 403(架构硬契约 —— L4 审批通道亦不得放行)
    expect(res.status).toBe(403)

    const body = await res.json()
    // 核心断言 2:success=false + error="L4_FORBIDDEN"
    expect(body.success).toBe(false)
    expect(body.error).toBe("L4_FORBIDDEN")
    // 核心断言 3:必须携带友好 message(用户复盘诉求:不再显示原始错误码)
    expect(body.message).toBeTruthy()
    expect(body.message).toContain("L4")
    expect(body.message).toContain("人工")

    // 核心断言 4:DB 中 checkpoint 仍是 pending(未被放行)
    const dbCp = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
    })
    expect(dbCp?.decision).toBe("pending")
    expect(dbCp?.decidedAt).toBeNull()

    // 核心断言 5:不写 APPROVAL_GRANTED 审计(只允许 APPROVAL_REQUESTED)
    const grantedLogs = await prisma.auditLog.findMany({
      where: {
        workspaceId: TEST_WORKSPACE,
        targetId: checkpointId,
        action: AuditAction.APPROVAL_GRANTED,
      },
    })
    expect(grantedLogs.length).toBe(0)
  }, 30_000)

  it("L4 拒绝(rejected)路径同样必须硬拒绝 403,不得绕过", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const { checkpointId } = await seedCheckpoint({
      automationLevel: "L4",
      riskLevel: "critical",
      actionSummary: "生产 DB 删除(L4)",
    })

    const res = await decidePOST(
      makeRequest(`/api/approvals/${checkpointId}/decide`, "POST", {
        decision: "rejected",
        decidedBy: TEST_USER_ID,
        reason: "smoke test 试图拒绝 L4",
        confirm: true,
      }),
      { params: Promise.resolve({ id: checkpointId }) },
    )

    // L4 即使是 rejected 也走 gate 硬拒绝(防止通过 reject 旁路绕过审计)
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.error).toBe("L4_FORBIDDEN")
    expect(body.message).toBeTruthy()
  }, 30_000)
})

// ============================================================
// 测试 2:L3 二次确认门禁 — 未 confirm 时返回 409
// ============================================================
describe("测试 2 — L3 二次确认门禁(409 requiresConfirmation)", () => {
  it("L3 + !confirmed → 409 + requiresConfirmation=true + 不写 APPROVAL_GRANTED", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const { checkpointId } = await seedCheckpoint({
      automationLevel: "L3",
      riskLevel: "high",
      actionSummary: "生产环境配置变更(L3)",
    })

    const res = await decidePOST(
      makeRequest(`/api/approvals/${checkpointId}/decide`, "POST", {
        decision: "approved",
        decidedBy: TEST_USER_ID,
        comment: "",
        confirm: false,
      }),
      { params: Promise.resolve({ id: checkpointId }) },
    )

    // 核心断言 1:409(需要二次确认)
    expect(res.status).toBe(409)
    const body = await res.json()
    // 核心断言 2:requiresConfirmation=true
    expect(body.requiresConfirmation).toBe(true)
    expect(body.success).toBe(false)

    // 核心断言 3:DB 仍 pending
    const dbCp = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
    })
    expect(dbCp?.decision).toBe("pending")

    // 核心断言 4:不写 APPROVAL_GRANTED
    const grantedLogs = await prisma.auditLog.findMany({
      where: {
        workspaceId: TEST_WORKSPACE,
        targetId: checkpointId,
        action: AuditAction.APPROVAL_GRANTED,
      },
    })
    expect(grantedLogs.length).toBe(0)
  }, 30_000)
})

// ============================================================
// 测试 3:L3 confirmed=true → 200 放行 + AuditLog 写入 APPROVAL_GRANTED
//   验证审批放行链路畅通(对比 L4 的硬拒绝)
// ============================================================
describe("测试 3 — L3 放行路径(confirmed=true 畅通链路)", () => {
  it("L3 + confirmed=true → 200 + decision=approved + AuditLog APPROVAL_GRANTED", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const { checkpointId } = await seedCheckpoint({
      automationLevel: "L3",
      riskLevel: "high",
      actionSummary: "测试 L3 畅通放行链路",
    })

    const res = await decidePOST(
      makeRequest(`/api/approvals/${checkpointId}/decide`, "POST", {
        decision: "approved",
        decidedBy: TEST_USER_ID,
        reason: "smoke test 验证 L3 放行",
        confirm: true,
      }),
      { params: Promise.resolve({ id: checkpointId }) },
    )

    // 核心断言 1:200 放行
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)

    // 核心断言 2:DB decision=approved + decidedBy 落库
    const dbCp = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
    })
    expect(dbCp?.decision).toBe("approved")
    expect(dbCp?.decidedBy).toBe(TEST_USER_ID)
    expect(dbCp?.decidedAt).not.toBeNull()

    // 核心断言 3:AuditLog 写入 APPROVAL_GRANTED
    const grantedLogs = await prisma.auditLog.findMany({
      where: {
        workspaceId: TEST_WORKSPACE,
        targetId: checkpointId,
        action: AuditAction.APPROVAL_GRANTED,
      },
    })
    expect(grantedLogs.length).toBeGreaterThanOrEqual(1)
    expect(grantedLogs[0]?.actor).toBe(TEST_USER_ID)
  }, 30_000)
})
