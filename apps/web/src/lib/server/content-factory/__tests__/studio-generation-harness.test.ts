// @vitest-environment node
/**
 * Studio 生成 Harness 单测（模型感知路由 / 参考图角色排序 / 复刻指令 / 热覆盖门控）
 */
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  buildReplicationPrompt,
  DEFAULT_STUDIO_GENERATION_HARNESS,
  hasProviderCredentials,
  orderReferencesForShot,
  REPLICATION_PROMPT_MARKER,
  resolveStudioGenerationHarness,
  resolveStudioModelRoute,
  stripReplicationMarker,
} from "../studio-generation-harness"

const OVERRIDE_KEY = "STUDIO_GENERATION_HARNESS"

afterEach(() => {
  delete process.env[OVERRIDE_KEY]
  delete process.env.OPENAI_API_KEY
  delete process.env.BYTEPLUS_ARK_API_KEY
  delete process.env.ZHIPU_API_KEY
})

describe("resolveStudioModelRoute（目录模型 → Provider）", () => {
  it("gpt-image* → openai-images（价格取目录单源）", () => {
    const route = resolveStudioModelRoute("gpt-image-2-5-flare")
    expect(route?.providerId).toBe("openai-images")
    expect(route?.family).toBe("gpt-image")
    expect(route?.priceUsd).toBe(0.11)
  })

  it("seedance* → byteplus-seedance；cogview*/cogvideox* → 智谱", () => {
    expect(resolveStudioModelRoute("seedance-2-5-edit")?.providerId).toBe("byteplus-seedance")
    expect(resolveStudioModelRoute("seedance-2-5-edit")?.priceUsd).toBe(0.35)
    expect(resolveStudioModelRoute("cogview-4")?.providerId).toBe("zhipu-cogview-4")
    expect(resolveStudioModelRoute("cogvideox-3")?.providerId).toBe("zhipu-cogvideox")
  })

  it("未接入家族（nano-banana 等）返回 null（走 env/mock 链 + fallbackReason）", () => {
    expect(resolveStudioModelRoute("nano-banana-pro")).toBeNull()
    expect(resolveStudioModelRoute("  ")).toBeNull()
    expect(resolveStudioModelRoute(undefined)).toBeNull()
  })

  it("env JSON 热覆盖路由表（版本 +override）", () => {
    process.env[OVERRIDE_KEY] = JSON.stringify({ modelRouting: { "gpt-image": "zhipu-cogview-4" } })
    const harness = resolveStudioGenerationHarness()
    expect(harness.version).toContain("+override")
    expect(resolveStudioModelRoute("gpt-image-2", harness)?.providerId).toBe("zhipu-cogview-4")
  })

  it("env 非法 JSON → 回落默认（告警不抛错）", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    process.env[OVERRIDE_KEY] = "{not-json"
    const harness = resolveStudioGenerationHarness()
    expect(harness.version).toBe(DEFAULT_STUDIO_GENERATION_HARNESS.version)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe("hasProviderCredentials（路由门控）", () => {
  it("按 Provider 读对应凭据变量", () => {
    expect(hasProviderCredentials("openai-images")).toBe(false)
    process.env.OPENAI_API_KEY = "sk-test"
    expect(hasProviderCredentials("openai-images")).toBe(true)

    expect(hasProviderCredentials("byteplus-seedance")).toBe(false)
    process.env.BYTEPLUS_ARK_API_KEY = "ark-test"
    expect(hasProviderCredentials("byteplus-seedance")).toBe(true)

    expect(hasProviderCredentials("zhipu-cogview-4")).toBe(false)
    process.env.ZHIPU_API_KEY = "z-test"
    expect(hasProviderCredentials("zhipu-cogview-4")).toBe(true)
  })

  it("mock / ffmpeg 等无凭据 Provider 恒可用", () => {
    expect(hasProviderCredentials("deterministic-mock")).toBe(true)
    expect(hasProviderCredentials("ffmpeg-compose")).toBe(true)
  })
})

describe("orderReferencesForShot（逐镜头角色排序）", () => {
  const ctx = { cover: "cover-1", products: ["p1", "p2"], avatar: "avatar-1" }

  it("talking_head：头像优先（人物镜头保真）", () => {
    const { ids, roles } = orderReferencesForShot(
      DEFAULT_STUDIO_GENERATION_HARNESS.referenceStrategy.orderByShotType.talking_head,
      ctx,
      5,
    )
    expect(ids).toEqual(["avatar-1", "cover-1", "p1", "p2"])
    expect(roles).toEqual(["avatar", "cover", "product", "product"])
  })

  it("product_closeup：不带头像（产品镜头纯产品）", () => {
    const { ids, roles } = orderReferencesForShot(
      DEFAULT_STUDIO_GENERATION_HARNESS.referenceStrategy.orderByShotType.product_closeup,
      ctx,
      5,
    )
    expect(ids).toEqual(["cover-1", "p1", "p2"])
    expect(roles).toEqual(["cover", "product", "product"])
  })

  it("去重保序 + cap 截断（先保高优角色）", () => {
    const { ids } = orderReferencesForShot(["cover", "product", "avatar"], ctx, 3)
    expect(ids).toEqual(["cover-1", "p1", "p2"])
    const deduped = orderReferencesForShot(["cover", "product"], { cover: "p1", products: ["p1", "p2"] }, 5)
    expect(deduped.ids).toEqual(["p1", "p2"])
  })

  it("空素材全跳过", () => {
    const { ids } = orderReferencesForShot(["cover", "product", "avatar"], {}, 5)
    expect(ids).toEqual([])
  })
})

describe("buildReplicationPrompt（角色索引化复刻指令）", () => {
  const directive = DEFAULT_STUDIO_GENERATION_HARNESS.replication.directive

  it("封面+产品+头像：占位符按实际索引展开", () => {
    const prompt = buildReplicationPrompt({
      directive,
      roles: ["cover", "product", "product", "avatar"],
      productName: "LE200 便携咖啡机",
      aspectRatio: "1:1",
      shotDescription: "产品特写镜头：主图英雄位",
    })
    expect(prompt).toContain("构图母版（第1张参考图）")
    expect(prompt).toContain("产品参考图（第2-3张）")
    expect(prompt).toContain("人物参考图（第4张）")
    expect(prompt).toContain("产品：LE200 便携咖啡机")
    expect(prompt).toContain("画面比例：1:1")
    expect(prompt).toContain("镜头要求：产品特写镜头：主图英雄位")
  })

  it("无头像角色：avatarLine 展开为空", () => {
    const prompt = buildReplicationPrompt({
      directive,
      roles: ["cover", "product"],
      productName: "X",
      aspectRatio: null,
      shotDescription: "镜头",
    })
    expect(prompt).not.toContain("人物参考图")
    expect(prompt).not.toContain("画面比例")
  })

  it("无封面（病毒改编/产品链接）：退化为产品主体指令", () => {
    const prompt = buildReplicationPrompt({
      directive,
      roles: ["product", "product"],
      productName: "X",
      aspectRatio: "9:16",
      shotDescription: "镜头",
    })
    expect(prompt).toContain("唯一产品真相源")
    expect(prompt).not.toContain("构图母版")
  })
})

describe("复刻标记幂等", () => {
  it("stripReplicationMarker 剥离标记与紧随换行", () => {
    const wrapped = `${REPLICATION_PROMPT_MARKER}\n复刻指令正文\n镜头要求：X`
    expect(stripReplicationMarker(wrapped)).toBe("复刻指令正文\n镜头要求：X")
    expect(stripReplicationMarker("普通 prompt")).toBe("普通 prompt")
  })
})
