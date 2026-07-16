/**
 * artifact-writer 单元测试（PR-4A）
 *
 * 覆盖：
 * 1. 成功路径 —— 写入 PNG artifact，返回 ArtifactCreatedEvent + ActionReceipt(success)
 * 2. magic-byte 校验失败 —— 返回 ArtifactFailedEvent + ActionReceipt(failure)
 * 3. storage 持久化失败 —— 返回 ArtifactFailedEvent + ActionReceipt(failure)
 * 4. canBeReady 完成标准 —— 成功时 true，失败时 false
 * 5. 事件回调与回执回调被调用
 * 6. response 只暴露 sha256Prefix，不暴露完整 hash
 * 7. 幂等性 —— 相同参数产生一致结果（writer 层面）
 */
import { describe, it, expect, vi } from "vitest"
import { writeArtifact } from "../artifacts/artifact-writer"
import { createLocalFilesystemAdapter } from "../artifacts/storage-adapter"
import type { ArtifactStorageAdapter } from "../artifacts/storage-adapter"
import { rmSync, existsSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import type {
  ArtifactCreatedEvent,
  ArtifactFailedEvent,
  ActionReceipt,
} from "@hermesclaw/event-contracts"

// ─── 辅助函数 ─────────────────────────────────────────────────────────

/** 创建临时存储目录 */
function makeTempDir(): string {
  return join(tmpdir(), `artifacts-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
}

/** 构造合法的 PNG 字节流 */
function makePngBytes(): Buffer {
  // PNG magic bytes + 最小有效负载
  return Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  ])
}

/** 构造合法的写入参数 */
function makeParams(overrides?: Record<string, unknown>) {
  return {
    workspaceId: "ws-test",
    taskId: "task-001",
    workflowRunId: "run-001",
    runtimeId: "runtime-001",
    connectorId: "conn-001",
    idempotencyKey: "idem-001",
    traceId: "trace-001",
    artifactId: "art-test-001",
    displayName: "screenshot.png",
    mediaType: "image/png",
    bytes: makePngBytes(),
    sensitivity: "internal" as const,
    ...overrides,
  }
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("writeArtifact() 成功路径", () => {
  it("写入 PNG artifact，返回 ArtifactCreatedEvent + ActionReceipt(success)", async () => {
    const tempDir = makeTempDir()
    const storageAdapter = createLocalFilesystemAdapter({ baseDir: tempDir })
    const eventCallback = vi.fn()
    const receiptCallback = vi.fn()

    const result = await writeArtifact(makeParams(), {
      storageAdapter,
      eventCallback,
      receiptCallback,
    })

    expect(result.created).toBe(true)
    expect(result.canBeReady).toBe(true)
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(result.storageRef).toMatch(/^local:fs:/)
    expect(result.byteSize).toBe(makePngBytes().length)
    expect(result.previewKind).toBe("image")

    // 事件类型检查
    expect(result.event.eventType).toBe("artifact.created")
    const createdEvent = result.event as ArtifactCreatedEvent
    expect(createdEvent.artifact.sha256).toBe(result.sha256)
    expect(createdEvent.artifact.storageRef).toBe(result.storageRef)
    expect(createdEvent.artifact.mediaType).toBe("image/png")

    // 回执检查
    expect(result.receipt.outcome).toBe("success")
    expect(result.receipt.traceId).toBe("trace-001")

    // 回调被调用
    expect(eventCallback).toHaveBeenCalledTimes(1)
    expect(receiptCallback).toHaveBeenCalledTimes(1)

    // 清理
    rmSync(tempDir, { recursive: true, force: true })
  })

  it("ActionReceipt.response 只暴露 sha256Prefix，不暴露完整 hash", async () => {
    const tempDir = makeTempDir()
    const storageAdapter = createLocalFilesystemAdapter({ baseDir: tempDir })
    const eventCallback = vi.fn()
    const receiptCallback = vi.fn()

    const result = await writeArtifact(makeParams(), {
      storageAdapter,
      eventCallback,
      receiptCallback,
    })

    const response = result.receipt.response as Record<string, unknown>
    expect(response.sha256Prefix).toBeDefined()
    expect((response.sha256Prefix as string).length).toBe(12)
    expect(response.sha256).toBeUndefined() // 完整 hash 不进 response
    expect(response.storageRef).toBeUndefined() // storageRef 不进 response
    expect(response.bytes).toBeUndefined() // 原始字节不进 response

    rmSync(tempDir, { recursive: true, force: true })
  })
})

describe("writeArtifact() magic-byte 校验失败", () => {
  it("声明 PNG 但字节流是 JPEG → ArtifactFailedEvent + ActionReceipt(failure)", async () => {
    const tempDir = makeTempDir()
    const storageAdapter = createLocalFilesystemAdapter({ baseDir: tempDir })
    const eventCallback = vi.fn()
    const receiptCallback = vi.fn()

    // JPEG 字节流但声明为 PNG
    const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    const result = await writeArtifact(
      makeParams({ bytes: jpegBytes, mediaType: "image/png" }),
      { storageAdapter, eventCallback, receiptCallback },
    )

    expect(result.created).toBe(false)
    expect(result.canBeReady).toBe(false)
    expect(result.failureReasonCode).toBe("MAGIC_BYTES_MISMATCH")

    // 事件类型检查
    expect(result.event.eventType).toBe("artifact.failed")
    const failedEvent = result.event as ArtifactFailedEvent
    expect(failedEvent.failureReasonCode).toBe("MAGIC_BYTES_MISMATCH")

    // 回执检查
    expect(result.receipt.outcome).toBe("failure")
    expect(result.receipt.errorCode).toBe("MAGIC_BYTES_MISMATCH")

    // 回调被调用
    expect(eventCallback).toHaveBeenCalledTimes(1)
    expect(receiptCallback).toHaveBeenCalledTimes(1)

    rmSync(tempDir, { recursive: true, force: true })
  })

  it("空文件 → MIME_VALIDATION_FAILED", async () => {
    const tempDir = makeTempDir()
    const storageAdapter = createLocalFilesystemAdapter({ baseDir: tempDir })

    const result = await writeArtifact(
      makeParams({ bytes: Buffer.alloc(0), mediaType: "image/png" }),
      { storageAdapter, eventCallback: vi.fn(), receiptCallback: vi.fn() },
    )

    expect(result.created).toBe(false)
    expect(result.failureReasonCode).toBe("MIME_VALIDATION_FAILED")
    expect(result.canBeReady).toBe(false)

    rmSync(tempDir, { recursive: true, force: true })
  })
})

describe("writeArtifact() storage 持久化失败", () => {
  it("storage adapter 抛出异常 → ArtifactFailedEvent + ActionReceipt(failure)", async () => {
    // Mock 一个会抛出异常的 storage adapter
    const failingAdapter: ArtifactStorageAdapter = {
      persist: vi.fn().mockRejectedValue(new Error("Disk full")),
      read: vi.fn(),
      exists: vi.fn(),
      delete: vi.fn(),
    }

    const result = await writeArtifact(makeParams(), {
      storageAdapter: failingAdapter,
      eventCallback: vi.fn(),
      receiptCallback: vi.fn(),
    })

    expect(result.created).toBe(false)
    expect(result.canBeReady).toBe(false)
    expect(result.failureReasonCode).toBe("STORAGE_PERSIST_FAILED")
    expect(result.failureMessage).toContain("Disk full")

    // 事件类型检查
    expect(result.event.eventType).toBe("artifact.failed")
    const failedEvent = result.event as ArtifactFailedEvent
    expect(failedEvent.failureReasonCode).toBe("STORAGE_PERSIST_FAILED")

    // 回执检查
    expect(result.receipt.outcome).toBe("failure")
    expect(result.receipt.errorCode).toBe("STORAGE_PERSIST_FAILED")
  })
})

describe("writeArtifact() 回调失败不阻断", () => {
  it("eventCallback 抛出异常 → 仍返回结果", async () => {
    const tempDir = makeTempDir()
    const storageAdapter = createLocalFilesystemAdapter({ baseDir: tempDir })
    const failingCallback = vi.fn().mockRejectedValue(new Error("Network error"))

    const result = await writeArtifact(makeParams(), {
      storageAdapter,
      eventCallback: failingCallback,
      receiptCallback: vi.fn(),
    })

    expect(result.created).toBe(true)
    expect(result.canBeReady).toBe(true)

    rmSync(tempDir, { recursive: true, force: true })
  })

  it("receiptCallback 抛出异常 → 仍返回结果", async () => {
    const tempDir = makeTempDir()
    const storageAdapter = createLocalFilesystemAdapter({ baseDir: tempDir })
    const failingCallback = vi.fn().mockRejectedValue(new Error("Network error"))

    const result = await writeArtifact(makeParams(), {
      storageAdapter,
      eventCallback: vi.fn(),
      receiptCallback: failingCallback,
    })

    expect(result.created).toBe(true)
    expect(result.canBeReady).toBe(true)

    rmSync(tempDir, { recursive: true, force: true })
  })
})

describe("writeArtifact() 幂等性（writer 层面）", () => {
  it("相同参数两次调用产生一致的 sha256 和 storageRef 格式", async () => {
    const tempDir = makeTempDir()
    const storageAdapter = createLocalFilesystemAdapter({ baseDir: tempDir })

    const params = makeParams()
    const result1 = await writeArtifact(params, {
      storageAdapter,
      eventCallback: vi.fn(),
      receiptCallback: vi.fn(),
    })

    // 第二次使用相同字节流（不同 artifactId 避免冲突）
    const result2 = await writeArtifact(
      makeParams({ artifactId: "art-test-002" }),
      { storageAdapter, eventCallback: vi.fn(), receiptCallback: vi.fn() },
    )

    // 相同字节流产生相同 sha256
    expect(result1.sha256).toBe(result2.sha256)
    // storageRef 格式一致（但 opaqueId 不同）
    expect(result1.storageRef).toMatch(/^local:fs:/)
    expect(result2.storageRef).toMatch(/^local:fs:/)
    expect(result1.storageRef).not.toBe(result2.storageRef)

    rmSync(tempDir, { recursive: true, force: true })
  })
})

describe("writeArtifact() storage-adapter 实际写入验证", () => {
  it("文件实际写入到磁盘", async () => {
    const tempDir = makeTempDir()
    const storageAdapter = createLocalFilesystemAdapter({ baseDir: tempDir })

    const result = await writeArtifact(makeParams(), {
      storageAdapter,
      eventCallback: vi.fn(),
      receiptCallback: vi.fn(),
    })

    // 验证文件存在
    const exists = await storageAdapter.exists(result.storageRef!, "ws-test")
    expect(exists).toBe(true)

    // 验证可读取
    const readBytes = await storageAdapter.read(result.storageRef!, "ws-test")
    expect(readBytes.length).toBe(makePngBytes().length)

    rmSync(tempDir, { recursive: true, force: true })
  })
})
