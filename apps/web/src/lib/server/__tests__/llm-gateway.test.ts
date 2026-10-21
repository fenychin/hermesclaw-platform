/**
 * B6：LLM Gateway 路由/回退单元测试（依赖注入 fake db/callText，不连接真实 PG）
 */
import { describe, it, expect, vi } from "vitest"
import type { LlmGatewayDeps } from "../llm-gateway"
import { gatewayComplete, resolveGatewayCandidates } from "../llm-gateway"
import type { LlmProvider } from "../llm-provider"

type Row = {
  id: string
  workspaceId: string | null
  provider: string
  label: string
  baseUrl: string
  modelId: string
  priority: number
  enabled: boolean
  health: "healthy" | "degraded" | "unknown" | "down"
}

function makeDeps(rows: Row[], opts?: { callText?: LlmGatewayDeps["callText"] }) {
  const updates: Array<Record<string, unknown>> = []
  const deps: LlmGatewayDeps = {
    db: {
      modelProviderConfig: {
        findMany: async () => rows,
        update: async (args: unknown) => {
          updates.push(args as Record<string, unknown>)
          return {}
        },
        create: async () => ({}),
      },
    },
    isAvailable: () => true,
    callText: opts?.callText,
  }
  return { deps, updates }
}

const baseRow: Row = {
  id: "c1",
  workspaceId: null,
  provider: "deepseek",
  label: "DeepSeek",
  baseUrl: "https://api.deepseek.com/v1",
  modelId: "deepseek-flash",
  priority: 10,
  enabled: true,
  health: "healthy",
}

describe("B6 LLM Gateway", () => {
  it("resolveGatewayCandidates 按 priority 排序", async () => {
    const rows = [
      { ...baseRow, id: "c3", provider: "anthropic", modelId: "claude", priority: 20, health: "degraded" as const },
      { ...baseRow, id: "c2", provider: "zai", modelId: "glm", priority: 5, health: "healthy" as const },
    ]
    const { deps } = makeDeps(rows)
    const result = await resolveGatewayCandidates(
      { workspaceId: "ws-1", taskType: "chat", riskLevel: "low" },
      deps,
    )
    expect(result.source).toBe("db")
    expect(result.candidates.map((c) => c.configId)).toEqual(["c2", "c3"])
  })

  it("无 DB 配置时回退内置 selectModel（builtin 候选）", async () => {
    const { deps } = makeDeps([])
    const result = await resolveGatewayCandidates(
      { workspaceId: "ws-1", taskType: "chat", riskLevel: "low" },
      {
        ...deps,
        route: async () => ({ provider: "deepseek" as LlmProvider, model: "deepseek-flash" }) as never,
      },
    )
    expect(result.source).toBe("builtin")
    expect(result.candidates[0]).toMatchObject({ provider: "deepseek", modelId: "deepseek-flash" })
  })

  it("gatewayComplete 首个 provider 失败 → 回退下一个并回写健康", async () => {
    const rows = [
      { ...baseRow, id: "c1", provider: "deepseek", priority: 10 },
      { ...baseRow, id: "c2", provider: "anthropic", modelId: "claude-sonnet-4-6", priority: 20 },
    ]
    const callText = vi
      .fn()
      .mockRejectedValueOnce(new Error("provider down"))
      .mockResolvedValueOnce("fallback-ok")
    const { deps, updates } = makeDeps(rows, { callText })
    const result = await gatewayComplete(
      {
        workspaceId: "ws-1",
        taskType: "chat",
        riskLevel: "low",
        systemPrompt: "system",
        userPrompt: "hello",
      },
      deps,
    )
    expect(result.text).toBe("fallback-ok")
    expect(result.provider).toBe("anthropic")
    expect(result.fallbackUsed).toBe(true)
    expect(result.attempts).toHaveLength(2)
    expect(updates.some((u) => JSON.stringify(u).includes("degraded"))).toBe(true)
    expect(updates.some((u) => JSON.stringify(u).includes("healthy"))).toBe(true)
  })

  it("显式 provider/model 覆盖 DB 路由", async () => {
    const callText = vi.fn().mockResolvedValue("explicit-ok")
    const { deps } = makeDeps([baseRow], { callText })
    const result = await gatewayComplete(
      {
        workspaceId: "ws-1",
        taskType: "analysis",
        riskLevel: "high",
        systemPrompt: "s",
        userPrompt: "u",
        provider: "openai",
        model: "gpt-4o-mini",
      },
      deps,
    )
    expect(result.provider).toBe("openai")
    expect(result.attempts[0]).toMatchObject({ provider: "openai", model: "gpt-4o-mini" })
  })
})
