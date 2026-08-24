/**
 * RT-504：新行业包接入模拟（finance-pack，design doc docs/pack-runtime-context-design.md §7.6）
 *
 * 目标：验证"创建全新行业包（非外贸）后，无需修改底座代码即可接入"。
 * 底座 = hermes-kernel + industry-pack-sdk（AI Agent OS 底座，行业无关）。
 * 本测试不落盘行业包目录，纯契约 + 通用挂载引擎验证：
 *   1. 契约层 validateManifest 接受 finance-pack（合法行业包）
 *   2. effect 契约 validateRuntimeEffects 接受 finance 的 Runtime effects
 *   3. 通用 mounter 引擎可挂载 finance 的 skill executor + prompt section
 * 挂载引擎按 effect.type 分发而非按行业分发 → 行业无关性成立。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { validateManifest, validateRuntimeEffects } from "../../event-contracts"
import {
  mountPackEffects,
  unmountPackEffects,
  clearDisposerStore,
} from "../pack-runtime-mounter"
import { createPackRuntimeContext, type PackRuntimeContext } from "../../kernel"
import type { PackRuntimeEffect } from "../../event-contracts"

/** finance-pack：完全独立于外贸行业的新行业包（金融分析） */
const financeManifest = {
  manifestVersion: "1.0",
  packId: "finance-pack",
  packVersion: "1.0.0",
  name: "Finance Analytics Pack",
  description: "股票市场分析与波动率仪表板",
  compatibleHermesApi: { min: "1.0.0", max: "9.9.9" },
  compatibleRuntimeApi: { min: "1.0.0", max: "9.9.9" },
  capabilities: [
    { id: "sma-forecast", type: "skill", displayName: "SMA 趋势预测", version: "1.0.0" },
  ],
  runtimeEffects: [
    {
      type: "register-skill-executor",
      skillId: "sma-forecast",
      executor: "./src/handlers/sma-forecast.ts",
      description: "简单移动平均趋势预测",
    },
    {
      type: "register-prompt-section",
      sectionName: "market-context",
      order: 5,
      contentFile: "prompts/market-context.md",
    },
  ],
}

const PACK_ID = "finance-pack"

const makeDeps = {
  loadModule: async (_packId: string, modulePath: string) => ({
    executor: async (input: unknown) => ({ from: modulePath, input }),
  }),
  readFile: async (_packId: string, assetPath: string) => `# content of ${assetPath}`,
}

describe("RT-504：finance-pack 接入无需修改底座", () => {
  let ctx: PackRuntimeContext

  beforeEach(() => {
    ctx = createPackRuntimeContext()
    clearDisposerStore()
  })

  afterEach(() => {
    clearDisposerStore()
  })

  it("契约层接受 finance-pack manifest（非外贸行业包同样合法）", () => {
    const result = validateManifest(financeManifest as any)
    expect(result.valid).toBe(true)
    expect(result.errors).toEqual([])
  })

  it("finance 的 Runtime effects 通过契约校验", () => {
    const errors = validateRuntimeEffects(financeManifest.runtimeEffects as any)
    expect(errors).toEqual([])
  })

  it("通用 mounter 引擎可挂载 finance skill executor + prompt section", async () => {
    const result = await mountPackEffects(
      PACK_ID,
      financeManifest.runtimeEffects as unknown as PackRuntimeEffect[],
      ctx,
      makeDeps,
    )

    expect(ctx.skills.getExecutor("sma-forecast")).toBeDefined()
    expect(ctx.prompts.listSections().map((s) => s.name)).toContain("market-context")

    // disposer 可逆：卸载后从上下文清除
    await unmountPackEffects(PACK_ID, result.disposers, {})
    expect(ctx.skills.getExecutor("sma-forecast")).toBeUndefined()
    expect(ctx.prompts.listSections().map((s) => s.name)).not.toContain(
      "market-context",
    )
  })

  it("挂载按 effect.type 分发（非按行业）：finance 与 foreign-trade 同路径处理", async () => {
    // 仅验证 mounter 对 finance 效果不触发任何行业分支——若引擎内部有任何
    // industry==="foreign-trade" 判断，以下效果不会按类型分发成功。
    const result = await mountPackEffects(
      PACK_ID,
      financeManifest.runtimeEffects as unknown as PackRuntimeEffect[],
      ctx,
      makeDeps,
    )
    expect(result.disposers.length).toBe(2)
    expect(ctx.skills.listExecutors()).toEqual(["sma-forecast"])
    expect(ctx.prompts.listSections().length).toBe(1)
  })
})