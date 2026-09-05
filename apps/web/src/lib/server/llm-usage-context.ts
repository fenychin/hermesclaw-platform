/**
 * LLM 用量上下文（AsyncLocalStorage）
 *
 * —— 用途：把"这次 LLM 调用归属于哪个工作区 / 用户 / 产品端"从调用方
 *    （路由 / 编排层）透传到 llm-provider 的记账点（recordLlmUsage），
 *    避免给每个 provider 函数层层加 context 参数。
 * —— 工作机制：路由入口用 withLlmUsageContext 包裹 LLM 执行段；
 *    流式 / 非流式调用完成时在同一异步链上通过 getLlmUsageContext
 *    取回上下文并落库（ModelUsageRecord）。
 * —— 未设置上下文时仅累计内存统计（原有行为），不落库。
 */
import { AsyncLocalStorage } from "node:async_hooks"

export interface LlmUsageContext {
  /** 工作区（必填才会落库，缺失则仅内存统计） */
  workspaceId?: string
  /** 触发用户；系统编排（cron / 内部 agent）可为空 */
  userId?: string
  /** 产品端：Chat | Research | Agent | ContentFactory | System */
  product?: string
  /** 使用记录描述（如 智能对话 / 研究编排 / 定时任务） */
  sourceLabel?: string
  /**
   * A4 引用键（P1 治理闭环，docs/invite-governance-closure-hardening.md）：
   * 邀约治理归因 —— 有值即写入 ModelUsageRecord.campaignId/bindingId，
   * 供管理员端按邀约账户聚合 token 用量；缺失时靠 (userId, workspaceId) 兜底归因。
   */
  campaignId?: string
  bindingId?: string
}

const storage = new AsyncLocalStorage<LlmUsageContext>()

/**
 * 在指定用量上下文内执行异步函数。
 * 包裹范围应覆盖 LLM 调用（含流式消费），以便流结束时仍能取到上下文。
 */
export function withLlmUsageContext<T>(
  ctx: LlmUsageContext,
  fn: () => T,
): T {
  return storage.run(ctx, fn)
}

/** 读取当前异步链上的用量上下文（无则 undefined）。 */
export function getLlmUsageContext(): LlmUsageContext | undefined {
  return storage.getStore()
}
