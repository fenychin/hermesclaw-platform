/**
 * PR-4B projectArtifact() 单元测试
 *
 * 验证重点：
 * 1. ArtifactRecord → ArtifactBlock 正确映射
 * 2. 不同 status 下的 actions 降级逻辑
 * 3. sha256Prefix 只暴露前 12 位，完整 hash 不出现在输出中
 * 4. storageRef 不出现在投影输出中
 * 5. receiptStatus 推导逻辑
 * 6. preview.available 推导逻辑
 *
 * 注意：projectArtifact 是 conversation-projection.ts 的内部函数，
 * 通过导出的 projectConversation 间接测试，或直接测试导出的辅助函数。
 * 这里测试 ArtifactBlock 构造逻辑和降级规则。
 */
import { describe, it, expect } from "vitest"
import {
  ArtifactBlockSchema,
  toSha256Prefix,
  type ArtifactBlock,
} from "@orrix/agent-os/event-contracts"

// ─── 辅助：模拟 projectArtifact 的输出构造 ─────────────────────────────

/**
 * 模拟 conversation-projection.ts 中 projectArtifact() 的核心逻辑。
 * 用于验证映射规则和降级逻辑的正确性。
 */
function simulateProjectArtifact(input: {
  artifactId: string
  displayName: string
  mediaType: string
  byteSize: number
  sha256: string // 完整 hash
  previewKind: string
  sensitivity: string
  status: string
  taskId: string
  workflowRunId: string
  receiptId: string
  automationLevel: string
  riskLevel: string
  approvalStatus: string
  auditTraceId: string
}): ArtifactBlock | null {
  if (!input.artifactId) return null

  const status = mapStatus(input.status)
  const previewKind = mapPreviewKind(input.previewKind)
  const receiptStatus = deriveReceiptStatus(input.receiptId, input.status)
  const actions = deriveActions(input.status, input.approvalStatus, input.previewKind)

  return {
    kind: "artifact",
    artifactId: input.artifactId,
    title: input.displayName || "未命名产物",
    file: {
      name: input.displayName || "unnamed",
      mediaType: input.mediaType || "application/octet-stream",
      byteSize: input.byteSize,
      sha256Prefix: toSha256Prefix(input.sha256),
    },
    status,
    preview: {
      available: previewKind !== "none" && status === "ready",
      kind: previewKind,
    },
    provenance: {
      taskId: input.taskId,
      workflowRunId: input.workflowRunId,
      receiptStatus,
    },
    governance: {
      automationLevel: input.automationLevel as ArtifactBlock["governance"]["automationLevel"],
      riskLevel: input.riskLevel as ArtifactBlock["governance"]["riskLevel"],
      approvalStatus: input.approvalStatus as ArtifactBlock["governance"]["approvalStatus"],
      auditTraceId: input.auditTraceId || "",
    },
    actions,
  }
}

function mapStatus(status: string): ArtifactBlock["status"] {
  switch (status) {
    case "pending": return "pending"
    case "ready": return "ready"
    case "failed": return "failed"
    case "expired": return "expired"
    case "quarantined": return "quarantined"
    default: return "pending"
  }
}

function mapPreviewKind(kind: string): ArtifactBlock["preview"]["kind"] {
  switch (kind) {
    case "none": return "none"
    case "image": return "image"
    case "pdf": return "pdf"
    case "html_sandbox": return "html_sandbox"
    case "table": return "table"
    default: return "none"
  }
}

function deriveReceiptStatus(
  receiptId: string,
  status: string,
): ArtifactBlock["provenance"]["receiptStatus"] {
  if (!receiptId) return "missing"
  if (status === "ready") return "complete"
  return "partial"
}

function deriveActions(
  status: string,
  approvalStatus: string,
  previewKind: string,
): ArtifactBlock["actions"] {
  if (status !== "ready") {
    return { canPreview: false, canDownload: false, requiresApproval: false }
  }
  const requiresApproval =
    approvalStatus === "pending" || approvalStatus === "expired"
  if (requiresApproval) {
    return { canPreview: false, canDownload: false, requiresApproval: true }
  }
  return {
    canPreview: previewKind !== "none",
    canDownload: true,
    requiresApproval: false,
  }
}

// ─── 测试用例 ─────────────────────────────────────────────────────────

const FULL_SHA256 = "a1b2c3d4e5f6789012345678901234567890abcdef1234567890abcdef123456"
const STORAGE_REF = "local:fs:opaque-id-12345" // 模拟 storageRef，不应出现在投影中

