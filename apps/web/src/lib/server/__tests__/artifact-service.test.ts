/**
 * Artifact Service 单元测试（PR-4A-11 完成标准验证）
 *
 * 核心完成标准（用户规范 §I PR-4A）：
 *   没有 artifact.created Event 与完整 ActionReceipt 的文件，不能存在 ready 状态。
 *
 * 测试域：
 *   1. registerArtifactCreated：完整 event+success receipt → ready=true
 *   2. registerArtifactCreated：failure receipt → ready=false（pending，不能 ready）
 *   3. registerArtifactCreated：幂等命中
 *   4. registerArtifactFailed：永远 ready=false
 *   5. isArtifactReady：状态检查
 *   6. evaluateAccessPolicy：pending/failed/quarantined/expired/cross-workspace 全拒绝
 *   7. evaluateAccessPolicy：ready + sensitivity/action 组合
 *   8. AccessGrant：签发 / 验证 / 消费一次性
 *   9. quarantineArtifact / expireArtifact / recordIntegrityCheck
 *  10. 审计日志写入验证
 *
 * 遵守 AGENTS.md §3 / §4.7 与 CLAUDE.md §4.1、§8.1。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ============================================================
// Mock：audit 留痕
// ============================================================
const mockWriteAuditLog = vi.fn(async () => undefined)
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (args: unknown) => mockWriteAuditLog(args),
  actorFromSession: vi.fn(async () => "test-user@example.com"),
}))

// ============================================================
// Mock：logger
// ============================================================
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// ============================================================
// Mock：prisma —— ArtifactRecord / ArtifactAccessGrant / ArtifactIntegrityCheck
// ============================================================
const mockArtifactRecordFindUnique = vi.fn()
const mockArtifactRecordCreate = vi.fn()
const mockArtifactRecordFindFirst = vi.fn()
const mockArtifactRecordUpdateMany = vi.fn()

const mockGrantCreate = vi.fn()
const mockGrantFindUnique = vi.fn()
const mockGrantUpdate = vi.fn()

const mockIntegrityCheckCreate = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    artifactRecord: {
      findUnique: (args: unknown) => mockArtifactRecordFindUnique(args),
      create: (args: unknown) => mockArtifactRecordCreate(args),
      findFirst: (args: unknown) => mockArtifactRecordFindFirst(args),
      updateMany: (args: unknown) => mockArtifactRecordUpdateMany(args),
    },
    artifactAccessGrant: {
      create: (args: unknown) => mockGrantCreate(args),
      findUnique: (args: unknown) => mockGrantFindUnique(args),
      update: (args: unknown) => mockGrantUpdate(args),
    },
    artifactIntegrityCheck: {
      create: (args: unknown) => mockIntegrityCheckCreate(args),
    },
  },
}))

// ============================================================
// 导入被测函数（在所有 vi.mock 之后）
// ============================================================
import {
  registerArtifactCreated,
  registerArtifactFailed,
  isArtifactReady,
  evaluateAccessPolicy,
  issueAccessGrant,
  validateAccessGrant,
  consumeAccessGrant,
  requestPreview,
  requestDownload,
  quarantineArtifact,
  expireArtifact,
  recordIntegrityCheck,
} from "@/lib/server/artifact-service"
import {
  AuditAction,
  type ArtifactCreatedEvent,
  type ArtifactFailedEvent,
  type ActionReceipt,
} from "@orrix/agent-os/event-contracts"

// ============================================================
// 辅助：构造合法的 ArtifactCreatedEvent
// ============================================================
function makeCreatedEvent(overrides?: Partial<ArtifactCreatedEvent>): ArtifactCreatedEvent {
  return {
    eventType: "artifact.created",
    eventId: "evt-001",
    artifactId: "art-001",
    taskId: "task-001",
    workflowRunId: "run-001",
    runtimeId: "runtime-001",
    connectorId: "conn-001",
    receiptId: "rcpt-001",
    receiptHash: "hash-001",
    createdAt: "2026-07-16T00:00:00Z",
    idempotencyKey: "idem-001",
    artifact: {
      displayName: "report.pdf",
      mediaType: "application/pdf",
      byteSize: 1024,
      sha256: "a".repeat(64),
      storageRef: "local:fs:opaque-001",
      previewKind: "pdf",
      sensitivity: "internal",
    },
    version: "1.0",
    ...overrides,
  }
}

/** 构造合法的 ArtifactFailedEvent */
function makeFailedEvent(overrides?: Partial<ArtifactFailedEvent>): ArtifactFailedEvent {
  return {
    eventType: "artifact.failed",
    eventId: "evt-fail-001",
    artifactId: "art-fail-001",
    taskId: "task-001",
    workflowRunId: "run-001",
    runtimeId: "runtime-001",
    connectorId: "conn-001",
    receiptId: "rcpt-fail-001",
    createdAt: "2026-07-16T00:00:00Z",
    idempotencyKey: "idem-fail-001",
    failureReasonCode: "GENERATION_FAILED",
    failureMessage: "生成失败：连接器超时",
    version: "1.0",
    ...overrides,
  }
}

