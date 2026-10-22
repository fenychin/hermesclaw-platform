import type { ScriptDraft, ScriptProviderInput, StoryboardShot } from "./script-contract"
import { mockPromptCompiler } from "./prompt-compiler"
import type { TemplateSlotKey } from "./template-contract"

/**
 * 脚本提供者契约（Prompt 4 执行正文第 3 条）：输入 Brief/BrandKit/Product
 * （+可选模板合同与参考解析摘要），输出结构化脚本草案（含三镜分镜表）。
 * 接口按可替换设计（P9-1 接 callLlmJson 真实版），MockScriptProvider 必须
 * 确定性（同输入同输出）+ providerVersion 追溯（对齐 mockStrategyProvider）。
 */

export interface ScriptProvider {
  readonly name: string
  readonly providerVersion: string
  generateDraft(input: ScriptProviderInput): ScriptDraft
}

function firstOr(list: Array<string | null | undefined>, fallback: string): string {
  const found = list.find((item) => typeof item === "string" && item.trim().length > 0)
  return found ? found.trim() : fallback
}

/** 合规避让：从输出文本中剔除 avoidTerms（大小写不敏感，确定性；对齐 strategy-provider） */
function sanitizeText(text: string, avoidTerms: string[]): string {
  let out = text
  for (const term of avoidTerms) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    out = out.replace(new RegExp(escaped, "gi"), "")
  }
  return out.replace(/\s{2,}/g, " ").trim()
}

/**
 * 确定性三镜时长拆分：hook(约15%) → demo(主体) → cta(约15%)，余数并入主体，
 * 总时长精确等于 targetDurationSec（满足验收 sum ±10%）；单镜最少 1 秒。
 */
export function splitDurationSec(targetDurationSec: number): [number, number, number] {
  const safe = Math.max(3, Math.floor(targetDurationSec))
  const head = Math.max(1, Math.floor(safe * 0.15))
  const tail = Math.max(1, Math.floor(safe * 0.15))
  return [head, Math.max(1, safe - head - tail), tail]
}

export const mockScriptProvider: ScriptProvider = {
  name: "mock",
  providerVersion: "mock-v1",
  generateDraft(input: ScriptProviderInput): ScriptDraft {
    const avoidTerms = (input.avoidTerms ?? []).filter((term) => term.trim().length > 0)
    const product = input.product.name || "本品"
    const brand = input.brandKit.name || product
    const sellingPoints = (input.product.sellingPoints ?? []).filter((p) => p.trim().length > 0)
    const useCases = (input.product.useCases ?? []).filter((u) => u.trim().length > 0)
    const audience = input.campaign.targetAudience?.trim() || "目标客户"

    const hook = firstOr([input.brief.hook], `${audience}的痛点，${product}一招解决`)
    const keyMessage = firstOr([input.brief.keyMessage, sellingPoints[0]], `${product}核心卖点`)
    const proof = firstOr([input.brief.proof], firstOr(useCases, "真实场景演示"))
    const cta = firstOr([input.brief.cta, input.product.cta], "关注我们，了解更多")

    const [headSec, bodySec, tailSec] = splitDurationSec(input.targetDurationSec)

    // 每镜 generationPrompt 由 Mock Prompt Compiler 按模板合同槽位确定性拼接
    const slots: Partial<Record<TemplateSlotKey, string>> = {
      product_asset: product,
      product_benefit: keyMessage,
      target_audience: audience,
      hook,
      cta,
      brand_voice: input.brandKit.toneOfVoice?.trim() || "专业可信",
      locale: input.language,
      persona: input.campaign.name,
      reference_style: input.reference
        ? `${input.reference.hookType}/${input.reference.narrativeStructure}/${input.reference.ctaPattern}`
        : "",
    }
    const compiled = input.template
      ? mockPromptCompiler.compile({
          template: input.template.contract,
          slots,
          brandKit: input.brandKit,
          product: input.product,
        })
      : null
    const generationPrompt = compiled?.prompt ?? ""

    const storyboard: StoryboardShot[] = [
      {
        shotId: "shot-1",
        sequence: 1,
        durationSec: headSec,
        shotType: "hook",
        productVisibility: "partial",
        visualDescription: `开场钩子：${hook}`,
        dialogue: "",
        caption: hook,
        audioInstruction: "轻快品牌 BGM（需授权），人声清晰",
        generationPrompt,
        safeArea: "vertical_full_bleed",
        assetReferences: [],
        approvalStatus: "pending",
      },
      {
        shotId: "shot-2",
        sequence: 2,
        durationSec: bodySec,
        shotType: "scene_demo",
        productVisibility: "full",
        visualDescription: `场景演示：${proof}`,
        dialogue: keyMessage,
        caption: keyMessage,
        audioInstruction: "人声为主，BGM 低音量",
        generationPrompt,
        safeArea: "vertical_full_bleed",
        assetReferences: [],
        approvalStatus: "pending",
      },
      {
        shotId: "shot-3",
        sequence: 3,
        durationSec: tailSec,
        shotType: "cta",
        productVisibility: "full",
        visualDescription: `行动号召：${cta}`,
        dialogue: "",
        caption: cta,
        audioInstruction: "BGM 收尾渐强",
        generationPrompt,
        safeArea: "vertical_full_bleed",
        assetReferences: [],
        approvalStatus: "pending",
      },
    ]

    const sanitizeShot = (shot: StoryboardShot): StoryboardShot => ({
      ...shot,
      visualDescription: sanitizeText(shot.visualDescription, avoidTerms),
      dialogue: sanitizeText(shot.dialogue, avoidTerms),
      caption: sanitizeText(shot.caption, avoidTerms),
      audioInstruction: sanitizeText(shot.audioInstruction, avoidTerms),
      generationPrompt: sanitizeText(shot.generationPrompt, avoidTerms),
    })

    return {
      title: sanitizeText(`${brand}｜${input.brief.creativeAngle}`, avoidTerms),
      language: input.language,
      voiceover: [hook, keyMessage, cta]
        .map((line) => sanitizeText(line, avoidTerms))
        .join("\n"),
      captions: storyboard.map((shot) => sanitizeText(shot.caption, avoidTerms)),
      publishCopy: sanitizeText(
        `${hook}\n\n${keyMessage}\n\n${proof}\n\n${cta}`,
        avoidTerms,
      ),
      tags: [`#${product.replace(/\s+/g, "")}`, "#出海营销", "#B2B"],
      cta: sanitizeText(cta, avoidTerms),
      targetDurationSec: input.targetDurationSec,
      storyboard: storyboard.map(sanitizeShot),
      providerNote:
        "Mock 确定性生成：三镜结构（钩子/演示/CTA），镜头时长精确合计 targetDurationSec；generationPrompt 由 Mock Prompt Compiler 按模板合同槽位拼接。仅用于打通流程，真实生成走 P9-1 callLlmJson。",
    }
  },
}
