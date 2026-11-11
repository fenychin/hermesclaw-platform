/**
 * 项目级数据隔离红线测试（2026-10-15 项目多用户协作）
 *
 * 覆盖 [长期红线]：
 *   1. project-access 门禁：非成员 404 防枚举 / 角色不足 403 / 管理员豁免 / dev 兜底
 *   2. listProjects / listArchivedProjects：非管理员强制成员过滤 + 真实 memberCount
 *   3. getConversation：项目共享会话成员只读、个人会话创建者专属（管理员也不例外）
 *   4. project-member-service：唯一群主保护 / workspace 成员资格校验 / 幂等
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ── Mocks ──────────────────────────────────────────────────────────────────

vi.mock("@/lib/prisma", () => ({ prisma: {} as unknown as import("@/generated/prisma-v3/client").PrismaClient }))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  actorFromSession: vi.fn().mockResolvedValue("tester@example.com"),
  createAuditEntry: vi.fn().mockResolvedValue({ id: "audit-1" }),
  updateAuditEntry: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: vi.fn(),
}))

vi.mock("@/lib/server/agent-log", () => ({ writeAgentLog: vi.fn().mockResolvedValue(undefined) }))

import { prisma } from "@/lib/prisma"
import { resolveProjectAccess, assertProjectAccess, isProjectAdmin } from "@/lib/server/project-access"
import { findProjectOrThrow } from "@/lib/server/project-helpers"
import { listProjects } from "@/lib/server/project-service"
import { getConversation } from "@/lib/server/conversation-mutations"
import {
  addProjectMember,
  removeProjectMember,
  changeProjectMemberRole,
  inviteProjectMemberByEmail,
  ProjectMemberServiceError,
} from "@/lib/server/project-member-service"

type PrismaMock = Record<string, Record<string, ReturnType<typeof vi.fn>>>

function setModel(model: string, method: string, impl: ReturnType<typeof vi.fn>) {
  ;(prisma as unknown as PrismaMock)[model] ??= {}
  ;(prisma as unknown as PrismaMock)[model][method] = impl
}

function makeProject(overrides: Record<string, unknown> = {}) {
  return {
    id: "proj-1", workspaceId: "ws-1", name: "测试项目", type: "product-line", status: "active",
    owner: "owner@example.com", relatedClient: null, country: null, productLine: null,
    activeAgents: "[]", riskPoints: "[]", nextActions: "[]", tags: "[]",
    deletedAt: null, createdAt: new Date("2026-01-01"), updatedAt: new Date("2026-01-02"),
    ...overrides,
  }
}

const ctx = (role: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER", userId?: string) => ({
  workspaceId: "ws-1", role, ...(userId ? { userId } : {}),
})

function errorStatus(res: unknown): number {
  return (res as Response).status
}

// ── 1. project-access 门禁 ─────────────────────────────────────────────────

describe("resolveProjectAccess / assertProjectAccess [长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  it("非项目成员（workspace MEMBER）访问他人项目 → 404 防枚举", async () => {
    setModel("project", "findFirst", vi.fn().mockResolvedValue(makeProject()))
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue(null))
    const res = await assertProjectAccess(ctx("MEMBER", "user-b"), "proj-1", "VIEWER")
    expect(res instanceof Response).toBe(true)
    expect(errorStatus(res)).toBe(404)
  })

  it("项目成员 VIEWER 可读，但写操作（minRole=MEMBER）→ 403", async () => {
    setModel("project", "findFirst", vi.fn().mockResolvedValue(makeProject()))
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue({ role: "VIEWER" }))
    const ok = await assertProjectAccess(ctx("MEMBER", "user-b"), "proj-1", "VIEWER")
    expect(ok instanceof Response).toBe(false)
    const denied = await assertProjectAccess(ctx("MEMBER", "user-b"), "proj-1", "MEMBER")
    expect(denied instanceof Response).toBe(true)
    expect(errorStatus(denied)).toBe(403)
  })

  it("项目 OWNER 可通过 MEMBER 门禁", async () => {
    setModel("project", "findFirst", vi.fn().mockResolvedValue(makeProject()))
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue({ role: "OWNER" }))
    const res = await assertProjectAccess(ctx("MEMBER", "user-a"), "proj-1", "MEMBER")
    expect(res instanceof Response).toBe(false)
  })

  it("workspace ADMIN 豁免成员校验（无成员记录也可访问）", async () => {
    setModel("project", "findFirst", vi.fn().mockResolvedValue(makeProject()))
    const findMember = vi.fn()
    setModel("projectMember", "findUnique", findMember)
    const access = await resolveProjectAccess(ctx("ADMIN", "admin-1"), "proj-1")
    expect(access.ok).toBe(true)
    expect(findMember).not.toHaveBeenCalled()
  })

  it("ctx.userId 缺失（dev DEV_BYPASS_AUTH 兜底）→ 放行且不查成员表", async () => {
    setModel("project", "findFirst", vi.fn().mockResolvedValue(makeProject()))
    const findMember = vi.fn()
    setModel("projectMember", "findUnique", findMember)
    const access = await resolveProjectAccess(ctx("MEMBER"), "proj-1")
    expect(access.ok).toBe(true)
    expect(findMember).not.toHaveBeenCalled()
  })

  it("软删除项目 → 404（R-03 边界保持）", async () => {
    setModel("project", "findFirst", vi.fn().mockResolvedValue(null))
    const res = await assertProjectAccess(ctx("ADMIN", "admin-1"), "proj-1", "VIEWER")
    expect(res instanceof Response).toBe(true)
    expect(errorStatus(res)).toBe(404)
  })

  it("跨 workspace 项目 → 404", async () => {
    setModel("project", "findFirst", vi.fn().mockResolvedValue(null))
    const res = await assertProjectAccess(ctx("MEMBER", "user-a"), "proj-other-ws", "VIEWER")
    expect(res instanceof Response).toBe(true)
    expect(errorStatus(res)).toBe(404)
  })

  it("findProjectOrThrow 透传门禁结果（成员场景返回 Project）", async () => {
    const project = makeProject()
    setModel("project", "findFirst", vi.fn().mockResolvedValue(project))
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue({ role: "MEMBER" }))
    const res = await findProjectOrThrow("proj-1", ctx("MEMBER", "user-a"), "MEMBER")
    expect(res instanceof Response).toBe(false)
    expect((res as { id: string }).id).toBe("proj-1")
  })

  it("isProjectAdmin：null（豁免）与 OWNER 均视为项目管理员", () => {
    expect(isProjectAdmin(null)).toBe(true)
    expect(isProjectAdmin("OWNER")).toBe(true)
    expect(isProjectAdmin("MEMBER")).toBe(false)
    expect(isProjectAdmin("VIEWER")).toBe(false)
  })
})

// ── 2. listProjects 过滤 ───────────────────────────────────────────────────

describe("listProjects 成员过滤 [长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  function setupListMocks() {
    setModel("project", "findMany", vi.fn().mockImplementation(({ where }: { where: Record<string, unknown> }) => {
      ;(setupListMocks as { capturedWhere?: Record<string, unknown> }).capturedWhere = where
      return Promise.resolve([makeProject()])
    }))
    ;(setupListMocks as { capturedWhere?: Record<string, unknown> }).capturedWhere = undefined
    setModel("project", "count", vi.fn().mockResolvedValue(1))
    setModel("workflowRun", "findMany", vi.fn().mockResolvedValue([]))
    setModel("task", "findMany", vi.fn().mockResolvedValue([]))
    setModel("projectMember", "groupBy", vi.fn().mockResolvedValue([{ projectId: "proj-1", _count: { projectId: 3 } }]))
  }

  it("workspace MEMBER 仅看到自己被拉入的项目（强制 members.some 过滤）", async () => {
    setupListMocks()
    await listProjects("ws-1", "active", 1, 20, { userId: "user-a", role: "MEMBER" })
    const where = (setupListMocks as { capturedWhere?: Record<string, unknown> }).capturedWhere!
    expect(where.members).toEqual({ some: { memberType: "USER", userId: "user-a" } })
  })

  it("workspace ADMIN 无成员过滤（豁免）", async () => {
    setupListMocks()
    await listProjects("ws-1", "active", 1, 20, { userId: "admin-1", role: "ADMIN" })
    const where = (setupListMocks as { capturedWhere?: Record<string, unknown> }).capturedWhere!
    expect(where.members).toBeUndefined()
  })

  it("memberCount 使用真实成员计数（替换原伪造值）", async () => {
    setupListMocks()
    const result = await listProjects("ws-1", "active", 1, 20, { userId: "admin-1", role: "ADMIN" })
    expect(result.projects[0].memberCount).toBe(3)
  })
})

// ── 3. getConversation 项目共享可见性 ───────────────────────────────────────

describe("getConversation 项目共享会话可见性 [长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  function setupConversation(conv: Record<string, unknown>) {
    setModel("conversation", "findUnique", vi.fn().mockResolvedValue({
      id: "conv-1", workspaceId: "ws-1", userId: "user-a", projectId: null,
      title: "会话", messages: [], createdAt: new Date(), updatedAt: new Date(),
      ...conv,
    }))
    setModel("reasoningTrace", "findMany", vi.fn().mockResolvedValue([]))
  }

  it("项目共享会话：同项目成员（非创建者）可读", async () => {
    setupConversation({ projectId: "proj-1" })
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue({ id: "pm-1", role: "MEMBER" }))
    const conv = await getConversation("conv-1", { workspaceId: "ws-1", userId: "user-b", role: "MEMBER" })
    expect(conv.id).toBe("conv-1")
  })

  it("个人会话（无 projectId）：非创建者一律 403（管理员也不例外）", async () => {
    setupConversation({ projectId: null })
    const adminTry = getConversation("conv-1", { workspaceId: "ws-1", userId: "admin-1", role: "ADMIN" })
    await expect(adminTry).rejects.toMatchObject({ httpStatus: 403 })
  })

  it("项目会话但非项目成员：403", async () => {
    setupConversation({ projectId: "proj-1" })
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue(null))
    const attempt = getConversation("conv-1", { workspaceId: "ws-1", userId: "user-c", role: "MEMBER" })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 403 })
  })

  it("跨 workspace 的同 projectId 会话：fail-closed 403", async () => {
    setupConversation({ projectId: "proj-1", workspaceId: "ws-other" })
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue({ id: "pm-1", role: "MEMBER" }))
    const attempt = getConversation("conv-1", { workspaceId: "ws-1", userId: "user-b", role: "MEMBER" })
    await expect(attempt).rejects.toMatchObject({ httpStatus: 403 })
  })
})

// ── 4. project-member-service 保护规则 ─────────────────────────────────────

describe("project-member-service [长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  it("添加 USER 成员：目标用户不是 workspace 成员 → 404 拒绝（邀请范围=本 workspace）", async () => {
    setModel("user", "findUnique", vi.fn().mockResolvedValue({ id: "user-x", email: "x@example.com" }))
    setModel("workspaceMember", "findUnique", vi.fn().mockResolvedValue(null))
    const attempt = addProjectMember("proj-1", "ws-1", { memberType: "USER", userId: "user-x", role: "MEMBER" }, "owner@example.com")
    await expect(attempt).rejects.toMatchObject({ httpStatus: 404 })
  })

  it("添加 USER 成员：已是项目成员 → 409", async () => {
    setModel("user", "findUnique", vi.fn().mockResolvedValue({ id: "user-x", email: "x@example.com" }))
    setModel("workspaceMember", "findUnique", vi.fn().mockResolvedValue({ id: "wm-1" }))
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue({ id: "pm-dup" }))
    const attempt = addProjectMember("proj-1", "ws-1", { memberType: "USER", userId: "user-x", role: "MEMBER" }, "owner@example.com")
    await expect(attempt).rejects.toMatchObject({ httpStatus: 409 })
  })

  it("添加 AGENT 成员：智能体不属于本 workspace → 404", async () => {
    setModel("agent", "findFirst", vi.fn().mockResolvedValue(null))
    const attempt = addProjectMember("proj-1", "ws-1", { memberType: "AGENT", agentId: "agent-foreign", role: "MEMBER" }, "owner@example.com")
    await expect(attempt).rejects.toMatchObject({ httpStatus: 404 })
  })

  it("移出成员：唯一群主不可移出 → 409", async () => {
    setModel("projectMember", "findFirst", vi.fn().mockResolvedValue({ id: "pm-owner", role: "OWNER", memberType: "USER", user: { email: "o@example.com" }, agent: null }))
    setModel("projectMember", "count", vi.fn().mockResolvedValue(1))
    const attempt = removeProjectMember("proj-1", "ws-1", "pm-owner", "admin@example.com")
    await expect(attempt).rejects.toMatchObject({ httpStatus: 409 })
  })

  it("移出成员：存在两个群主时可移出其一", async () => {
    setModel("projectMember", "findFirst", vi.fn().mockResolvedValue({ id: "pm-owner", role: "OWNER", memberType: "USER", user: { email: "o@example.com" }, agent: null }))
    setModel("projectMember", "count", vi.fn().mockResolvedValue(2))
    setModel("projectMember", "delete", vi.fn().mockResolvedValue({}))
    const res = await removeProjectMember("proj-1", "ws-1", "pm-owner", "admin@example.com")
    expect(res.removed).toBe(true)
  })

  it("变更角色：唯一群主不可降级 → 409", async () => {
    setModel("projectMember", "findFirst", vi.fn().mockResolvedValue({ id: "pm-owner", role: "OWNER", memberType: "USER" }))
    setModel("projectMember", "count", vi.fn().mockResolvedValue(1))
    const attempt = changeProjectMemberRole("proj-1", "ws-1", "pm-owner", "MEMBER", "admin@example.com")
    await expect(attempt).rejects.toMatchObject({ httpStatus: 409 })
  })

  it("成员不存在 → 404（ProjectMemberServiceError）", async () => {
    setModel("projectMember", "findFirst", vi.fn().mockResolvedValue(null))
    const attempt = removeProjectMember("proj-1", "ws-1", "pm-ghost", "admin@example.com")
    await expect(attempt).rejects.toBeInstanceOf(ProjectMemberServiceError)
  })
})

// ── 5. 邮箱邀请新成员（建号即入项目） ───────────────────────────────────────

describe("inviteProjectMemberByEmail [长期红线]", () => {
  beforeEach(() => vi.clearAllMocks())

  it("邮箱未注册 → 建号（mustChangePassword）+ 入工作空间 + 入项目，返回一次性初始密码", async () => {
    setModel("user", "findUnique", vi.fn()
      .mockResolvedValueOnce(null) // invite: 按邮箱查用户
      .mockResolvedValue({ id: "u-new", name: "张三" })) // addProjectMember 内按 id 查用户
    setModel("user", "create", vi.fn().mockResolvedValue({ id: "u-new" }))
    // 建号分支不回查 workspace 成员；addProjectMember 内查询时新账号已入 workspace
    setModel("workspaceMember", "findUnique", vi.fn().mockResolvedValue({ id: "wm-1" }))
    setModel("workspaceMember", "create", vi.fn().mockResolvedValue({}))
    // addProjectMember 的项目成员去重查询
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue(null))
    setModel("projectMember", "create", vi.fn().mockResolvedValue({ id: "pm-new", memberType: "USER", role: "MEMBER", user: { email: "new@x.com" }, agent: null }))

    const res = await inviteProjectMemberByEmail("proj-1", "ws-1", { email: "New@X.com", name: "张三", role: "MEMBER" }, "owner@example.com")
    expect(res.accountCreated).toBe(true)
    expect(res.initialPassword).toBeTruthy()
    // 建号参数：首登强制改密 + 归一化邮箱
    const createArg = (prisma as unknown as { user: { create: ReturnType<typeof vi.fn> } }).user.create.mock.calls[0][0]
    expect(createArg.data.email).toBe("new@x.com")
    expect(createArg.data.mustChangePassword).toBe(true)
    expect(createArg.data.password).not.toBe(res.initialPassword) // 库中只存哈希
  })

  it("邮箱已注册且属于本 workspace → 直接加入项目，不建号", async () => {
    setModel("user", "findUnique", vi.fn().mockResolvedValue({ id: "u-1" }))
    setModel("workspaceMember", "findUnique", vi.fn().mockResolvedValue({ id: "wm-1" }))
    setModel("projectMember", "findUnique", vi.fn().mockResolvedValue(null))
    setModel("projectMember", "create", vi.fn().mockResolvedValue({ id: "pm-1", memberType: "USER", role: "MEMBER", user: { email: "b@x.com" }, agent: null }))
    const userCreate = vi.fn()
    setModel("user", "create", userCreate)

    const res = await inviteProjectMemberByEmail("proj-1", "ws-1", { email: "b@x.com", role: "VIEWER" }, "owner@example.com")
    expect(res.accountCreated).toBe(false)
    expect(res.initialPassword).toBeUndefined()
    expect(userCreate).not.toHaveBeenCalled()
  })

  it("邮箱已注册但不属于本工作空间 → 409（防账号接管，对齐 H-01）", async () => {
    setModel("user", "findUnique", vi.fn().mockResolvedValue({ id: "u-foreign" }))
    setModel("workspaceMember", "findUnique", vi.fn().mockResolvedValue(null))
    const attempt = inviteProjectMemberByEmail("proj-1", "ws-1", { email: "c@x.com" }, "owner@example.com")
    await expect(attempt).rejects.toMatchObject({ httpStatus: 409 })
  })
})
