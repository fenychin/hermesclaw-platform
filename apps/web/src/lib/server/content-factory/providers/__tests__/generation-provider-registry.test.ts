// @vitest-environment node
/**
 * 供应商注册表 + env 路由开关单测（P9-1 单测先行）
 *
 * resolveProviderForJobType 路由优先级：
 *   显式 providerId（单任务级覆写）> GENERATION_PROVIDER_{JOBTYPE}（env 开关）>
 *   deterministic-mock（缺省即回滚态——不配任何开关时 M3-B 行为逐字节不变）。
 *
 * 防病根约定：env 配置未知 id 或供应商不支持该 jobType 时 fail-fast 抛错，
 * 绝不静默回退 mock——配置错误必须立即暴露，而不是悄悄产出 mock 产物。
 */
import { afterEach, describe, expect, it } from "vitest"

import { AppException } from "@/lib/server/exceptions"

import {
  DETERMINISTIC_MOCK_PROVIDER_ID,
  GENERATION_JOB_TYPES,
  MOCK_GENERATION_MODEL,
  deterministicMockProvider,
  getGenerationProvider,
  resolveProviderForJobType,
} from "../../generation-provider"

const ENV_KEYS = GENERATION_JOB_TYPES.map(
  (jobType) => `GENERATION_PROVIDER_${jobType.toUpperCase()}`,
)

function catchOf(run: () => unknown): unknown {
  try {
    run()
    return null
  } catch (error) {
    return error
  }
}

describe("generation provider 注册表与 env 路由（P9-1）", () => {
  afterEach(() => {
    for (const key of ENV_KEYS) {
      delete process.env[key]
    }
  })

  it("getGenerationProvider：mock id 正常返回，未知 id → PROVIDER_NOT_FOUND（向后兼容）", () => {
    expect(getGenerationProvider(DETERMINISTIC_MOCK_PROVIDER_ID)).toBe(deterministicMockProvider)

    const error = catchOf(() => getGenerationProvider("unknown-provider"))
    expect(error).toBeInstanceOf(AppException)
    expect((error as AppException).errorCode).toBe("PROVIDER_NOT_FOUND")
    expect((error as AppException).httpStatus).toBe(400)
  })

  it("env 未配置：全部 jobType 回滚态路由到 deterministic-mock", () => {
    for (const jobType of GENERATION_JOB_TYPES) {
      expect(resolveProviderForJobType(jobType)).toBe(deterministicMockProvider)
    }
  })

  it("env 开关生效：image/cover → zhipu-cogview-4，其余仍 mock", () => {
    process.env.GENERATION_PROVIDER_IMAGE = "zhipu-cogview-4"
    process.env.GENERATION_PROVIDER_COVER = "zhipu-cogview-4"

    expect(resolveProviderForJobType("image").name).toBe("zhipu-cogview-4")
    expect(resolveProviderForJobType("cover").name).toBe("zhipu-cogview-4")
    expect(resolveProviderForJobType("voice")).toBe(deterministicMockProvider)
    expect(resolveProviderForJobType("video")).toBe(deterministicMockProvider)
  })

  it("env 开关生效：voice → minimax-t2a，其余仍 mock", () => {
    process.env.GENERATION_PROVIDER_VOICE = "minimax-t2a"

    expect(resolveProviderForJobType("voice").name).toBe("minimax-t2a")
    expect(resolveProviderForJobType("image")).toBe(deterministicMockProvider)
    expect(resolveProviderForJobType("subtitle")).toBe(deterministicMockProvider)
  })

  it("显式 providerId 优先于 env 开关（单任务级覆写）", () => {
    process.env.GENERATION_PROVIDER_IMAGE = "zhipu-cogview-4"

    expect(resolveProviderForJobType("image", DETERMINISTIC_MOCK_PROVIDER_ID)).toBe(
      deterministicMockProvider,
    )
    expect(resolveProviderForJobType("image", "zhipu-cogview-4").name).toBe("zhipu-cogview-4")
  })

  it("env 值为空白字符串视为未配置（回退 mock）", () => {
    process.env.GENERATION_PROVIDER_IMAGE = "   "

    expect(resolveProviderForJobType("image")).toBe(deterministicMockProvider)
  })

  it("env 配置未知 id → PROVIDER_NOT_FOUND（fail-fast，不静默回退 mock）", () => {
    process.env.GENERATION_PROVIDER_IMAGE = "unknown-provider"

    const error = catchOf(() => resolveProviderForJobType("image"))
    expect(error).toBeInstanceOf(AppException)
    expect((error as AppException).errorCode).toBe("PROVIDER_NOT_FOUND")
  })

  it("供应商不支持该 jobType → PROVIDER_UNSUPPORTED_JOB_TYPE（fail-fast）", () => {
    process.env.GENERATION_PROVIDER_VOICE = "zhipu-cogview-4"

    const error = catchOf(() => resolveProviderForJobType("voice"))
    expect(error).toBeInstanceOf(AppException)
    expect((error as AppException).errorCode).toBe("PROVIDER_UNSUPPORTED_JOB_TYPE")
    expect((error as AppException).httpStatus).toBe(400)
  })

  it("mock defaultModels 全 jobType 映射 mock-model-v1（M3-B 落库 model 行为保持不变）", () => {
    for (const jobType of GENERATION_JOB_TYPES) {
      expect(deterministicMockProvider.defaultModels[jobType]).toBe(MOCK_GENERATION_MODEL)
    }
  })
})
