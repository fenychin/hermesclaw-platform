import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { queryMemory, writeMemory } from "../memory-adapter"
import { hermesClient } from "../client"

describe("hermes memory-adapter（B2 remote-call 翻转）", () => {
  beforeEach(() => {
    vi.stubEnv("HERMES_USE_MOCK", "true")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("writeMemory 经 remote-call 写入成功（mock 面闭环）", async () => {
    const r = await writeMemory("sess_test", { key: "b2:write", value: 1, level: "short" })
    expect(r.status).toBe("success")
    expect(r.writtenKey).toBe("b2:write")
    expect(r.capabilityKey).toBe("hermes.memory")
  })

  it("queryMemory 精确 key 读取经 remote-call 返回写入值", async () => {
    await writeMemory("sess_test", { key: "b2:read", value: { a: 1 } })
    const r = await queryMemory("sess_test", { key: "b2:read" })
    expect(r.status).toBe("success")
    expect(r.entries).toHaveLength(1)
    expect(r.entries?.[0]?.value).toEqual({ a: 1 })
    expect(r.entries?.[0]?.writtenAt).toBeTruthy()
  })

  it("queryMemory 未命中返回 success + 空 entries", async () => {
    const r = await queryMemory("sess_test", { key: "b2:missing" })
    expect(r.status).toBe("success")
    expect(r.entries).toEqual([])
  })

  it("pattern 检索返回 partial_capability（上游读 API 为精确 key 读取）", async () => {
    const r = await queryMemory("sess_test", { pattern: "user:*" })
    expect(r.status).toBe("partial_capability")
    expect(r.errorCode).toBe("CAPABILITY_PARTIAL")
    expect(r.capabilityKey).toBe("hermes.memory")
    expect(Array.isArray(r.degradedTo)).toBe(true)
    expect(r.degradedTo).toContain("hermes.kernel.memory")
  })

  it("remote 读失败时降级为 error + degradedTo（不抛异常）", async () => {
    vi.spyOn(hermesClient, "readMemory").mockRejectedValueOnce(
      new Error("ECONNREFUSED 404"),
    )
    const r = await queryMemory("sess_test", { key: "b2:fail" })
    expect(r.status).toBe("error")
    expect(r.errorCode).toBe("MEMORY_READ_ERROR")
    expect(r.reason).toContain("ECONNREFUSED")
    expect(r.degradedTo).toContain("hermes.kernel.memory")
  })

  it("remote 写失败时降级为 error + degradedTo（不抛异常）", async () => {
    vi.spyOn(hermesClient, "writeMemory").mockRejectedValueOnce(
      new Error("HTTP 503"),
    )
    const r = await writeMemory("sess_test", { key: "b2:fail", value: 1 })
    expect(r.status).toBe("error")
    expect(r.errorCode).toBe("MEMORY_WRITE_ERROR")
    expect(r.degradedTo).toContain("hermes.kernel.memory")
  })

  it("remote 写返回 success=false 时降级为 error（不抛异常）", async () => {
    vi.spyOn(hermesClient, "writeMemory").mockResolvedValueOnce({ success: false })
    const r = await writeMemory("sess_test", { key: "b2:false", value: 1 })
    expect(r.status).toBe("error")
    expect(r.errorCode).toBe("MEMORY_WRITE_ERROR")
    expect(r.reason).toContain("success=false")
  })
})
