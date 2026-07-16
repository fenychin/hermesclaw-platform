/**
 * Artifact 契约层测试（PR-4A）
 *
 * 覆盖：
 * 1. ArtifactCreatedEventSchema —— 合法/非法 payload 校验
 * 2. ArtifactFailedEventSchema —— 合法/非法 payload + 受控失败原因码
 * 3. ArtifactBlockSchema.strict() —— 拒绝禁止字段（storageRef/url/base64/rawHtml/receiptPayload/stack 等）
 * 4. canArtifactBeReady() —— 完成标准验证
 * 5. toSha256Prefix() —— 前 12 位提取
 *
 * 用户规范 §D 明确禁止输出：
 * storageRef / absolute file path / S3/OSS bucket URL / presigned URL /
 * connector credential / raw HTML/JS / file bytes/base64 / raw PPT/PDF content /
 * internal failure stack / provider response payload / receipt payload /
 * model prompt/reasoning / original inputData/outputData
 */
import { describe, it, expect } from "vitest"
import {
  ArtifactCreatedEventSchema,
  ArtifactFailedEventSchema,
  ArtifactBlockSchema,
  canArtifactBeReady,
  toSha256Prefix,
  ARTIFACT_CREATED_EVENT_VERSION,
  ARTIFACT_FAILED_EVENT_VERSION,
} from "../artifact"

// ─── 合法 fixture ────────────────────────────────────────────────────

const VALID_SHA256 = "a".repeat(64)
const VALID_SHA256_PREFIX = "a".repeat(12)

const validCreatedEvent = {
  eventType: "artifact.created" as const,
  eventId: "evt-test-001",
  artifactId: "art-test-001",
  taskId: "task-001",
  workflowRunId: "run-001",
  runtimeId: "runtime-001",
  connectorId: "conn-001",
  receiptId: "rcpt-001",
  receiptHash: "hash-001",
  createdAt: "2026-07-16T10:00:00Z",
  idempotencyKey: "idem-001",
  artifact: {
    displayName: "report.pdf",
    mediaType: "application/pdf",
    byteSize: 1024,
    sha256: VALID_SHA256,
    storageRef: "local:fs:abc-123",
    previewKind: "pdf" as const,
    retentionUntil: "2026-12-31T23:59:59Z",
    sensitivity: "internal" as const,
  },
  version: ARTIFACT_CREATED_EVENT_VERSION,
}

const validFailedEvent = {
  eventType: "artifact.failed" as const,
  eventId: "evt-test-002",
  artifactId: "art-test-002",
  taskId: "task-002",
  workflowRunId: "run-002",
  runtimeId: "runtime-002",
  connectorId: "conn-002",
  receiptId: "rcpt-002",
  createdAt: "2026-07-16T10:00:00Z",
  idempotencyKey: "idem-002",
  failureReasonCode: "STORAGE_PERSIST_FAILED" as const,
  failureMessage: "Failed to persist artifact to storage",
  version: ARTIFACT_FAILED_EVENT_VERSION,
}

const validArtifactBlock = {
  kind: "artifact" as const,
  artifactId: "art-test-001",
  title: "Q3 Financial Report",
  file: {
    name: "report.pdf",
    mediaType: "application/pdf",
    byteSize: 1024,
    sha256Prefix: VALID_SHA256_PREFIX,
  },
  status: "ready" as const,
  preview: {
    available: true,
    kind: "pdf" as const,
  },
  provenance: {
    taskId: "task-001",
    workflowRunId: "run-001",
    executionSummaryId: "summary-001",
    receiptStatus: "complete" as const,
  },
  governance: {
    automationLevel: "L2" as const,
    riskLevel: "low" as const,
    approvalStatus: "not_required" as const,
    auditTraceId: "trace-001",
  },
  actions: {
    canPreview: true,
    canDownload: true,
    requiresApproval: false,
  },
}

// ─── 1. ArtifactCreatedEventSchema ───────────────────────────────────

