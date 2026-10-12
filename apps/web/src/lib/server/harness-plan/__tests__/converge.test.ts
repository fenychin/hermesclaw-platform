import { describe, it, expect } from "vitest"
import {
  convergeSchema,
  convergeEvidence,
  convergeConflict,
  convergePolicy,
  convergeAll,
} from "../converge"
import type { HarnessNodeResultV1 } from "@orrix/agent-os/event-contracts"

function result(overrides: Partial<HarnessNodeResultV1> = {}): HarnessNodeResultV1 {
  return {
    nodeId: "n1",
    status: "success",
    output: { price: 100, draft: "hello" },
    evidenceRefs: ["ev-1"],
    metrics: {},
    failureReason: null,
    ...overrides,
  }
}

describe("converge（N3-3）", () => {
  it("schema：对象含全部必填字段 → pass", () => {
    expect(convergeSchema({ price: 1, draft: "x" }, ["price", "draft"])).toBe("pass")
  })

  it("schema：缺字段 → fail", () => {
    expect(convergeSchema({ price: 1 }, ["price", "draft"])).toBe("fail")
  })

  it("schema：非对象输出 → fail", () => {
    expect(convergeSchema("not-object", ["price"])).toBe("fail")
  })

  it("evidence：覆盖率达标 → pass", () => {
    expect(convergeEvidence(["e1", "e2"], ["t1", "t2"], 1.0)).toBe("pass")
  })

  it("evidence：覆盖率不足 → fail", () => {
    expect(convergeEvidence(["e1"], ["t1", "t2"], 1.0)).toBe("fail")
  })

  it("evidence：无证据要求 → manual_review（不编造）", () => {
    expect(convergeEvidence([], [], 0.8)).toBe("manual_review")
  })

  it("conflict：关键字段多节点取值矛盾 → fail + 冲突清单", () => {
    const { outcome, conflicts } = convergeConflict(
      [result({ nodeId: "a", output: { price: 100 } }), result({ nodeId: "b", output: { price: 200 } })],
      ["price"],
    )
    expect(outcome).toBe("fail")
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].field).toBe("price")
  })

  it("conflict：字段一致 → pass（无冲突）", () => {
    const { outcome } = convergeConflict(
      [result({ nodeId: "a", output: { price: 100 } }), result({ nodeId: "b", output: { price: 100 } })],
      ["price"],
    )
    expect(outcome).toBe("pass")
  })

  it("policy：工具范围不越权 → pass", () => {
    expect(convergePolicy({ toolScopes: ["catalog.read"] }, ["catalog.read", "pricing.read"])).toBe("pass")
  })

  it("policy：工具范围越权 → fail", () => {
    expect(convergePolicy({ toolScopes: ["crm.write"] }, ["catalog.read"])).toBe("fail")
  })

  it("convergeAll：全通过 → complete", () => {
    const r = convergeAll([result()], {
      schemaRequiredKeys: ["price"],
      evidenceRequiredTypes: ["t1"],
      evidenceMinCoverage: 1.0,
      conflictFields: ["price"],
      allowedToolScopes: [],
    })
    expect(r.disposition).toBe("complete")
  })

  it("convergeAll：冲突 → escalate（禁止投票平均）", () => {
    const r = convergeAll(
      [result({ nodeId: "a", output: { price: 1 } }), result({ nodeId: "b", output: { price: 2 } })],
      {
        schemaRequiredKeys: ["price"],
        evidenceRequiredTypes: ["t1"],
        evidenceMinCoverage: 1.0,
        conflictFields: ["price"],
        allowedToolScopes: [],
      },
    )
    expect(r.conflict).toBe("fail")
    expect(r.disposition).toBe("escalate")
  })

  it("convergeAll：schema fail → blocked", () => {
    const r = convergeAll([result({ output: {} })], {
      schemaRequiredKeys: ["price"],
      evidenceRequiredTypes: [],
      evidenceMinCoverage: 0,
      conflictFields: [],
      allowedToolScopes: [],
    })
    expect(r.disposition).toBe("blocked")
  })
})
