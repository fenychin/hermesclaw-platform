/**
 * 营销工作室 · 生成 Harness（动态工程控制层）
 *
 * 职责：把「模型路由 / 参考图策略 / 复刻指令 / 降级门控」从散落的硬编码
 * 收拢为一个版本化治理对象（对齐 §3.5 DEFAULT_CANARY_THRESHOLDS 单源范式）：
 * - modelRouting：Command Bar 所选目录模型（providerOptions.model）按前缀路由到
 *   真实 Provider（gpt-image* → openai-images；seedance* → byteplus-seedance；
 *   cogview* / cogvideox* → 智谱）。价格以 lib/studio-models 目录为唯一真源。
 * - referenceStrategy：每镜头类型的参考图角色排序（talking_head 头像优先；
 *   product_closeup / detail 不带头像——人物镜头与产品镜头的保真度各自最优）。
 * - replication.directive：100% 复刻指令模板（角色索引由 builder 按实际数量展开）。
 * - gates：路由目标 Provider 凭据缺失时的降级策略（dev 无 key 回落 env/mock 链，
 *   快照与审计留 fallbackReason，不静默）。
 *
 * 动态控制面：STUDIO_GENERATION_HARNESS 环境变量注入 JSON 覆盖任意字段
 * （运维不重新部署即可切路由/调策略），生效版本写入 GenerationJob.inputSnapshot。
 */
import { findStudioImageModel, findStudioVideoModel } from "./shared/studio-models"

export const STUDIO_GENERATION_HARNESS_VERSION = "studio-harness-v1"

/** 参考图角色：封面（构图母版）/ 产品图（替换主体）/ 头像（人物形象） */
export type StudioReferenceRole = "cover" | "product" | "avatar"

export interface StudioGenerationHarness {
  version: string
  /** 目录模型 id 前缀 → Provider id（前缀匹配，最长前缀优先） */
  modelRouting: Record<string, string>
  referenceStrategy: {
    maxProductImages: number
    maxReferencesPerShot: number
    defaultOrder: StudioReferenceRole[]
    orderByShotType: Record<string, StudioReferenceRole[]>
  }
  replication: {
    /** 复刻指令模板；{coverRange}/{productRange}/{avatarLine} 占位符由 builder 展开 */
    directive: string
  }
  gates: {
    /** 路由目标 Provider 凭据缺失时回落 env/mock 链（dev 友好），快照留 fallbackReason */
    fallbackOnMissingCredentials: boolean
  }
}

export const DEFAULT_STUDIO_GENERATION_HARNESS: StudioGenerationHarness = {
  version: STUDIO_GENERATION_HARNESS_VERSION,
  modelRouting: {
    "gpt-image": "openai-images",
    seedance: "byteplus-seedance",
    cogview: "zhipu-cogview-4",
    cogvideox: "zhipu-cogvideox",
  },
  referenceStrategy: {
    maxProductImages: 2,
    maxReferencesPerShot: 5,
    defaultOrder: ["cover", "product", "avatar"],
    orderByShotType: {
      talking_head: ["avatar", "cover", "product"],
      product_closeup: ["cover", "product"],
      detail: ["cover", "product"],
      hook: ["cover", "product", "avatar"],
      scene_demo: ["cover", "product", "avatar"],
      cta: ["cover", "product", "avatar"],
    },
  },
  replication: {
    directive:
      "严格复刻构图母版（{coverRange}参考图）的构图、版式、光线、色调与镜头语言，100%还原其布局结构；" +
      "画面中的产品主体替换为产品参考图（{productRange}）中的产品，外观、材质、颜色与比例100%一致，禁止改变产品形态；" +
      "{avatarLine}除主体替换外，背景、文字排版与装饰元素保持与构图母版一致。",
  },
  gates: {
    fallbackOnMissingCredentials: true,
  },
}

const HARNESS_ENV_KEY = "STUDIO_GENERATION_HARNESS"

/** 解析当前生效 Harness：默认值 + env JSON 热覆盖（非法 JSON 告警回落默认） */
export function resolveStudioGenerationHarness(): StudioGenerationHarness {
  const raw = process.env[HARNESS_ENV_KEY]?.trim()
  if (!raw) return DEFAULT_STUDIO_GENERATION_HARNESS
  try {
    const parsed = JSON.parse(raw) as Partial<StudioGenerationHarness>
    return {
      ...DEFAULT_STUDIO_GENERATION_HARNESS,
      ...parsed,
      modelRouting: { ...DEFAULT_STUDIO_GENERATION_HARNESS.modelRouting, ...parsed.modelRouting },
      referenceStrategy: {
        ...DEFAULT_STUDIO_GENERATION_HARNESS.referenceStrategy,
        ...parsed.referenceStrategy,
        orderByShotType: {
          ...DEFAULT_STUDIO_GENERATION_HARNESS.referenceStrategy.orderByShotType,
          ...parsed.referenceStrategy?.orderByShotType,
        },
      },
      replication: { ...DEFAULT_STUDIO_GENERATION_HARNESS.replication, ...parsed.replication },
      gates: { ...DEFAULT_STUDIO_GENERATION_HARNESS.gates, ...parsed.gates },
      version: `${STUDIO_GENERATION_HARNESS_VERSION}+override`,
    }
  } catch (error) {
    console.warn(
      `[studio-generation-harness] ${HARNESS_ENV_KEY} JSON 解析失败，回落默认：${error instanceof Error ? error.message : String(error)}`,
    )
    return DEFAULT_STUDIO_GENERATION_HARNESS
  }
}

