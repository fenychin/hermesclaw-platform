/**
 * SIMULATED 固定产物（Deterministic Mock，ADR-001 D6 / Prompt 0 §0.4 显式标注）：
 *   - 仅用于开发环境保证编排链路端到端可跑通，回执一律携带 simulated=true
 *   - 输入相同则输出完全相同（不含时间戳/随机数），可安全用于测试断言
 *   - 真实产物由 OpenClaw FFmpeg/STT/多模态 LLM 产出（CC-12，后续 Prompt 接入服务端编排）
 */
import type { DeconstructResult } from "@/lib/server/growth/pack-contract-types"

export function buildSimulatedDeconstruct(sourceUrl: string): DeconstructResult {
  const seed = sourceUrl.length
  return {
    hookTypes: ["反常识开场", "数据冲击", "场景切入"],
    shotRhythm: [2, 3, 4, 3, 2].map((n) => n + (seed % 3)),
    subtitleStyle: "大字居中+关键词高亮",
    bgmEmotion: "轻快节奏",
    ctaPattern: "评论区置顶+主页链接",
    coverElements: ["产品特写", "利益点大字", "对比箭头"],
    transcript: [
      { start: 0, end: 2, text: "钩子：把最常见的误区抛出来" },
      { start: 2, end: 5, text: "痛点场景：用户真实困扰" },
      { start: 5, end: 9, text: "产品方案：一图看懂用法" },
      { start: 9, end: 12, text: "证据：前后对比与数据" },
      { start: 12, end: 15, text: "CTA：点击评论区了解同款" },
    ],
  }
}
