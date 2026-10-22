// @vitest-environment node
import { describe, it, expect } from "vitest"
import {
  CAMPAIGN_STATUSES,
  ALLOWED_TRANSITIONS,
  isTransitionAllowed,
  assertTransition,
} from "../campaign-state"
import { AppException } from "@/lib/server/exceptions"

/** 线性主链的 8 对合法流转（9 态 - 1 终态 = 8 条出边） */
const LEGAL_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["DRAFT", "PLANNED"],
  ["PLANNED", "IN_PRODUCTION"],
  ["IN_PRODUCTION", "REVIEW"],
  ["REVIEW", "READY_TO_PUBLISH"],
  ["READY_TO_PUBLISH", "PUBLISHED"],
  ["PUBLISHED", "MEASURING"],
  ["MEASURING", "REVIEWED"],
  ["REVIEWED", "ARCHIVED"],
]

const ALL = [...CAMPAIGN_STATUSES]
const LEGAL_SET = new Set(LEGAL_PAIRS.map(([f, t]) => `${f}->${t}`))
/** 9×9 全对 = 81；合法 8 对；非法 73 对（含 9 个自环） */
const ILLEGAL_PAIRS: ReadonlyArray<readonly [string, string]> = ALL.flatMap((from) =>
  ALL.map((to) => [from, to] as const),
).filter(([f, t]) => !LEGAL_SET.has(`${f}->${t}`))

describe("campaign-state（M2-B 9 态状态机合同）", () => {
  it("状态词表恰为 9 态且顺序符合 Prompt 3 主链", () => {
    expect(CAMPAIGN_STATUSES).toEqual([
      "DRAFT",
      "PLANNED",
      "IN_PRODUCTION",
      "REVIEW",
      "READY_TO_PUBLISH",
      "PUBLISHED",
      "MEASURING",
      "REVIEWED",
      "ARCHIVED",
    ])
  })

  it("合法流转表与线性主链一致（ARCHIVED 为终态）", () => {
    expect(ALLOWED_TRANSITIONS).toEqual({
      DRAFT: ["PLANNED"],
      PLANNED: ["IN_PRODUCTION"],
      IN_PRODUCTION: ["REVIEW"],
      REVIEW: ["READY_TO_PUBLISH"],
      READY_TO_PUBLISH: ["PUBLISHED"],
      PUBLISHED: ["MEASURING"],
      MEASURING: ["REVIEWED"],
      REVIEWED: ["ARCHIVED"],
      ARCHIVED: [],
    })
  })

  it("8 对合法流转全部放行", () => {
    for (const [from, to] of LEGAL_PAIRS) {
      expect(isTransitionAllowed(from, to), `${from}->${to} 应合法`).toBe(true)
      expect(() => assertTransition(from, to), `${from}->${to} 不应抛`).not.toThrow()
    }
  })

  it("9×9 非法跳转矩阵：73 对非法全 400（含自环与跨级/回退/终态出边）", () => {
    expect(ILLEGAL_PAIRS).toHaveLength(81 - LEGAL_PAIRS.length)
    for (const [from, to] of ILLEGAL_PAIRS) {
      let caught: unknown
      try {
        assertTransition(from, to)
      } catch (error) {
        caught = error
      }
      expect(caught, `${from}->${to} 应被拒绝`).toBeInstanceOf(AppException)
      const ex = caught as AppException
      expect(ex.errorCode).toBe("CAMPAIGN_INVALID_TRANSITION")
      expect(ex.httpStatus).toBe(400)
      expect(ex.details).toMatchObject({ from, to })
    }
  })

  it("自环（含 DRAFT→DRAFT 与 ARCHIVED→ARCHIVED）一律非法", () => {
    for (const status of ALL) {
      expect(isTransitionAllowed(status, status)).toBe(false)
    }
  })

  it("未知状态（非 9 态词表）传入也拒绝，不放行任何越界值", () => {
    expect(isTransitionAllowed("RUNNING", "PLANNED")).toBe(false)
    expect(isTransitionAllowed("DRAFT", "RUNNING")).toBe(false)
    expect(() => assertTransition("RUNNING", "PLANNED")).toThrow(AppException)
  })
})
