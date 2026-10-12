/**
 * llm-provider M11.2 #11 测试
 *
 * 覆盖：
 * - LlmProvider 类型枚举 4 个值
 * - isProviderAvailable：未配置任何 key 时全部 false
 * - listLlmProviders：返回 4 个 provider 元数据
 * - callLlmText stub providers（openai/gemini）抛"not yet implemented"
 *
 * 注意：模块顶层 import 了 Anthropic SDK，在 jsdom 下会抛
 * "It looks like you're running in a browser-like environment"。
 * 本测试用 vi.mock 把 SDK 替换为空对象，仅验证纯函数与分支行为。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// 隔离 Anthropic SDK：在 jsdom 下空对象足够（我们不真发起调用）
vi.mock("@/lib/anthropic", () => ({ default: {} }))
vi.mock("@/lib/server/harness-llm", () => ({
  parseJsonLoose: (s: string) => JSON.parse(s),
}))

import type { LlmProvider, LlmProviderMeta } from "@/lib/server/llm-provider"
import {
  isProviderAvailable,
  listLlmProviders,
  callLlmText,
} from "@/lib/server/llm-provider"

describe("LlmProvider M11.2 #11 扩展", () => {
  beforeEach(() => {
    // 使用空字符串覆盖，避免 .env.local 注入的 key 导致 delete 无效
    process.env.ANTHROPIC_API_KEY = ""
    process.env.DEEPSEEK_API_KEY = ""
    process.env.OPENAI_API_KEY = ""
    process.env.GEMINI_API_KEY = ""
    process.env.MINIMAX_API_KEY = ""
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("LlmProvider 类型枚举至少包含 4 个值", () => {
    const ids: LlmProvider[] = ["anthropic", "deepseek", "minimax", "openai", "gemini"]
    for (const id of ids) {
      expect(typeof id).toBe("string")
    }
  })

  it("isProviderAvailable：未配置任何 key 时全部 false", () => {
    expect(isProviderAvailable("anthropic")).toBe(false)
    expect(isProviderAvailable("deepseek")).toBe(false)
    expect(isProviderAvailable("minimax")).toBe(false)
    expect(isProviderAvailable("openai")).toBe(false)
    expect(isProviderAvailable("gemini")).toBe(false)
  })

  it("isProviderAvailable：env 配置后返回 true", () => {
    process.env.OPENAI_API_KEY = "sk-test"
    expect(isProviderAvailable("openai")).toBe(true)
  })

  it("listLlmProviders 返回 7 个 provider 元数据（M11.2 后新增 zai/moonshot）", () => {
    const list: LlmProviderMeta[] = listLlmProviders()
    expect(list).toHaveLength(7)
    const ids = list.map((p) => p.id).sort()
    expect(ids).toEqual(["anthropic", "deepseek", "gemini", "minimax", "moonshot", "openai", "zai"])
    for (const p of list) {
      expect(typeof p.displayName).toBe("string")
      expect(p.displayName.length).toBeGreaterThan(0)
      expect(typeof p.available).toBe("boolean")
      expect(typeof p.maxContextWindow).toBe("number")
      expect(typeof p.defaultModel).toBe("string")
      expect(["active", "stub"]).toContain(p.status)
    }
  })

  it("active Providers 至少标注 anthropic/deepseek/minimax", () => {
    const list = listLlmProviders()
    const active = list.filter((p) => p.status === "active").map((p) => p.id).sort()
    expect(active).toContain("anthropic")
    expect(active).toContain("deepseek")
    expect(active).toContain("minimax")
  })

  it("stub providers 为 openai/gemini", () => {
    const list = listLlmProviders()
    const stub = list.filter((p) => p.status === "stub").map((p) => p.id).sort()
    expect(stub).toEqual(["gemini", "openai"])
  })

  it("callLlmText：openai stub 抛 not yet implemented", async () => {
    await expect(
      callLlmText({
        provider: "openai",
        model: "gpt-4o-mini",
        systemPrompt: "sys",
        userPrompt: "user",
      })
    ).rejects.toThrow(/尚未实现/)
  })

  it("callLlmText：gemini stub 抛 not yet implemented", async () => {
    await expect(
      callLlmText({
        provider: "gemini",
        model: "gemini-1.5-flash",
        systemPrompt: "sys",
        userPrompt: "user",
      })
    ).rejects.toThrow(/尚未实现/)
  })
})