/** 构造合法的 ActionReceipt（默认 success） */
function makeReceipt(overrides?: Partial<ActionReceipt>): ActionReceipt {
  return {
    receiptId: "rcpt-001",
    receiptHash: "hash-001",
    taskId: "task-001",
    workflowRunId: "run-001",
    connectorId: "conn-001",
    idempotencyKey: "idem-001",
    outcome: "success",
    executedAt: "2026-07-16T00:00:00Z",
    response: { artifactId: "art-001", sha256Prefix: "aaaaaaaaaaaa" },
    version: "1.0.0",
    ...overrides,
  }
}

// ============================================================
// beforeEach：重置所有 mock
// ============================================================
beforeEach(() => {
  vi.clearAllMocks()
})

// ============================================================
// 1. registerArtifactCreated —— 完成标准核心验证
// ============================================================
describe("registerArtifactCreated —— 完成标准：无 event+receipt 不能 ready", () => {
  it("1.1 完整 event + success receipt → ready=true", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null) // 无幂等命中
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-001" })

    const result = await registerArtifactCreated(
      makeCreatedEvent(),
      makeReceipt({ outcome: "success" }),
      "ws-test",
    )

    expect(result.ok).toBe(true)
    expect(result.ready).toBe(true)
    expect(result.artifactId).toBe("art-001")
    expect(result.recordId).toBe("record-001")

    // 验证持久化时 status=ready
    const createCall = mockArtifactRecordCreate.mock.calls[0][0]
    expect(createCall.data.status).toBe("ready")
  })

  it("1.2 failure receipt → ready=false（pending，不能 ready）", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null)
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-002" })

    const result = await registerArtifactCreated(
      makeCreatedEvent(),
      makeReceipt({ outcome: "failure", errorCode: "GEN_FAILED" }),
      "ws-test",
    )

    expect(result.ok).toBe(true)
    // 关键断言：receipt 为 failure 时，不能 ready
    expect(result.ready).toBe(false)

    // 验证持久化时 status=pending（不是 ready）
    const createCall = mockArtifactRecordCreate.mock.calls[0][0]
    expect(createCall.data.status).toBe("pending")
  })

  it("1.3 审计日志被写入（ARTIFACT_CREATE_REQUESTED）", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null)
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-001" })

    await registerArtifactCreated(
      makeCreatedEvent(),
      makeReceipt({ outcome: "success" }),
      "ws-test",
    )

    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1)
    const auditCall = mockWriteAuditLog.mock.calls[0][0]
    expect(auditCall.action).toBe(AuditAction.ARTIFACT_CREATE_REQUESTED)
    expect(auditCall.targetId).toBe("art-001")
    expect(auditCall.workspaceId).toBe("ws-test")
    // 上下文快照只含 sha256Prefix，不含完整 hash
    expect(auditCall.contextSnapshot.sha256Prefix).toBe("aaaaaaaaaaaa")
    expect(auditCall.contextSnapshot.sha256).toBeUndefined()
  })

  it("1.4 审计写入失败不阻断注册", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null)
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-001" })
    mockWriteAuditLog.mockRejectedValueOnce(new Error("DB down"))

    const result = await registerArtifactCreated(
      makeCreatedEvent(),
      makeReceipt({ outcome: "success" }),
      "ws-test",
    )

    // 审计失败不阻断主流程
    expect(result.ok).toBe(true)
    expect(result.ready).toBe(true)
  })
})