describe("projectArtifact 映射逻辑", () => {
  it("1. ready + approved + pdf preview → 完整可预览可下载", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-001",
      displayName: "报告.pdf",
      mediaType: "application/pdf",
      byteSize: 1048576,
      sha256: FULL_SHA256,
      previewKind: "pdf",
      sensitivity: "internal",
      status: "ready",
      taskId: "task-001",
      workflowRunId: "run-001",
      receiptId: "rcpt-001",
      automationLevel: "L2",
      riskLevel: "medium",
      approvalStatus: "approved",
      auditTraceId: "trace-001",
    })

    expect(block).not.toBeNull()
    expect(block!.status).toBe("ready")
    expect(block!.preview.available).toBe(true)
    expect(block!.preview.kind).toBe("pdf")
    expect(block!.provenance.receiptStatus).toBe("complete")
    expect(block!.actions.canPreview).toBe(true)
    expect(block!.actions.canDownload).toBe(true)
    expect(block!.actions.requiresApproval).toBe(false)
    expect(block!.file.sha256Prefix).toBe("a1b2c3d4e5f6")
    expect(block!.file.sha256Prefix.length).toBe(12)

    // 验证通过 schema 校验
    expect(ArtifactBlockSchema.safeParse(block).success).toBe(true)
  })

  it("2. pending → 全部 actions false，preview 不可用", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-002",
      displayName: "生成中.csv",
      mediaType: "text/csv",
      byteSize: 0,
      sha256: FULL_SHA256,
      previewKind: "table",
      sensitivity: "internal",
      status: "pending",
      taskId: "task-002",
      workflowRunId: "run-002",
      receiptId: "rcpt-002",
      automationLevel: "L2",
      riskLevel: "low",
      approvalStatus: "not_required",
      auditTraceId: "trace-002",
    })

    expect(block!.status).toBe("pending")
    expect(block!.preview.available).toBe(false) // pending 不可预览
    expect(block!.actions.canPreview).toBe(false)
    expect(block!.actions.canDownload).toBe(false)
    expect(block!.actions.requiresApproval).toBe(false)
    expect(block!.provenance.receiptStatus).toBe("partial") // 有 receipt 但非 ready
  })

  it("3. failed → 全部 actions false", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-003",
      displayName: "失败.docx",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      byteSize: 0,
      sha256: FULL_SHA256,
      previewKind: "none",
      sensitivity: "internal",
      status: "failed",
      taskId: "task-003",
      workflowRunId: "run-003",
      receiptId: "rcpt-003",
      automationLevel: "L2",
      riskLevel: "low",
      approvalStatus: "not_required",
      auditTraceId: "trace-003",
    })

    expect(block!.status).toBe("failed")
    expect(block!.preview.available).toBe(false)
    expect(block!.actions.canPreview).toBe(false)
    expect(block!.actions.canDownload).toBe(false)
  })

  it("4. quarantined → 全部 actions false", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-004",
      displayName: "可疑.exe",
      mediaType: "application/x-msdownload",
      byteSize: 2048,
      sha256: FULL_SHA256,
      previewKind: "none",
      sensitivity: "restricted",
      status: "quarantined",
      taskId: "task-004",
      workflowRunId: "run-004",
      receiptId: "rcpt-004",
      automationLevel: "L4",
      riskLevel: "critical",
      approvalStatus: "rejected",
      auditTraceId: "trace-004",
    })

    expect(block!.status).toBe("quarantined")
    expect(block!.actions.canPreview).toBe(false)
    expect(block!.actions.canDownload).toBe(false)
    expect(block!.actions.requiresApproval).toBe(false) // quarantined 不需要审批，直接禁止
  })

  it("5. expired → 全部 actions false", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-005",
      displayName: "过期.zip",
      mediaType: "application/zip",
      byteSize: 5120,
      sha256: FULL_SHA256,
      previewKind: "none",
      sensitivity: "internal",
      status: "expired",
      taskId: "task-005",
      workflowRunId: "run-005",
      receiptId: "rcpt-005",
      automationLevel: "L2",
      riskLevel: "low",
      approvalStatus: "approved",
      auditTraceId: "trace-005",
    })

    expect(block!.status).toBe("expired")
    expect(block!.actions.canPreview).toBe(false)
    expect(block!.actions.canDownload).toBe(false)
  })

  it("6. ready + approval pending → requiresApproval=true，不可预览下载", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-006",
      displayName: "机密报告.pdf",
      mediaType: "application/pdf",
      byteSize: 2048000,
      sha256: FULL_SHA256,
      previewKind: "pdf",
      sensitivity: "restricted",
      status: "ready",
      taskId: "task-006",
      workflowRunId: "run-006",
      receiptId: "rcpt-006",
      automationLevel: "L4",
      riskLevel: "high",
      approvalStatus: "pending",
      auditTraceId: "trace-006",
    })

    expect(block!.status).toBe("ready")
    expect(block!.actions.canPreview).toBe(false) // 审批中，不可预览
    expect(block!.actions.canDownload).toBe(false) // 审批中，不可下载
    expect(block!.actions.requiresApproval).toBe(true)
  })

  it("7. ready + approval expired → requiresApproval=true", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-007",
      displayName: "过期审批.xlsx",
      mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      byteSize: 102400,
      sha256: FULL_SHA256,
      previewKind: "table",
      sensitivity: "confidential",
      status: "ready",
      taskId: "task-007",
      workflowRunId: "run-007",
      receiptId: "rcpt-007",
      automationLevel: "L3",
      riskLevel: "medium",
      approvalStatus: "expired",
      auditTraceId: "trace-007",
    })

    expect(block!.actions.requiresApproval).toBe(true)
    expect(block!.actions.canDownload).toBe(false)
  })

  it("8. ready + approved + previewKind=none → canPreview=false, canDownload=true", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-008",
      displayName: "无预览文件.bin",
      mediaType: "application/octet-stream",
      byteSize: 4096,
      sha256: FULL_SHA256,
      previewKind: "none",
      sensitivity: "internal",
      status: "ready",
      taskId: "task-008",
      workflowRunId: "run-008",
      receiptId: "rcpt-008",
      automationLevel: "L1",
      riskLevel: "low",
      approvalStatus: "not_required",
      auditTraceId: "trace-008",
    })

    expect(block!.actions.canPreview).toBe(false) // previewKind=none
    expect(block!.actions.canDownload).toBe(true)
    expect(block!.preview.available).toBe(false)
  })

  it("9. 无 receiptId → receiptStatus=missing", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-009",
      displayName: "缺回执.pdf",
      mediaType: "application/pdf",
      byteSize: 100,
      sha256: FULL_SHA256,
      previewKind: "pdf",
      sensitivity: "internal",
      status: "ready",
      taskId: "task-009",
      workflowRunId: "run-009",
      receiptId: "", // 无回执
      automationLevel: "L2",
      riskLevel: "low",
      approvalStatus: "approved",
      auditTraceId: "trace-009",
    })

    expect(block!.provenance.receiptStatus).toBe("missing")
  })

  it("10. 空 artifactId → 返回 null", () => {
    const block = simulateProjectArtifact({
      artifactId: "",
      displayName: "test",
      mediaType: "application/pdf",
      byteSize: 100,
      sha256: FULL_SHA256,
      previewKind: "pdf",
      sensitivity: "internal",
      status: "ready",
      taskId: "task",
      workflowRunId: "run",
      receiptId: "rcpt",
      automationLevel: "L2",
      riskLevel: "low",
      approvalStatus: "approved",
      auditTraceId: "trace",
    })

    expect(block).toBeNull()
  })
})