describe("ArtifactCreatedEventSchema", () => {
  it("合法 payload 通过", () => {
    expect(ArtifactCreatedEventSchema.parse(validCreatedEvent)).toEqual(validCreatedEvent)
  })

  it("缺必备字段被拒", () => {
    const requiredKeys = [
      "eventType",
      "eventId",
      "artifactId",
      "taskId",
      "workflowRunId",
      "runtimeId",
      "receiptId",
      "receiptHash",
      "createdAt",
      "idempotencyKey",
      "artifact",
      "version",
    ]
    for (const key of requiredKeys) {
      const broken = { ...validCreatedEvent }
      delete (broken as Record<string, unknown>)[key]
      expect(
        ArtifactCreatedEventSchema.safeParse(broken).success,
        `缺 ${key} 应被拒绝`,
      ).toBe(false)
    }
  })

  it("artifact.sha256 必须为 64 字符 hex", () => {
    const broken = {
      ...validCreatedEvent,
      artifact: { ...validCreatedEvent.artifact, sha256: "short" },
    }
    expect(ArtifactCreatedEventSchema.safeParse(broken).success).toBe(false)
  })

  it("artifact.sha256 不允许大写 hex", () => {
    const broken = {
      ...validCreatedEvent,
      artifact: { ...validCreatedEvent.artifact, sha256: "A".repeat(64) },
    }
    expect(ArtifactCreatedEventSchema.safeParse(broken).success).toBe(false)
  })

  it("eventType 必须为 artifact.created", () => {
    const broken = { ...validCreatedEvent, eventType: "artifact.failed" }
    expect(ArtifactCreatedEventSchema.safeParse(broken).success).toBe(false)
  })

  it("version 必须为 1.0", () => {
    const broken = { ...validCreatedEvent, version: "2.0" }
    expect(ArtifactCreatedEventSchema.safeParse(broken).success).toBe(false)
  })

  it("previewKind 必须在白名单内", () => {
    const broken = {
      ...validCreatedEvent,
      artifact: { ...validCreatedEvent.artifact, previewKind: "video" },
    }
    expect(ArtifactCreatedEventSchema.safeParse(broken).success).toBe(false)
  })

  it("sensitivity 必须在白名单内", () => {
    const broken = {
      ...validCreatedEvent,
      artifact: { ...validCreatedEvent.artifact, sensitivity: "top-secret" },
    }
    expect(ArtifactCreatedEventSchema.safeParse(broken).success).toBe(false)
  })

  it("retentionUntil 可选", () => {
    const { retentionUntil: _, ...withoutRetention } = validCreatedEvent.artifact
    const event = { ...validCreatedEvent, artifact: withoutRetention }
    expect(ArtifactCreatedEventSchema.safeParse(event).success).toBe(true)
  })

  it("connectorId 可选", () => {
    const { connectorId: _, ...withoutConnector } = validCreatedEvent
    expect(ArtifactCreatedEventSchema.safeParse(withoutConnector).success).toBe(true)
  })
})

// ─── 2. ArtifactFailedEventSchema ────────────────────────────────────

describe("ArtifactFailedEventSchema", () => {
  it("合法 payload 通过", () => {
    expect(ArtifactFailedEventSchema.parse(validFailedEvent)).toEqual(validFailedEvent)
  })

  it("缺必备字段被拒", () => {
    const requiredKeys = [
      "eventType",
      "eventId",
      "artifactId",
      "taskId",
      "workflowRunId",
      "runtimeId",
      "receiptId",
      "createdAt",
      "idempotencyKey",
      "failureReasonCode",
      "failureMessage",
      "version",
    ]
    for (const key of requiredKeys) {
      const broken = { ...validFailedEvent }
      delete (broken as Record<string, unknown>)[key]
      expect(
        ArtifactFailedEventSchema.safeParse(broken).success,
        `缺 ${key} 应被拒绝`,
      ).toBe(false)
    }
  })

  it("failureReasonCode 必须在受控枚举内", () => {
    const validCodes = [
      "GENERATION_FAILED",
      "STORAGE_PERSIST_FAILED",
      "HASH_MISMATCH",
      "MIME_VALIDATION_FAILED",
      "MAGIC_BYTES_MISMATCH",
      "CONNECTOR_ERROR",
      "RUNTIME_ERROR",
      "UNKNOWN",
    ]
    for (const code of validCodes) {
      const event = { ...validFailedEvent, failureReasonCode: code }
      expect(
        ArtifactFailedEventSchema.safeParse(event).success,
        `failureReasonCode=${code} 应通过`,
      ).toBe(true)
    }
  })

  it("failureReasonCode 拒绝任意字符串", () => {
    const broken = { ...validFailedEvent, failureReasonCode: "CUSTOM_ERROR" }
    expect(ArtifactFailedEventSchema.safeParse(broken).success).toBe(false)
  })

  it("failureMessage 最大 500 字符", () => {
    const event = {
      ...validFailedEvent,
      failureMessage: "x".repeat(500),
    }
    expect(ArtifactFailedEventSchema.safeParse(event).success).toBe(true)

    const broken = {
      ...validFailedEvent,
      failureMessage: "x".repeat(501),
    }
    expect(ArtifactFailedEventSchema.safeParse(broken).success).toBe(false)
  })
})