// ============================================================
// 2. registerArtifactCreated —— 幂等性
// ============================================================
describe("registerArtifactCreated —— 幂等性", () => {
  it("2.1 相同 taskId+workflowRunId+idempotencyKey 返回已存在记录", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue({
      id: "record-existing",
      artifactId: "art-existing",
      status: "ready",
    })

    const result = await registerArtifactCreated(
      makeCreatedEvent(),
      makeReceipt({ outcome: "success" }),
      "ws-test",
    )

    expect(result.ok).toBe(true)
    expect(result.idempotentHit).toBe(true)
    expect(result.ready).toBe(true)
    expect(result.recordId).toBe("record-existing")
    // 不应再创建新记录
    expect(mockArtifactRecordCreate).not.toHaveBeenCalled()
  })

  it("2.2 幂等命中 status=pending 的记录返回 ready=false", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue({
      id: "record-existing",
      artifactId: "art-existing",
      status: "pending",
    })

    const result = await registerArtifactCreated(
      makeCreatedEvent(),
      makeReceipt({ outcome: "success" }),
      "ws-test",
    )

    expect(result.idempotentHit).toBe(true)
    expect(result.ready).toBe(false)
  })
})

// ============================================================
// 3. registerArtifactFailed —— 永远不能 ready
// ============================================================
describe("registerArtifactFailed —— 失败 artifact 永远不能 ready", () => {
  it("3.1 failed event → ready=false, status=failed", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null)
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-fail-001" })

    const result = await registerArtifactFailed(
      makeFailedEvent(),
      makeReceipt({ outcome: "failure", errorCode: "GEN_FAILED" }),
      "ws-test",
    )

    expect(result.ok).toBe(true)
    // 关键断言：失败 artifact 永远不能 ready
    expect(result.ready).toBe(false)

    const createCall = mockArtifactRecordCreate.mock.calls[0][0]
    expect(createCall.data.status).toBe("failed")
    expect(createCall.data.failureReasonCode).toBe("GENERATION_FAILED")
  })

  it("3.2 即使传入 success receipt，failed event 仍然 ready=false", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null)
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-fail-002" })

    // 异常场景：failed event 却搭配 success receipt —— registerArtifactFailed 不依赖 receipt outcome
    const result = await registerArtifactFailed(
      makeFailedEvent(),
      makeReceipt({ outcome: "success" }),
      "ws-test",
    )

    // registerArtifactFailed 始终 status=failed
    expect(result.ready).toBe(false)
    const createCall = mockArtifactRecordCreate.mock.calls[0][0]
    expect(createCall.data.status).toBe("failed")
  })
})

// ============================================================
// 4. isArtifactReady —— 状态检查
// ============================================================
describe("isArtifactReady —— 状态检查", () => {
  it("4.1 status=ready → true", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({ status: "ready" })
    const ready = await isArtifactReady("art-001", "ws-test")
    expect(ready).toBe(true)
  })

  it("4.2 status=pending → false", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({ status: "pending" })
    const ready = await isArtifactReady("art-001", "ws-test")
    expect(ready).toBe(false)
  })

  it("4.3 status=failed → false", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({ status: "failed" })
    const ready = await isArtifactReady("art-001", "ws-test")
    expect(ready).toBe(false)
  })

  it("4.4 status=quarantined → false", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({ status: "quarantined" })
    const ready = await isArtifactReady("art-001", "ws-test")
    expect(ready).toBe(false)
  })

  it("4.5 status=expired → false", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({ status: "expired" })
    const ready = await isArtifactReady("art-001", "ws-test")
    expect(ready).toBe(false)
  })

  it("4.6 跨 workspace 查询返回 false（workspace 隔离）", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue(null)
    const ready = await isArtifactReady("art-001", "ws-other")
    expect(ready).toBe(false)
  })
})