export interface StudioModelRoute {
  providerId: string
  /** 命中的目录前缀（如 gpt-image / seedance） */
  family: string
  /** 目录官方指导价（USD，未知名 null）——estimateCost 单源 */
  priceUsd: number | null
}

/** 目录模型 id → Provider 路由（最长前缀优先；未知名返回 null 走 env/mock 链） */
export function resolveStudioModelRoute(
  modelId: string | null | undefined,
  harness: StudioGenerationHarness = resolveStudioGenerationHarness(),
): StudioModelRoute | null {
  const id = typeof modelId === "string" ? modelId.trim() : ""
  if (!id) return null
  const prefix = Object.keys(harness.modelRouting)
    .filter((key) => id.startsWith(key))
    .sort((a, b) => b.length - a.length)[0]
  if (!prefix) return null
  const priceUsd =
    findStudioImageModel(id)?.officialPriceUsd ?? findStudioVideoModel(id)?.officialPriceUsd ?? null
  return { providerId: harness.modelRouting[prefix], family: prefix, priceUsd }
}

/** Provider 凭据可用性（路由门控用；仅读 env，无网络请求） */
export function hasProviderCredentials(providerId: string): boolean {
  switch (providerId) {
    case "openai-images":
      return Boolean(process.env.OPENAI_API_KEY?.trim())
    case "byteplus-seedance":
      return Boolean(process.env.BYTEPLUS_ARK_API_KEY?.trim())
    case "zhipu-cogview-4":
    case "zhipu-cogvideox":
    case "zhipu-smart-caption":
      return Boolean(process.env.ZHIPU_API_KEY?.trim())
    case "minimax-t2a":
      return Boolean(process.env.MINIMAX_API_KEY?.trim())
    default:
      return true
  }
}

// ─── 参考图角色排序 ─────────────────────────────────────────────

/** 按角色序展开为 assetId 有序表（角色与 id 平行数组，去重保序 + cap 截断） */
export function orderReferencesForShot(
  roleOrder: readonly StudioReferenceRole[],
  ctx: { cover?: string | null; products?: string[]; avatar?: string | null },
  cap: number,
): { ids: string[]; roles: StudioReferenceRole[] } {
  const ids: string[] = []
  const roles: StudioReferenceRole[] = []
  const push = (role: StudioReferenceRole, candidates: Array<string | null | undefined>) => {
    for (const candidate of candidates) {
      if (typeof candidate !== "string" || candidate.trim().length === 0) continue
      if (ids.includes(candidate)) continue
      if (ids.length >= Math.max(1, cap)) return
      ids.push(candidate)
      roles.push(role)
    }
  }
  for (const role of roleOrder) {
    if (role === "cover") push("cover", [ctx.cover ?? null])
    else if (role === "product") push("product", ctx.products ?? [])
    else if (role === "avatar") push("avatar", [ctx.avatar ?? null])
  }
  return { ids, roles }
}

/** 连续同角色区间的人类可读索引（[1]→"第1张"；[2,3]→"第2-3张"） */
function roleRange(roles: StudioReferenceRole[], role: StudioReferenceRole): string | null {
  const indexes = roles.map((item, index) => (item === role ? index + 1 : 0)).filter((n) => n > 0)
  if (indexes.length === 0) return null
  return indexes.length === 1 ? `第${indexes[0]}张` : `第${indexes[0]}-${indexes[indexes.length - 1]}张`
}

/** 复刻指令标记（prompt 幂等重写用） */
export const REPLICATION_PROMPT_MARKER = "[复刻指令]"

/**
 * 100% 复刻 prompt 组装：角色索引化复刻指令 + 产品名 + 画面比例 + 镜头要求。
 * roles 与参考图 assetId 一一对应（orderReferencesForShot 产出）。
 * 无封面角色（病毒改编/产品链接链路）时退化为产品主体指令。
 */
export function buildReplicationPrompt(params: {
  directive: string
  roles: StudioReferenceRole[]
  productName: string
  aspectRatio?: string | null
  shotDescription: string
}): string {
  const coverRange = roleRange(params.roles, "cover")
  const productRange = roleRange(params.roles, "product")
  const avatarRange = roleRange(params.roles, "avatar")

  let directive: string
  if (coverRange && productRange) {
    directive = params.directive
      .replace("{coverRange}", coverRange)
      .replace("{productRange}", productRange)
      .replace(
        "{avatarLine}",
        avatarRange ? `人物形象与面部使用人物参考图（第${avatarRange.slice(1)}），保持人物一致性；` : "",
      )
  } else if (productRange) {
    directive = `以产品参考图（${productRange}）为画面主体的唯一产品真相源，外观、材质、颜色与比例100%一致，禁止改变产品形态；画面围绕该产品构建。`
  } else {
    directive = ""
  }

  const parts = [
    directive,
    `产品：${params.productName}`,
    params.aspectRatio ? `画面比例：${params.aspectRatio}` : null,
    `镜头要求：${params.shotDescription}`,
  ]
  return parts.filter((item): item is string => item !== null && item.length > 0).join("\n")
}

/** 剥离旧复刻标记（幂等重写：同一脚本反复编排不叠加指令） */
export function stripReplicationMarker(prompt: string): string {
  if (!prompt.startsWith(REPLICATION_PROMPT_MARKER)) return prompt
  return prompt.slice(REPLICATION_PROMPT_MARKER.length).replace(/^\n+/, "")
}