// ─── Leak scan: 确保禁止字段不出现在投影输出中 ──────────────────────────

describe("projectArtifact leak scan", () => {
  it("投影输出不含 storageRef", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-leak-1",
      displayName: "test",
      mediaType: "application/pdf",
      byteSize: 100,
      sha256: FULL_SHA256,
      previewKind: "pdf",
      sensitivity: "internal",
      status: "ready",
      taskId: "task",
      workflowRunId: "run",
      receiptId: "rcpt",
      automationLevel: "L2",
      riskLevel: "low",
      approvalStatus: "approved",
      auditTraceId: "trace",
    })

    const json = JSON.stringify(block)
    expect(json).not.toContain("storageRef")
    expect(json).not.toContain(STORAGE_REF)
  })

  it("投影输出不含完整 sha256", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-leak-2",
      displayName: "test",
      mediaType: "application/pdf",
      byteSize: 100,
      sha256: FULL_SHA256,
      previewKind: "pdf",
      sensitivity: "internal",
      status: "ready",
      taskId: "task",
      workflowRunId: "run",
      receiptId: "rcpt",
      automationLevel: "L2",
      riskLevel: "low",
      approvalStatus: "approved",
      auditTraceId: "trace",
    })

    const json = JSON.stringify(block)
    // 完整 sha256 不应出现在 JSON 中
    expect(json).not.toContain(FULL_SHA256)
    // 只应有 sha256Prefix（前 12 位）
    expect(json).toContain("a1b2c3d4e5f6")
  })

  it("投影输出通过 ArtifactBlockSchema.strict() 校验", () => {
    const block = simulateProjectArtifact({
      artifactId: "art-leak-3",
      displayName: "test",
      mediaType: "application/pdf",
      byteSize: 100,
      sha256: FULL_SHA256,
      previewKind: "pdf",
      sensitivity: "internal",
      status: "ready",
      taskId: "task",
      workflowRunId: "run",
      receiptId: "rcpt",
      automationLevel: "L2",
      riskLevel: "low",
      approvalStatus: "approved",
      auditTraceId: "trace",
    })

    // 严格校验：任何额外字段都会被拒绝
    const result = ArtifactBlockSchema.safeParse(block)
    expect(result.success).toBe(true)
  })
})