// ============================================================
// 5. evaluateAccessPolicy —— 非.ready 状态全拒绝
// ============================================================
describe("evaluateAccessPolicy —— 非 ready 状态禁止所有访问", () => {
  it("5.1 pending 状态 → 拒绝（ARTIFACT_PENDING，禁止虚假 ready）", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "pending",
      sensitivity: "internal",
      action: "preview",
      mediaType: "image/png",
      previewKind: "image",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.denyReasonCode).toBe("ARTIFACT_PENDING")
    expect(decision.requiresApproval).toBe(false)
  })

  it("5.2 failed 状态 → 拒绝（ARTIFACT_FAILED）", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "failed",
      sensitivity: "internal",
      action: "download",
      mediaType: "image/png",
      previewKind: "image",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.denyReasonCode).toBe("ARTIFACT_FAILED")
  })

  it("5.3 quarantined 状态 → 拒绝（ARTIFACT_QUARANTINED）", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "quarantined",
      sensitivity: "internal",
      action: "preview",
      mediaType: "image/png",
      previewKind: "image",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.denyReasonCode).toBe("ARTIFACT_QUARANTINED")
    expect(decision.riskLevel).toBe("critical")
  })

  it("5.4 expired 状态 → 拒绝（ARTIFACT_EXPIRED）", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "expired",
      sensitivity: "internal",
      action: "download",
      mediaType: "image/png",
      previewKind: "image",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.denyReasonCode).toBe("ARTIFACT_EXPIRED")
  })

  it("5.5 跨 workspace → 非枚举性拒绝（WORKSPACE_SCOPE_MISMATCH，不泄露存在性）", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "internal",
      action: "preview",
      mediaType: "image/png",
      previewKind: "image",
      workspaceMatch: false,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.denyReasonCode).toBe("WORKSPACE_SCOPE_MISMATCH")
    // 关键：不泄露存在性，返回通用 "Artifact not found"
    expect(decision.denyMessage).toBe("Artifact not found")
  })
})

// ============================================================
// 6. evaluateAccessPolicy —— ready 状态组合决策
// ============================================================
describe("evaluateAccessPolicy —— ready 状态组合", () => {
  it("6.1 ready + internal + preview → 允许", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "internal",
      action: "preview",
      mediaType: "image/png",
      previewKind: "image",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(true)
    expect(decision.requiresApproval).toBe(false)
    expect(decision.riskLevel).toBe("low")
  })

  it("6.2 ready + internal + download → 允许（写审计）", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "internal",
      action: "download",
      mediaType: "application/pdf",
      previewKind: "pdf",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(true)
    expect(decision.requiresApproval).toBe(false)
  })

  it("6.3 ready + confidential + download → 要求审批", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "confidential",
      action: "download",
      mediaType: "application/pdf",
      previewKind: "pdf",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.requiresApproval).toBe(true)
    expect(decision.denyReasonCode).toBe("APPROVAL_REQUIRED")
    expect(decision.riskLevel).toBe("high")
  })

  it("6.4 ready + restricted + download → 要求审批（critical）", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "restricted",
      action: "download",
      mediaType: "application/pdf",
      previewKind: "pdf",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.requiresApproval).toBe(true)
    expect(decision.riskLevel).toBe("critical")
  })

  it("6.5 ready + restricted + preview → 要求审批", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "restricted",
      action: "preview",
      mediaType: "image/png",
      previewKind: "image",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.requiresApproval).toBe(true)
  })

  it("6.6 ready + html_sandbox + restricted + preview → 要求审批", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "restricted",
      action: "preview",
      mediaType: "text/html",
      previewKind: "html_sandbox",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(false)
    expect(decision.requiresApproval).toBe(true)
    expect(decision.denyReasonCode).toBe("APPROVAL_REQUIRED")
  })

  it("6.7 ready + html_sandbox + internal + preview → 允许（medium risk）", () => {
    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "internal",
      action: "preview",
      mediaType: "text/html",
      previewKind: "html_sandbox",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(true)
    expect(decision.riskLevel).toBe("medium")
  })
})

