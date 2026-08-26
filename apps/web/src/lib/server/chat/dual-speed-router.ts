/**
 * 双速路由判定器（B 阶段：规则引擎，零 LLM，零 I/O，0ms 判定）
 *
 * 职责：
 * 1. L1 显式触发：用户主动开启「深度模式」→ slow lane
 * 2. L2 强信号自动检测：命中关键词（规则判定，0ms）→ 检测结果返回，但自动触发
 *    由调用方根据 feature flag 决定是否放量（B 阶段默认关闭，E 阶段达标后开启）
 * 3. 默认：fast lane（现有直答链路，代码路径完全不动）
 *
 * 设计原则（对齐接线分析 §11.2）：
 * - 默认快道：误判成本不对称 —— 快道误入慢道 = 所有问题变慢，慢道误入快道 = 质量损失但用户可手动升档
 * - 路由判定必须 0ms（规则，非 LLM），禁止在路由层引入延迟
 * - L2 由调用方 gating，不在此函数内做最终 lane 决策
 */

/** 双速路由判定结果 */
export interface DualSpeedDecision {
  /** 最终 lane：fast 走现有直答，slow 走慢道（当前阶段透传直答，C 阶段接知识检索） */
  lane: "fast" | "slow"
  /** 触发来源 */
  source: "default" | "l1_explicit" | "l2_keyword"
  /** L2 强信号是否命中（供调用方按 flag 放量） */
  l2Hit: boolean
  /** L2 命中时匹配的关键词（审计用） */
  l2MatchedKeywords: string[]
  /** 判定耗时 μs（0ms 级，非零仅用于验证） */
  decisionUs: number
}

// L2 强信号关键词集合（接线分析 §11.2 定义）
// 命中「研究/报告/计划/知识库」类关键词且 KB 资产达标时，可自动触发慢道
const L2_KEYWORDS = [
  "研究", "报告", "分析报告", "深度分析", "调研",
  "计划", "规划", "方案", "策略", "蓝图",
  "知识库", "文档", "证据", "引用", "来源",
  "review", "research", "report", "analysis", "deep dive",
  "audit", "assessment", "evaluation", "recommendation",
]

/**
 * E 阶段：L2 自动触发是否放量。
 * 读取环境变量 SLOW_LANE_L2_AUTO_ENABLED，默认关闭。
 * 只有在部署前通过评估门禁（编造引用=0）后才设为 "true"。
 */
export function isL2AutoEnabled(): boolean {
  return process.env.SLOW_LANE_L2_AUTO_ENABLED === "true"
}

/**
 * 双速路由判定（纯规则，0ms）。
 *
 * @param userQuery - 用户最后一条消息内容
 * @param frontendPrimary - 前端透传的 mode 标识（"deep_mode" = L1 显式触发）
 * @param l2AutoEnabled - L2 强信号自动触发是否放量。
 *   默认读取环境变量 SLOW_LANE_L2_AUTO_ENABLED（E 阶段放量后设为 "true"），
 *   显式传 false 可强制关闭（用于测试/灰度）。
 * @returns DualSpeedDecision
 */
export function routeDualSpeed(
  userQuery: string,
  frontendPrimary?: string,
  l2AutoEnabled = isL2AutoEnabled(),
): DualSpeedDecision {
  const t0 = process.hrtime.bigint()

  // L1 显式触发：用户主动开启知识增强（UI 按钮，透传 frontendPrimary="deep_mode"）
  if (frontendPrimary === "deep_mode") {
    return {
      lane: "slow",
      source: "l1_explicit",
      l2Hit: false,
      l2MatchedKeywords: [],
      decisionUs: Number(process.hrtime.bigint() - t0) / 1000,
    }
  }

  // L2 强信号自动检测（规则匹配，0ms）
  const lowerQuery = userQuery.toLowerCase()
  const matchedKeywords = L2_KEYWORDS.filter((kw) =>
    lowerQuery.includes(kw.toLowerCase()),
  )
  const l2Hit = matchedKeywords.length > 0

  // L2 命中但自动触发未放量 → 仍走快道，但记录 l2Hit 供审计
  if (l2Hit && l2AutoEnabled) {
    return {
      lane: "slow",
      source: "l2_keyword",
      l2Hit: true,
      l2MatchedKeywords: matchedKeywords,
      decisionUs: Number(process.hrtime.bigint() - t0) / 1000,
    }
  }

  // 默认快道
  return {
    lane: "fast",
    source: l2Hit ? "l2_keyword" : "default",
    l2Hit,
    l2MatchedKeywords: matchedKeywords,
    decisionUs: Number(process.hrtime.bigint() - t0) / 1000,
  }
}