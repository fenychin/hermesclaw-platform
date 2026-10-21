import {
  TEMPLATE_SLOT_KEYS,
  type TemplateContract,
  type TemplateSlotKey,
} from "./template-contract"

/**
 * Prompt Compiler 契约（Prompt 4 注入 3）：仅定义接口 + Mock（确定性拼接），
 * 签名 compile(TemplateContract, slots, BrandKit, Product) → compiledPrompt。
 * P9-1 接 callLlmJson 真实版；Mock 必须同输入同输出（测试可重复），
 * 不调用任何网络/模型。
 */

export interface PromptCompilerInput {
  template: TemplateContract
  /** 九字段槽位值（key → 填充值；空白值按缺失处理） */
  slots: Partial<Record<TemplateSlotKey, string>>
  brandKit: { name: string; toneOfVoice?: string | null; languageRules?: string[] }
  product: { name: string; sellingPoints?: string[]; cta?: string | null }
}

export interface CompiledPrompt {
  prompt: string
  /** 负向提示：固定防复刻基线（template.policy.copyright.noReferenceReplication 强制 true） */
  negativePrompt: string
  /** requiredSlots 中未填充的槽位（报告制，不阻塞编译；上层决定是否拦截） */
  missingRequiredSlots: TemplateSlotKey[]
  compilerVersion: string
}

export interface PromptCompiler {
  readonly name: string
  readonly compilerVersion: string
  compile(input: PromptCompilerInput): CompiledPrompt
}

/** 防复刻负向提示基线（M3-B GenerationJob 快照与 Receipt 复用同一单源） */
export const NEGATIVE_PROMPT_BASE =
  "不复刻任何参考内容的画面、人物、品牌标识或音乐；不出现绝对化用语与未经授权的第三方素材。"

function notEmpty(line: string | null): line is string {
  return line !== null
}

export const mockPromptCompiler: PromptCompiler = {
  name: "mock",
  compilerVersion: "mock-v1",
  compile(input: PromptCompilerInput): CompiledPrompt {
    const missingRequiredSlots = input.template.requiredSlots
      .map((slot) => slot.key)
      .filter((key) => !(input.slots[key] ?? "").trim())

    const slotLines = TEMPLATE_SLOT_KEYS.map((key) => {
      const value = (input.slots[key] ?? "").trim()
      return value ? `${key}: ${value}` : null
    }).filter(notEmpty)

    const brandLines = [
      `brand: ${input.brandKit.name}`,
      input.brandKit.toneOfVoice?.trim()
        ? `tone_of_voice: ${input.brandKit.toneOfVoice.trim()}`
        : null,
      ...(input.brandKit.languageRules ?? [])
        .map((rule) => rule.trim())
        .filter((rule) => rule.length > 0)
        .map((rule) => `language_rule: ${rule}`),
    ].filter(notEmpty)

    const productLines = [
      `product: ${input.product.name}`,
      ...(input.product.sellingPoints ?? [])
        .filter((point) => point.trim().length > 0)
        .map((point) => `selling_point: ${point.trim()}`),
      input.product.cta?.trim() ? `cta: ${input.product.cta.trim()}` : null,
    ].filter(notEmpty)

    const outputLines = [
      `deliverables: ${input.template.outputContract.deliverables.join(", ")}`,
      input.template.outputContract.resolution
        ? `resolution: ${input.template.outputContract.resolution}`
        : null,
      input.template.outputContract.subtitle
        ? `subtitle: ${input.template.outputContract.subtitle}`
        : null,
    ].filter(notEmpty)

    const prompt = [
      "[content-factory prompt v1]",
      ...slotLines,
      ...brandLines,
      ...productLines,
      ...outputLines,
    ].join("\n")

    return {
      prompt,
      negativePrompt: NEGATIVE_PROMPT_BASE,
      missingRequiredSlots,
      compilerVersion: "mock-v1",
    }
  },
}
