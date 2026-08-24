// @vitest-environment node
/**
 * P0 级治理缺口回归测试 — Harness 升级提案审批链路闭环
 *
 * 复盘背景:
 *   审查发现 approve/route.ts 存在 3 个 P0 级治理缺口:
 *   P0-1: 完全不调用 decideApprovalCheckpoint,导致 ApprovalCheckpoint 永远停在 pending
 *   P0-2: 完全不调用 checkAutomationGate,ADMIN 可绕过 L4 强约束
 *   P0-3: hermes-kernel 要求 status==="pending" 但 proposal-engine 创建时 status="draft",矛盾
 *
 * 本测试覆盖:
 *   1. L4 风险提案 → approve 必须硬拒绝 403 + L4_FORBIDDEN(不得放行)
 *   2. L3/high 风险提案 → approve 必须联动 decideApprovalCheckpoint:
 *      a. ApprovalCheckpoint.decision 从 pending 变为 approved
 *      b. AuditLog 写入 APPROVAL_GRANTED
 *   3. draft 状态提案 → approve 必须能正常放行(P0-3 修复:允许 draft → approved)
 *
 * 约束(项目硬性约定):
 *   - 真实 HTTP 请求到 route handler(非直接调用底层 lib)
 *   - 真实 DB 连接(DATABASE_URL_TEST)
 *   - traceId 在 AuditLog 中可查
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"

vi.mock("server-only", () => ({}))

import { prisma } from "@/lib/prisma"
import { POST as approvePOST } from "@/app/api/harness/proposals/[id]/approve/route"
import { AuditAction } from "@orrix/agent-os/event-contracts"

const TEST_USER_ID = "user-e2e-123" // 与 setup.ts mock auth().user.id 对齐
const TEST_WORKSPACE = `ws-harness-p0-${Date.now()}`

function makeRequest(url: string, method: "POST" | "GET", body?: any): Request {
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
// 构造测试用 HarnessProposal + 关联 ApprovalCheckpoint
// ==============================
async function seedProposalAndCheckpoint(override: {
  automationLevel: "L3" | "L4"
  riskLevel: "high" | "critical"
  initialProposalStatus?: "draft" | "pending"
  actionSummary?: string
}): Promise<{ proposalId: string; proposalDbId: string; checkpointId: string }> {
  const proposalDbId = `hep-p0-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const proposalId = `HEP-P0-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const checkpointId = `acp-p0-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const actionSummary = override.actionSummary ?? `[P0-smoke] ${override.automationLevel} 提案`

  // 1. 写 HarnessProposal
  await prisma.harnessProposal.create({
    data: {
      id: proposalDbId,
      proposalId,
      workspaceId: TEST_WORKSPACE,
      triggeredBy: "auto",
      triggerReason: "EVAL_WINDOW_ADAPTIVE",
      problemStatement: `P0 测试提案: ${actionSummary}`,
      evidence: JSON.stringify(["P0 smoke 测试证据"]),
      proposedChange: {
        targetComponent: "任务边界",
        description: actionSummary,
        riskLevel: override.riskLevel,
        automationLevel: override.automationLevel,
      },
      targetSkillId: null,
      requiresHumanApproval: true,
      estimatedImpact: "P0 测试",
      affectedAgents: JSON.stringify([]),
      rollbackPlan: "回滚到上一个快照",
      status: override.initialProposalStatus ?? "draft",
      previousSnapshot: { agentId: "default-agent" },
    },
  })

  // 2. 写关联的 ApprovalCheckpoint(pending)
  await prisma.approvalCheckpoint.create({
    data: {
      checkpointId,
      workspaceId: TEST_WORKSPACE,
      taskId: null,
      workflowRunId: null,
      proposalId: proposalDbId, // 关联到 proposal 的内部 cuid
      decision: "pending",
      triggerReason: "EVAL_PROPOSAL_GENERATED",
      riskLevel: override.riskLevel,
      automationLevel: override.automationLevel,
      actionSummary,
      inputSnapshot: { proposalId: proposalDbId, smoke: true },
      policySnapshotVersion: "1.0.0",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  })

  // 3. 写 APPROVAL_REQUESTED 审计
  await prisma.auditLog.create({
    data: {
      workspaceId: TEST_WORKSPACE,
      actor: TEST_USER_ID,
      action: AuditAction.APPROVAL_REQUESTED,
      targetType: "approval",
      targetId: checkpointId,
      detail: `P0 smoke: 请求审批 ${actionSummary}`,
      riskLevel: "high",
      automationLevel: override.automationLevel,
      triggeredBy: "user",
      status: "success",
    },
  })

  return { proposalId, proposalDbId, checkpointId }
}

beforeAll(async () => {
  if (!process.env.DATABASE_URL_TEST) {
    console.warn("[harness-approve-p0-smoke] DATABASE_URL_TEST not set, skipping")
    return
  }
  await prisma.user.upsert({
    where: { id: TEST_USER_ID },
    update: {},
    create: {
      id: TEST_USER_ID,
      email: `p0-smoke-${TEST_USER_ID}@hermesclaw.test`,
      name: "P0 Smoke User",
      role: "admin",
    },
  })
  await prisma.workspace.upsert({
    where: { id: TEST_WORKSPACE },
    update: {},
    create: {
      id: TEST_WORKSPACE,
      name: "P0 Smoke WS",
      plan: "free",
      automationLevel: "L2",
      status: "active",
    },
  })
  await prisma.workspaceMember.upsert({
    where: {
      workspaceId_userId: { workspaceId: TEST_WORKSPACE, userId: TEST_USER_ID },
    },
    update: { role: "ADMIN" },
    create: { workspaceId: TEST_WORKSPACE, userId: TEST_USER_ID, role: "ADMIN" },
  })
})

afterAll(async () => {
  if (!process.env.DATABASE_URL_TEST) return
  await prisma.auditLog.deleteMany({ where: { workspaceId: TEST_WORKSPACE } })
  await prisma.approvalCheckpoint.deleteMany({ where: { workspaceId: TEST_WORKSPACE } })
  await prisma.harnessProposal.deleteMany({ where: { workspaceId: TEST_WORKSPACE } })
})

// ============================================================
// 测试 1(P0-2):L4 风险提案 approve 必须硬拒绝 403 + L4_FORBIDDEN
//   修复前:approve/route.ts 不调用 checkAutomationGate,ADMIN 可直接放行 L4
//   修复后:必须先过 L4 门禁,L4 → 403 + L4_FORBIDDEN + 友好 message
// ============================================================
describe("测试 1 — P0-2: L4 提案 approve 必须硬拒绝(L4 门禁)", () => {
  it("L4 + high 风险提案 → 403 + L4_FORBIDDEN + 友好 message + 不写 APPROVAL_GRANTED", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const { proposalDbId, checkpointId } = await seedProposalAndCheckpoint({
      automationLevel: "L4",
      riskLevel: "high",
      actionSummary: "外部资金调度(L4 提案)",
    })

    const res = await approvePOST(
      makeRequest(`/api/harness/proposals/${proposalDbId}/approve`, "POST", {
        confirmText: "P0 测试:试图批准 L4 提案",
      }),
      { params: Promise.resolve({ id: proposalDbId }) } as any,
    )

    // 核心断言 1:403 拒绝(L4 强约束,ADMIN 不可绕过)
    expect(res.status).toBe(403)
    const body = await res.json()
    // 核心断言 2:error=L4_FORBIDDEN
    expect(body.success).toBe(false)
    expect(body.error).toBe("L4_FORBIDDEN")
    // 核心断言 3:友好 message
    expect(body.message).toBeTruthy()
    expect(body.message).toContain("L4")

    // 核心断言 4:DB 中 ApprovalCheckpoint 仍是 pending(未被放行)
    const dbCp = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
    })
    expect(dbCp?.decision).toBe("pending")

    // 核心断言 5:不写 APPROVAL_GRANTED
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
// 测试 2(P0-1):L3/high 风险提案 approve 必须联动 decideApprovalCheckpoint
//   修复前:approve/route.ts 只更新 HarnessProposal,ApprovalCheckpoint 永远停在 pending
//   修复后:必须同步调用 decideApprovalCheckpoint,使 checkpoint.decision=approved
// ============================================================
describe("测试 2 — P0-1: L3 提案 approve 联动 decideApprovalCheckpoint", () => {
  it("L3 + high 风险提案 → approve 后 ApprovalCheckpoint.decision=approved + AuditLog APPROVAL_GRANTED", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const { proposalDbId, checkpointId } = await seedProposalAndCheckpoint({
      automationLevel: "L3",
      riskLevel: "high",
      initialProposalStatus: "pending", // P0-3 修复:hermes-kernel 要求 status=pending
      actionSummary: "L3 high 提案测试联动 decide",
    })

    const res = await approvePOST(
      makeRequest(`/api/harness/proposals/${proposalDbId}/approve`, "POST", {
        confirmText: "P0 测试:确认批准 L3 high 提案",
        confirm: true,
      }),
      { params: Promise.resolve({ id: proposalDbId }) } as any,
    )

    // 核心断言 1:approve 成功(200 或 400 都可能,取决于 hermes-kernel,但不应是 403)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.success).toBe(true)

    // 核心断言 2:ApprovalCheckpoint.decision 从 pending 变为 approved(P0-1 修复关键)
    const dbCp = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
    })
    expect(dbCp?.decision).toBe("approved")
    expect(dbCp?.decidedBy).toBeTruthy()

    // 核心断言 3:AuditLog 写入 APPROVAL_GRANTED(P0-1 修复关键)
    const grantedLogs = await prisma.auditLog.findMany({
      where: {
        workspaceId: TEST_WORKSPACE,
        targetId: checkpointId,
        action: AuditAction.APPROVAL_GRANTED,
      },
    })
    expect(grantedLogs.length).toBeGreaterThanOrEqual(1)
  }, 30_000)
})

// ============================================================
// 测试 3(P0-3):draft 状态提案 approve 必须正常放行
//   修复前:hermes-kernel 要求 status==="pending",但 proposal-engine 创建时 status="draft"
//          → 提案永远无法被 approve
//   修复后:approve 路由允许 draft/pending 两种状态进入审批
// ============================================================
describe("测试 3 — P0-3: draft 状态提案 approve 必须能放行", () => {
  it("draft 状态 + L3 + high → approve 成功(不返回 400 「状态为 draft,不可审批」)", async () => {
    if (!process.env.DATABASE_URL_TEST) return

    const { proposalDbId, checkpointId } = await seedProposalAndCheckpoint({
      automationLevel: "L3",
      riskLevel: "high",
      initialProposalStatus: "draft", // proposal-engine 默认创建的状态
      actionSummary: "draft 提案测试状态迁移",
    })

    const res = await approvePOST(
      makeRequest(`/api/harness/proposals/${proposalDbId}/approve`, "POST", {
        confirmText: "P0 测试:批准 draft 提案",
        confirm: true,
      }),
      { params: Promise.resolve({ id: proposalDbId }) } as any,
    )

    // 核心断言 1:不应返回 400「提案状态为 draft,不可审批」
    expect(res.status).not.toBe(400)
    // 应该是 200 成功
    expect(res.status).toBe(200)

    // 核心断言 2:HarnessProposal.status 变为 approved 或 canary
    const dbProposal = await prisma.harnessProposal.findUnique({
      where: { id: proposalDbId },
    })
    expect(["approved", "canary", "active"]).toContain(dbProposal?.status)

    // 核心断言 3:ApprovalCheckpoint 联动更新
    const dbCp = await prisma.approvalCheckpoint.findUnique({
      where: { checkpointId },
    })
    expect(dbCp?.decision).toBe("approved")
  }, 30_000)
})
