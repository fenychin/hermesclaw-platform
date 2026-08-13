import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"
import {
  assertCapabilityRegistryWritePath,
  assertSelectorHasNoEdgeCapability,
  DomainBoundaryError,
} from "../../domain-boundary"

const __dirname = dirname(fileURLToPath(import.meta.url))
const CAPABILITY_CONTRACT_SRC = resolve(__dirname, "../../capability-contract.ts")

describe("assertCapabilityRegistryWritePath", () => {
  it("governance 域通过", () => {
    expect(() => assertCapabilityRegistryWritePath({ domain: "governance" })).not.toThrow()
  })

  it("core 域通过", () => {
    expect(() => assertCapabilityRegistryWritePath({ domain: "core" })).not.toThrow()
  })

  it.each(["pack", "edge", "ui"] as const)("%s 域抛 DomainBoundaryError", (domain) => {
    expect(() => assertCapabilityRegistryWritePath({ domain })).toThrow(DomainBoundaryError)
  })

  it("抛错类型为 DomainBoundaryError 且 message 含域名", () => {
    try {
      assertCapabilityRegistryWritePath({ domain: "edge" })
      throw new Error("should have thrown")
    } catch (e) {
      expect(e).toBeInstanceOf(DomainBoundaryError)
      expect((e as DomainBoundaryError).message).toContain("edge")
    }
  })
})

describe("assertSelectorHasNoEdgeCapability", () => {
  it("无 Edge import 通过", () => {
    expect(() =>
      assertSelectorHasNoEdgeCapability({ imports: ["@hermesclaw/event-contracts", "./capability-contract"] }),
    ).not.toThrow()
  })

  it("空 imports 通过", () => {
    expect(() => assertSelectorHasNoEdgeCapability({ imports: [] })).not.toThrow()
  })

  it("含 openclaw-adapter import 抛错", () => {
    expect(() => assertSelectorHasNoEdgeCapability({ imports: ["@hermesclaw/openclaw-adapter"] })).toThrow(
      DomainBoundaryError,
    )
  })

  it("含 orrix-edge-adapter import 抛错", () => {
    expect(() => assertSelectorHasNoEdgeCapability({ imports: ["orrix-edge-adapter"] })).toThrow(DomainBoundaryError)
  })

  it("含子路径 openclaw-adapter import 抛错", () => {
    expect(() =>
      assertSelectorHasNoEdgeCapability({ imports: ["packages/openclaw-adapter/src/event-stream"] }),
    ).toThrow(DomainBoundaryError)
  })
})

describe("静态检查：capability-contract.ts 源码不含 openclaw import", () => {
  const src = readFileSync(CAPABILITY_CONTRACT_SRC, "utf-8")

  it("不含任何 openclaw import 语句", () => {
    const lines = src.split("\n").filter((l) => l.trimStart().startsWith("import"))
    for (const l of lines) {
      expect(l.toLowerCase()).not.toContain("openclaw")
    }
  })

  it("不 import apps/*（跨域共享底层零上下文依赖）", () => {
    const lines = src.split("\n").filter((l) => l.trimStart().startsWith("import"))
    for (const l of lines) {
      expect(l).not.toMatch(/from\s+["'](apps|@\/)/)
    }
  })
})