// ─── 3. ArtifactBlockSchema.strict() —— 禁止字段边界 ─────────────────

describe("ArtifactBlockSchema.strict() 禁止字段边界", () => {
  it("合法 payload 通过", () => {
    expect(ArtifactBlockSchema.parse(validArtifactBlock)).toEqual(validArtifactBlock)
  })

  it("拒绝 storageRef（不透明内部引用不进对话内容）", () => {
    const broken = { ...validArtifactBlock, storageRef: "local:fs:abc-123" }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 presignedUrl", () => {
    const broken = { ...validArtifactBlock, presignedUrl: "https://s3.example.com/file" }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 fileBytes / base64", () => {
    const broken = { ...validArtifactBlock, fileBytes: "base64data" }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 rawHtml", () => {
    const broken = { ...validArtifactBlock, rawHtml: "<script>alert(1)</script>" }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 receiptPayload", () => {
    const broken = { ...validArtifactBlock, receiptPayload: { id: "rcpt-001" } }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 errorStack", () => {
    const broken = { ...validArtifactBlock, errorStack: "Error: at line 1..." }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 connectorCredential", () => {
    const broken = { ...validArtifactBlock, connectorCredential: "secret-token" }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 providerResponsePayload", () => {
    const broken = { ...validArtifactBlock, providerResponsePayload: { data: "..." } }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 modelPrompt", () => {
    const broken = { ...validArtifactBlock, modelPrompt: "You are..." }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝 originalInputData", () => {
    const broken = { ...validArtifactBlock, originalInputData: { input: "..." } }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("拒绝完整 sha256（只允许 sha256Prefix）", () => {
    const broken = {
      ...validArtifactBlock,
      file: { ...validArtifactBlock.file, sha256: VALID_SHA256 },
    }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("sha256Prefix 必须为 12 字符 hex", () => {
    const broken = {
      ...validArtifactBlock,
      file: { ...validArtifactBlock.file, sha256Prefix: "short" },
    }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("sha256Prefix 不允许大写 hex", () => {
    const broken = {
      ...validArtifactBlock,
      file: { ...validArtifactBlock.file, sha256Prefix: "A".repeat(12) },
    }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })

  it("status 必须在白名单内", () => {
    const broken = { ...validArtifactBlock, status: "generating" }
    expect(ArtifactBlockSchema.safeParse(broken).success).toBe(false)
  })
})

// ─── 4. canArtifactBeReady() 完成标准验证 ────────────────────────────

describe("canArtifactBeReady() 完成标准", () => {
  it("有 event + 有 receipt + success + sha256Verified → true", () => {
    expect(
      canArtifactBeReady({
        hasCreatedEvent: true,
        hasReceipt: true,
        receiptOutcome: "success",
        sha256Verified: true,
      }),
    ).toBe(true)
  })

  it("无 event → false", () => {
    expect(
      canArtifactBeReady({
        hasCreatedEvent: false,
        hasReceipt: true,
        receiptOutcome: "success",
        sha256Verified: true,
      }),
    ).toBe(false)
  })

  it("无 receipt → false", () => {
    expect(
      canArtifactBeReady({
        hasCreatedEvent: true,
        hasReceipt: false,
        receiptOutcome: "success",
        sha256Verified: true,
      }),
    ).toBe(false)
  })

  it("receipt outcome=failure → false", () => {
    expect(
      canArtifactBeReady({
        hasCreatedEvent: true,
        hasReceipt: true,
        receiptOutcome: "failure",
        sha256Verified: true,
      }),
    ).toBe(false)
  })

  it("sha256Verified=false → false", () => {
    expect(
      canArtifactBeReady({
        hasCreatedEvent: true,
        hasReceipt: true,
        receiptOutcome: "success",
        sha256Verified: false,
      }),
    ).toBe(false)
  })

  it("sha256Verified 未定义（undefined）→ 不阻断（视为未校验而非失败）", () => {
    expect(
      canArtifactBeReady({
        hasCreatedEvent: true,
        hasReceipt: true,
        receiptOutcome: "success",
        sha256Verified: undefined,
      }),
    ).toBe(true)
  })
})

// ─── 5. toSha256Prefix() ─────────────────────────────────────────────

describe("toSha256Prefix()", () => {
  it("提取前 12 位", () => {
    const full = "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890"
    expect(toSha256Prefix(full)).toBe("abcdef123456")
  })

  it("短 hash 不报错（只返回可用部分）", () => {
    expect(toSha256Prefix("abc")).toBe("abc")
  })
})