// ============================================================
// 7. AccessGrant —— 一次性授权
// ============================================================
describe("ArtifactAccessGrant —— 一次性短期授权", () => {
  it("7.1 签发 grant", async () => {
    mockGrantCreate.mockResolvedValue({})

    const grant = await issueAccessGrant({
      artifactId: "art-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
      traceId: "trace-001",
    })

    expect(grant.grantId).toMatch(/^grant-/)
    expect(grant.artifactId).toBe("art-001")
    expect(grant.action).toBe("preview")
    expect(grant.expiresAt.getTime()).toBeGreaterThan(grant.issuedAt.getTime())
    // 默认 TTL 5 分钟
    expect(grant.expiresAt.getTime() - grant.issuedAt.getTime()).toBe(300000)
  })

  it("7.2 验证有效 grant", async () => {
    mockGrantFindUnique.mockResolvedValue({
      grantId: "grant-001",
      artifactId: "art-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
      status: "active",
      expiresAt: new Date(Date.now() + 60000),
    })

    const result = await validateAccessGrant({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
    })

    expect(result.valid).toBe(true)
    expect(result.artifactId).toBe("art-001")
  })

  it("7.3 grant 不存在 → 拒绝", async () => {
    mockGrantFindUnique.mockResolvedValue(null)

    const result = await validateAccessGrant({
      grantId: "grant-missing",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
    })

    expect(result.valid).toBe(false)
    expect(result.denyReason).toBe("GRANT_NOT_FOUND")
  })

  it("7.4 workspace 不匹配 → 拒绝", async () => {
    mockGrantFindUnique.mockResolvedValue({
      grantId: "grant-001",
      artifactId: "art-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
      status: "active",
      expiresAt: new Date(Date.now() + 60000),
    })

    const result = await validateAccessGrant({
      grantId: "grant-001",
      workspaceId: "ws-other",
      actor: "user@example.com",
      action: "preview",
    })

    expect(result.valid).toBe(false)
    expect(result.denyReason).toBe("GRANT_WORKSPACE_MISMATCH")
  })

  it("7.5 actor 不匹配 → 拒绝", async () => {
    mockGrantFindUnique.mockResolvedValue({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
      status: "active",
      expiresAt: new Date(Date.now() + 60000),
    })

    const result = await validateAccessGrant({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "attacker@example.com",
      action: "preview",
    })

    expect(result.valid).toBe(false)
    expect(result.denyReason).toBe("GRANT_ACTOR_MISMATCH")
  })

  it("7.6 grant 已过期 → 拒绝", async () => {
    mockGrantFindUnique.mockResolvedValue({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
      status: "active",
      expiresAt: new Date(Date.now() - 60000), // 已过期
    })

    const result = await validateAccessGrant({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
    })

    expect(result.valid).toBe(false)
    expect(result.denyReason).toBe("GRANT_EXPIRED")
  })

  it("7.7 grant 已消费（一次性）→ 拒绝", async () => {
    mockGrantFindUnique.mockResolvedValue({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
      status: "consumed",
      expiresAt: new Date(Date.now() + 60000),
    })

    const result = await validateAccessGrant({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
    })

    expect(result.valid).toBe(false)
    expect(result.denyReason).toBe("GRANT_ALREADY_CONSUMED")
  })

  it("7.8 grant 已撤销 → 拒绝", async () => {
    mockGrantFindUnique.mockResolvedValue({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
      status: "revoked",
      expiresAt: new Date(Date.now() + 60000),
    })

    const result = await validateAccessGrant({
      grantId: "grant-001",
      workspaceId: "ws-test",
      actor: "user@example.com",
      action: "preview",
    })

    expect(result.valid).toBe(false)
    expect(result.denyReason).toBe("GRANT_REVOKED")
  })

  it("7.9 consumeAccessGrant 标记为 consumed", async () => {
    mockGrantUpdate.mockResolvedValue({})

    await consumeAccessGrant("grant-001")

    const updateCall = mockGrantUpdate.mock.calls[0][0]
    expect(updateCall.where.grantId).toBe("grant-001")
    expect(updateCall.data.status).toBe("consumed")
    expect(updateCall.data.consumedAt).toBeInstanceOf(Date)
  })
})

