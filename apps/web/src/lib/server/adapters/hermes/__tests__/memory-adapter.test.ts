import { describe, it, expect } from "vitest"
import { queryMemory, writeMemory } from "../memory-adapter"

describe("hermes memory-adapter（M11.2 partial_capability）", () => {
  it("queryMemory 返回 partial_capability + degradedTo 列表", async () => {
    const r = await queryMemory("sess_test", { pattern: "user:*" })
    expect(r.status).toBe("partial_capability")
    expect(r.errorCode).toBe("CAPABILITY_PARTIAL")
    expect(r.capabilityKey).toBe("hermes.memory")
    expect(Array.isArray(r.degradedTo)).toBe(true)
    expect(r.degradedTo).toContain("hermes.kernel.memory")
  })

  it("writeMemory 返回 partial_capability + degradedTo 列表", async () => {
    const r = await writeMemory("sess_test", { key: "k", value: 1, level: "short" })
    expect(r.status).toBe("partial_capability")
    expect(r.errorCode).toBe("CAPABILITY_PARTIAL")
    expect(r.capabilityKey).toBe("hermes.memory")
    expect(r.degradedTo).toContain("hermes.kernel.memory")
  })

  it("reason 字段可读且非空", async () => {
    const r = await queryMemory("sess_test", { key: "k" })
    expect(r.reason.length).toBeGreaterThan(10)
  })
})