/**
 * Answer Template Resolver —— 行业包回答模板解析器
 *
 * 落地 HermesClaw V3 第 1 批 E 节 + Industry Pack 接口预留。
 * 域：Hermes（控制面）→ Industry Pack（行业文案，本批仅预留接口）。
 *
 * 设计原则（AGENTS §6 行业包隔离）：
 * - Hermes 不硬编码任何行业的回答文案
 * - Industry Pack 可实现 AnswerTemplateResolver 接口注入行业模板
 * - 本批仅提供 NoOp 默认实现（返回 null），保持 Hermes 可独立运行
 *
 * 后续批次可由 industry-pack-loader 注册行业特定的 Resolver，
 * Hermes 通过 resolveAnswerTemplate() 统一调用，不感知具体行业。
 */
import type {
  AnswerTemplateResolver,
  AnswerTemplate,
  ConversationIntent,
  AnswerMode,
} from "@orrix/agent-os/event-contracts"

/**
 * NoOp 默认回答模板解析器。
 *
 * 本批不注入任何行业模板；返回 null 表示使用 Hermes 默认回答策略。
 * 后续批次由 industry-pack-loader 注册行业特定实现后替换。
 */
export const noOpAnswerTemplateResolver: AnswerTemplateResolver = {
  async resolve(): Promise<AnswerTemplate | null> {
    return null
  },
}

/**
 * 当前活跃的回答模板解析器（默认 NoOp）。
 *
 * 后续批次可通过 setAnswerTemplateResolver() 注入行业实现。
 * Hermes 服务层通过 resolveAnswerTemplate() 调用，不直接依赖具体行业。
 */
let activeResolver: AnswerTemplateResolver = noOpAnswerTemplateResolver

/**
 * 注入行业包提供的回答模板解析器。
 *
 * 仅供 industry-pack-loader 在加载行业包时调用；
 * 业务代码不应直接调用此函数。
 */
export function setAnswerTemplateResolver(
  resolver: AnswerTemplateResolver,
): void {
  activeResolver = resolver
}

/**
 * 解析当前请求的回答模板（Hermes 控制面统一入口）。
 *
 * @returns 行业模板（若有）；否则 null，表示使用 Hermes 默认策略
 */
export async function resolveAnswerTemplate(input: {
  industryId?: string
  intent: ConversationIntent
  answerMode: AnswerMode
}): Promise<AnswerTemplate | null> {
  try {
    return await activeResolver.resolve(input)
  } catch {
    // 行业包解析失败不应阻断 Hermes 主流程；降级为默认策略
    return null
  }
}