// ============================================================
// 8. requestPreview / requestDownload —— 策略 + 审计 + grant
// ============================================================
describe("requestPreview —— 策略决策 + 审计 + 签发 grant", () => {
  it("8.1 ready + internal + preview → 允许并签发 grant", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({
      artifactId: "art-001",
      workspaceId: "ws-test",
      sensitivity: "internal",
      status: "ready",
      mediaType: "image/png",
      previewKind: "image",
    })
    mockGrantCreate.mockResolvedValue({})

    const result = await requestPreview({
      artifactId: "art-001",
      workspaceId: "ws-test",
    })

    expect(result.allowed).toBe(true)
    expect(result.grant).toBeDefined()
    expect(result.grant?.grantId).toMatch(/^grant-/)

    // 审计：granted
    expect(mockWriteAuditLog).toHaveBeenCalledTimes(1)
    const auditCall = mockWriteAuditLog.mock.calls[0][0]
    expect(auditCall.action).toBe(AuditAction.ARTIFACT_PREVIEW_GRANTED)
  })

  it("8.2 pending + preview → 拒绝并写 denied 审计", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({
      artifactId: "art-001",
      workspaceId: "ws-test",
      sensitivity: "internal",
      status: "pending",
      mediaType: "image/png",
      previewKind: "image",
    })

    const result = await requestPreview({
      artifactId: "art-001",
      workspaceId: "ws-test",
    })

    expect(result.allowed).toBe(false)
    expect(result.denyReasonCode).toBe("ARTIFACT_PENDING")
    expect(result.grant).toBeUndefined()

    // 审计：denied
    const auditCall = mockWriteAuditLog.mock.calls[0][0]
    expect(auditCall.action).toBe(AuditAction.ARTIFACT_PREVIEW_DENIED)
  })

  it("8.3 跨 workspace → 拒绝且不泄露存在性", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue(null) // 跨 workspace 查不到

    const result = await requestPreview({
      artifactId: "art-001",
      workspaceId: "ws-other",
    })

    expect(result.allowed).toBe(false)
    expect(result.denyReasonCode).toBe("WORKSPACE_SCOPE_MISMATCH")
    // 关键：返回通用消息，不泄露 artifact 是否存在
    expect(result.denyMessage).toBe("Artifact not found")
  })
})

