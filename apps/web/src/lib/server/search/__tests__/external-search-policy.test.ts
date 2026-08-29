/**
 * external-search-policy 测试 — G5 租户开关 + 外发分级阈值
 *
 * 覆盖：
 * 1. isClassificationAllowed 分级阈值判定（PUBLIC/INTERNAL/CONFIDENTIAL）
 * 2. resolveExternalSearchPolicy 默认值（未传 workspaceId → 全开 + PUBLIC）
 * 3. 无设置行 → 默认全开 + PUBLIC
 * 4. 租户关闭外部搜索（enabled=false）→ 正确解析为禁用
 * 5. 非法阈值回退到 PUBLIC
 */

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspaceSettings: { findUnique: vi.fn() },
  },
}))

import { prisma } from "@/lib/prisma"
import {
  isClassificationAllowed,
  resolveExternalSearchPolicy,
  DEFAULT_EXTERNAL_SEARCH_POLICY,
} from "../external-search-policy"

const findUnique = prisma.workspaceSettings.findUnique as ReturnType<typeof vi.fn>

describe("isClassificationAllowed · 分级阈值判定", () => {
  it("threshold=PUBLIC → 仅 PUBLIC 可外发", () => {
    expect(isClassificationAllowed("PUBLIC", "PUBLIC")).toBe(true)
    expect(isClassificationAllowed("INTERNAL", "PUBLIC")).toBe(false)
    expect(isClassificationAllowed("CONFIDENTIAL", "PUBLIC")).toBe(false)
    expect(isClassificationAllowed("RESTRICTED", "PUBLIC")).toBe(false)
  })

  it("threshold=INTERNAL → PUBLIC + INTERNAL 可外发", () => {
    expect(isClassificationAllowed("PUBLIC", "INTERNAL")).toBe(true)
    expect(isClassificationAllowed("INTERNAL", "INTERNAL")).toBe(true)
    expect(isClassificationAllowed("CONFIDENTIAL", "INTERNAL")).toBe(false)
  })

  it("threshold=CONFIDENTIAL → 前三者可外发", () => {
    expect(isClassificationAllowed("CONFIDENTIAL", "CONFIDENTIAL")).toBe(true)
    expect(isClassificationAllowed("RESTRICTED", "CONFIDENTIAL")).toBe(false)
  })
})

describe("resolveExternalSearchPolicy · 租户策略解析", () => {
  beforeEach(() => {
    findUnique.mockReset()
  })

  it("未传 workspaceId → 默认全开 + PUBLIC", async () => {
    const p = await resolveExternalSearchPolicy()
    expect(p).toEqual(DEFAULT_EXTERNAL_SEARCH_POLICY)
    expect(p).toMatchObject({ enabled: true, classificationCeiling: "PUBLIC" })
    expect(findUnique).not.toHaveBeenCalled()
  })

  it("无设置行 → 默认全开 + PUBLIC", async () => {
    findUnique.mockResolvedValue(null)
    const p = await resolveExternalSearchPolicy("ws-1")
    expect(p).toMatchObject({ enabled: true, classificationCeiling: "PUBLIC" })
  })

  it("租户关闭外部搜索（enabled=false）→ 解析为禁用", async () => {
    findUnique.mockResolvedValue({
      externalSearchProvider: false,
      externalSearchClassificationCeiling: "PUBLIC",
    })
    const p = await resolveExternalSearchPolicy("ws-secure")
    expect(p.enabled).toBe(false)
    expect(p.classificationCeiling).toBe("PUBLIC")
  })

  it("自定义更严阈值 CONFIDENTIAL → 正确解析", async () => {
    findUnique.mockResolvedValue({
      externalSearchProvider: true,
      externalSearchClassificationCeiling: "CONFIDENTIAL",
    })
    const p = await resolveExternalSearchPolicy("ws-2")
    expect(p).toMatchObject({ enabled: true, classificationCeiling: "CONFIDENTIAL" })
  })

  it("非法阈值回退到默认 PUBLIC", async () => {
    findUnique.mockResolvedValue({
      externalSearchProvider: true,
      externalSearchClassificationCeiling: "INVALID",
    })
    const p = await resolveExternalSearchPolicy("ws-3")
    expect(p.classificationCeiling).toBe("PUBLIC")
  })
})