import { describe, it, expect, vi } from "vitest"
import { executeCapabilityWithLlm } from "../llm-capability-executor"
import { buildRuntimeStatus } from "../runtime-status-writer"

describe("LLM 执行 + RuntimeStatus 回填（N4 follow-up）", () => {
  it("executeCapabilityWithLlm：加载 prompt → 调 LLM → token 级 cost 产出真实观测", async () => {
    const llmCall = vi.fn().mockResolvedValue({
      text: "这是询盘分级结果",
      usage: { promptTokens: 44, completionTokens: 323 },
      provider: "deepseek",
      model: "deepseek-chat",
    })
    const result = await executeCapabilityWithLlm(
      "industry-packs/foreign-trade/skills/inquiry-grade.yaml",
      "n-cap",
      "客户询盘：需要 100 个不锈钢水杯",
      { llmCall },
    )
    expect(result.nodeResult.status).toBe("success")
    expect(result.nodeResult.output.length).toBeGreaterThan(0)
    expect(result.observation.success).toBe(true)
    expect(result.observation.durationMs).toBeGreaterThanOrEqual(0)
    expect(result.observation.costUsd).toBeGreaterThan(0)
    expect(result.observation.costEstimated).toBe(false)
    expect(llmCall).toHaveBeenCalledTimes(1)
    // systemPrompt 来自 inquiry-analysis prompt（非空）
    const callArg = llmCall.mock.calls[0][0]
    expect(callArg.systemPrompt.length).toBeGreaterThan(0)
  })

  it("executeCapabilityWithLlm：LLM 失败 → failed + 观测 success=false", async () => {
    const llmCall = vi.fn().mockRejectedValue(new Error("LLM timeout"))
    const result = await executeCapabilityWithLlm(
      "industry-packs/foreign-trade/skills/inquiry-grade.yaml",
      "n-cap",
      "输入",
      { llmCall },
    )
    expect(result.nodeResult.status).toBe("failed")
    expect(result.nodeResult.failureReason).toContain("LLM timeout")
    expect(result.observation.success).toBe(false)
  })

  it("buildRuntimeStatus：构造真实观测 payload", () => {
    const status = buildRuntimeStatus("pack.foreign-trade.inquiry.normalize.v1", {
      success: true,
      durationMs: 1200,
      costUsd: 0.003,
    }, "2026-08-14T00:00:00.000Z")
    expect(status.availability).toBe("healthy")
    expect(status.rollingWindow.successRate).toBe(1)
    expect(status.rollingWindow.p95LatencyMs).toBe(1200)
    expect(status.rollingWindow.avgCostUsd).toBe(0.003)
    expect(status.circuitBreaker.state).toBe("closed")
  })

  it("buildRuntimeStatus：失败 → degraded + successRate 0", () => {
    const status = buildRuntimeStatus("x.y.z", { success: false, durationMs: 100, costUsd: 0 })
    expect(status.availability).toBe("degraded")
    expect(status.rollingWindow.successRate).toBe(0)
  })
})