describe("requestDownload —— 策略决策 + 审计 + 签发 grant", () => {
  it("8.4 ready + internal + download → 允许并签发 grant", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({
      artifactId: "art-001",
      workspaceId: "ws-test",
      sensitivity: "internal",
      status: "ready",
      mediaType: "application/pdf",
      previewKind: "pdf",
    })
    mockGrantCreate.mockResolvedValue({})

    const result = await requestDownload({
      artifactId: "art-001",
      workspaceId: "ws-test",
      purpose: "report-archive",
    })

    expect(result.allowed).toBe(true)
    expect(result.grant).toBeDefined()

    const auditCall = mockWriteAuditLog.mock.calls[0][0]
    expect(auditCall.action).toBe(AuditAction.ARTIFACT_DOWNLOAD_GRANTED)
    expect(auditCall.contextSnapshot.purpose).toBe("report-archive")
  })

  it("8.5 ready + restricted + download → 要求审批（不签发 grant）", async () => {
    mockArtifactRecordFindFirst.mockResolvedValue({
      artifactId: "art-001",
      workspaceId: "ws-test",
      sensitivity: "restricted",
      status: "ready",
      mediaType: "application/pdf",
      previewKind: "pdf",
    })

    const result = await requestDownload({
      artifactId: "art-001",
      workspaceId: "ws-test",
    })

    expect(result.allowed).toBe(false)
    expect(result.requiresApproval).toBe(true) // 由调用方触发 ApprovalCheckpoint
    expect(result.denyReasonCode).toBe("APPROVAL_REQUIRED")
    expect(result.grant).toBeUndefined()

    const auditCall = mockWriteAuditLog.mock.calls[0][0]
    expect(auditCall.action).toBe(AuditAction.ARTIFACT_DOWNLOAD_DENIED)
  })
})

// ============================================================
// 9. quarantineArtifact / expireArtifact / recordIntegrityCheck
// ============================================================
describe("quarantineArtifact —— 隔离后禁止所有访问", () => {
  it("9.1 隔离 artifact 并写高风险审计", async () => {
    mockArtifactRecordUpdateMany.mockResolvedValue({ count: 1 })

    await quarantineArtifact({
      artifactId: "art-001",
      workspaceId: "ws-test",
      reason: "hash mismatch detected",
    })

    const updateCall = mockArtifactRecordUpdateMany.mock.calls[0][0]
    expect(updateCall.data.status).toBe("quarantined")

    const auditCall = mockWriteAuditLog.mock.calls[0][0]
    expect(auditCall.action).toBe(AuditAction.ARTIFACT_QUARANTINED)
    expect(auditCall.riskLevel).toBe("high") // AuditRiskLevel 不含 critical，映射为 high
    expect(auditCall.contextSnapshot.reason).toContain("hash mismatch")
  })
})

describe("expireArtifact —— 过期处理", () => {
  it("9.2 过期 artifact 并写审计", async () => {
    mockArtifactRecordUpdateMany.mockResolvedValue({ count: 1 })

    await expireArtifact({
      artifactId: "art-001",
      workspaceId: "ws-test",
    })

    const updateCall = mockArtifactRecordUpdateMany.mock.calls[0][0]
    expect(updateCall.data.status).toBe("expired")

    const auditCall = mockWriteAuditLog.mock.calls[0][0]
    expect(auditCall.action).toBe(AuditAction.ARTIFACT_EXPIRED)
  })
})

describe("recordIntegrityCheck —— 完整性校验", () => {
  it("9.3 校验通过 → 记录但不隔离", async () => {
    mockIntegrityCheckCreate.mockResolvedValue({})

    await recordIntegrityCheck({
      artifactId: "art-001",
      workspaceId: "ws-test",
      expectedSha256: "a".repeat(64),
      actualSha256: "a".repeat(64),
      verified: true,
      checkReason: "periodic-verify",
    })

    expect(mockIntegrityCheckCreate).toHaveBeenCalledTimes(1)
    // 校验通过不隔离
    expect(mockArtifactRecordUpdateMany).not.toHaveBeenCalled()
  })

  it("9.4 校验失败 → 自动隔离 + 写 integrity failed 审计", async () => {
    mockIntegrityCheckCreate.mockResolvedValue({})
    mockArtifactRecordUpdateMany.mockResolvedValue({ count: 1 })

    await recordIntegrityCheck({
      artifactId: "art-001",
      workspaceId: "ws-test",
      expectedSha256: "a".repeat(64),
      actualSha256: "b".repeat(64),
      verified: false,
      checkReason: "download-verify",
    })

    // 记录完整性检查
    expect(mockIntegrityCheckCreate).toHaveBeenCalledTimes(1)

    // 自动隔离
    const updateCall = mockArtifactRecordUpdateMany.mock.calls[0][0]
    expect(updateCall.data.status).toBe("quarantined")

    // 写两条审计：ARTIFACT_QUARANTINED + ARTIFACT_INTEGRITY_FAILED
    const auditActions = mockWriteAuditLog.mock.calls.map((c) => c[0].action)
    expect(auditActions).toContain(AuditAction.ARTIFACT_QUARANTINED)
    expect(auditActions).toContain(AuditAction.ARTIFACT_INTEGRITY_FAILED)

    // integrity failed 审计只含 sha256Prefix，不含完整 hash
    const integrityAudit = mockWriteAuditLog.mock.calls.find(
      (c) => c[0].action === AuditAction.ARTIFACT_INTEGRITY_FAILED,
    )?.[0]
    expect(integrityAudit.contextSnapshot.expectedSha256Prefix).toBe("aaaaaaaaaaaa")
    expect(integrityAudit.contextSnapshot.actualSha256Prefix).toBe("bbbbbbbbbbbb")
    expect(integrityAudit.contextSnapshot.expectedSha256).toBeUndefined()
    expect(integrityAudit.contextSnapshot.actualSha256).toBeUndefined()
  })
})

// ============================================================
// 10. 完成标准总结验证 —— 核心红线
// ============================================================
describe("PR-4A 完成标准总结：无 event+receipt 的文件不能 ready", () => {
  it("10.1 [红线] 只有 event 没有 receipt（receipt outcome=failure）→ 不能 ready", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null)
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-red-1" })

    const result = await registerArtifactCreated(
      makeCreatedEvent(),
      makeReceipt({ outcome: "failure" }),
      "ws-test",
    )

    expect(result.ready).toBe(false)
  })

  it("10.2 [红线] failed event → 永远不能 ready", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null)
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-red-2" })

    const result = await registerArtifactFailed(
      makeFailedEvent(),
      makeReceipt({ outcome: "failure" }),
      "ws-test",
    )

    expect(result.ready).toBe(false)
  })

  it("10.3 [红线] pending 状态禁止 preview 和 download", () => {
    for (const action of ["preview", "download"] as const) {
      const decision = evaluateAccessPolicy({
        artifactStatus: "pending",
        sensitivity: "internal",
        action,
        mediaType: "image/png",
        previewKind: "image",
        workspaceMatch: true,
      })
      expect(decision.allowed).toBe(false)
    }
  })

  it("10.4 [红线] failed 状态禁止 preview 和 download", () => {
    for (const action of ["preview", "download"] as const) {
      const decision = evaluateAccessPolicy({
        artifactStatus: "failed",
        sensitivity: "internal",
        action,
        mediaType: "image/png",
        previewKind: "image",
        workspaceMatch: true,
      })
      expect(decision.allowed).toBe(false)
    }
  })

  it("10.5 [红线] 跨 workspace 禁止所有访问（非枚举性拒绝）", () => {
    for (const action of ["preview", "download"] as const) {
      const decision = evaluateAccessPolicy({
        artifactStatus: "ready",
        sensitivity: "internal",
        action,
        mediaType: "image/png",
        previewKind: "image",
        workspaceMatch: false,
      })
      expect(decision.allowed).toBe(false)
      expect(decision.denyMessage).toBe("Artifact not found")
    }
  })

  it("10.6 [正向] 完整 event + success receipt + ready → 允许低风险 internal preview", async () => {
    mockArtifactRecordFindUnique.mockResolvedValue(null)
    mockArtifactRecordCreate.mockResolvedValue({ id: "record-green" })

    const regResult = await registerArtifactCreated(
      makeCreatedEvent(),
      makeReceipt({ outcome: "success" }),
      "ws-test",
    )
    expect(regResult.ready).toBe(true)

    const decision = evaluateAccessPolicy({
      artifactStatus: "ready",
      sensitivity: "internal",
      action: "preview",
      mediaType: "image/png",
      previewKind: "image",
      workspaceMatch: true,
    })
    expect(decision.allowed).toBe(true)
  })
})
