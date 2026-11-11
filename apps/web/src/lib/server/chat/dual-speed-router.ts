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

// ═══════════════════════════════════════════════════════════════════
// 对话预检（2026-11-08 简单问题快路径）
// ═══════════════════════════════════════════════════════════════════
// 问题根因：旧链路对所有请求无差别执行「外部联网检索 → MCP 工具发现 →
// 能力目录装配 → 项目上下文 → 记忆召回」，其中最慢的两项（联网搜索 3-15s、
// MCP 发现上限 3.5s）都在首个 SSE 帧之前同步执行。用户问「你好」也要等完整
// 预处理 + 推理模型思考，体感极慢。
//
// 预检只做纯规则判定（0ms / 零 I/O），把请求分为：
//   - simple：无工具、无检索、无挂载能力的日常问答 → 跳过联网/MCP/能力目录
//   - task：需要技能/连接器/交付物 → 保留能力目录与工具注入
//   - research：显式深度研究/搜索 → 保留慢道与检索
// 宁可少检索不可乱检索：业务名词（报价/汇率/政策）本身不再触发联网，
// 必须出现显式搜索动词或「时间词 + 时效话题」组合才检索。

export interface ChatPreflightSignals {
  /** 简单问答：跳过外部检索、MCP 发现与能力目录装配（仍保留项目上下文/记忆） */
  simple: boolean
  /** 需要外部联网检索（显式搜索意图 / URL / 时间敏感话题） */
  needsWebSearch: boolean
  /** 需要深度研究（显式模式或关键词） */
  needsDeepResearch: boolean
  /** 需要技能/连接器能力目录与工具注入 */
  needsCapabilityCatalog: boolean
  /** 需要 MCP Server 工具发现（未命中时只用缓存，不阻塞首帧） */
  needsMcp: boolean
  /** 需要记忆召回（始终 true，保持跨会话续接；保留字段便于后续按场景裁剪） */
  needsMemory: boolean
  /**
   * 需要配置体检（PR-1，2026-11-11）。
   *
   * 命中时强制关闭简单问答快路径（simple=false），否则 `disableTools`
   * 会把 config_doctor 工具一起关掉——那样「连不上」这类最短、最真实的
   * 求助就不会得到任何诊断。
   */
  needsConfigDoctor: boolean
  /** 判定理由（写入结构化日志，便于回查为什么快/慢） */
  reason: string
}

export interface ChatPreflightContext {
  frontendPrimary?: string
  agentId?: string
  mountedSkillIds?: string[]
  selectedConnectorIds?: string[]
  hasImages?: boolean
  liveBrowserSessionId?: string
  projectId?: string
}

/** 显式搜索动词：只有用户明确要求「去查/搜索/上网」才触发联网 */
const EXPLICIT_SEARCH_RE =
  /搜索|搜一下|搜一搜|搜下|搜一次|帮我搜|查一下|帮我查|查查|查下|查一遍|查一次|再查|查找|检索|联网|上网|google|web\s*search|search\s+(for|the|online)|look\s*up|browse\s+the\s+web/i

/** 时效话题（必须与时间词同现才检索，避免「报价」「汇率」单独触发） */
const TIMELY_TOPIC_RE =
  /新闻|消息|动态|行情|价格|报价|汇率|关税|运费|政策|法规|制裁|展会|发布|上市|财报|股价|天气|赛事|news|price|rate|tariff|market|stock|weather|release/i

/** 显式时间词（与时效话题组合使用） */
const TIME_WORD_RE =
  /今天|今日|现在|当前|目前|实时|最新|近期|最近|刚刚|本周|本月|今年|本季度|today|now|current|latest|recent|real.?time|this\s+(week|month|quarter|year)/i

/** 任务型意图：需要能力目录/工具（技能、连接器、交付物、代码等） */
const TASK_INTENT_RE =
  /帮我|请帮|生成|写一|写个|写封|撰写|做一|做个|创建|实现|开发|分析|对比|比较|总结|归纳|翻译|润色|改写|报价|方案|报告|计划|表格|PPT|幻灯片|HTML|网页|代码|脚本|技能|插件|连接器|发送|邮件|安装|卸载|调用|查询|统计|整理|研究|调研|爬取|抓取|监控|自动化/i

/** MCP 显式意图（其余请求只用已缓存清单，不在首帧前现场发现） */
const MCP_EXPLICIT_RE = /mcp|模型上下文协议|model\s+context\s+protocol|服务器工具/i

/**
 * 能力不可用语义（PR-1 配置医生的触发词表）。
 *
 * 刻意保持**窄口径**：只收「某能力坏了/用不了」的明确表述，
 * 不收泛化的「不行/有问题/呢」，避免把闲聊打进工具路径、牺牲既有 TTFT 收益。
 */
const CAPABILITY_TROUBLE_RE =
  /连不上|连不了|连接失败|连接不上|用不了|用不成|不生效|没生效|未生效|没反应|没有反应|调用不了|调不出来|调不出|装不上|安装失败|一直转圈|一直失败|权限被拒|被拒绝|未配置|没有配置|不工作/i

/** 显式配置体检意图（用户直接要求诊断/检查配置） */
const CONFIG_DOCTOR_EXPLICIT_RE = /配置体检|诊断配置|检查配置|查一下配置|查配置|配置检查|帮我诊断|体检一下/i

/**
 * 构建对话预检信号（纯函数，0ms，零 I/O）。
 *
 * @param userQuery 最后一条用户消息文本
 * @param ctx 前端模式 / 挂载能力 / 多模态 / 项目等上下文信号
 */
export function buildChatPreflight(
  userQuery: string,
  ctx: ChatPreflightContext = {},
): ChatPreflightSignals {
  const query = (userQuery ?? "").trim()
  const hasUrl = /https?:\/\/\S+/i.test(query)
  const deepResearch =
    ctx.frontendPrimary === "deep_research" ||
    /深度研究|深入研究|全面调研|详细调研|调研一下|deep\s*research/i.test(query)
  const searchMode = ctx.frontendPrimary === "search"
  // 深度模式（L1 显式开启知识增强）：即使输入很短也不能走简单问答快路径，
  // 否则会跳过能力目录/工具，与用户主动升档的预期不符。
  const explicitDeepMode = ctx.frontendPrimary === "deep_mode"
  const explicitSearch = EXPLICIT_SEARCH_RE.test(query)
  const temporalTopic = TIMELY_TOPIC_RE.test(query) && TIME_WORD_RE.test(query)
  // 深度研究本身就是「检索 + 综合」链路，needsWebSearch 必须为 true；
  // 简化成 !deepResearch 会让埋点/审计误以为深研不检索。
  const needsWebSearch =
    deepResearch || searchMode || explicitSearch || hasUrl || temporalTopic

  const hasMountedSkills = (ctx.mountedSkillIds?.length ?? 0) > 0
  const hasSelectedConnectors = (ctx.selectedConnectorIds?.length ?? 0) > 0
  const hasSlashCommand = /^\s*\/[a-zA-Z0-9_-]+/.test(query)
  const hasAgent = Boolean(ctx.agentId)
  const hasImages = Boolean(ctx.hasImages)
  const hasBrowser = Boolean(ctx.liveBrowserSessionId)
  const taskIntent = TASK_INTENT_RE.test(query)
  const longQuery = query.length >= 120

  const needsMcp = MCP_EXPLICIT_RE.test(query)

  // PR-1 配置体检触发：能力不可用语义 或 显式体检要求
  const needsConfigDoctor =
    CAPABILITY_TROUBLE_RE.test(query) || CONFIG_DOCTOR_EXPLICIT_RE.test(query)

  const needsCapabilityCatalog =
    hasMountedSkills ||
    hasSelectedConnectors ||
    hasSlashCommand ||
    hasAgent ||
    hasImages ||
    hasBrowser ||
    taskIntent ||
    deepResearch ||
    explicitDeepMode

  const simple =
    !needsWebSearch &&
    !deepResearch &&
    !explicitDeepMode &&
    !needsCapabilityCatalog &&
    !needsMcp &&
    !needsConfigDoctor &&
    !longQuery &&
    query.length > 0

  const reasonParts: string[] = []
  if (deepResearch) reasonParts.push("深研模式")
  else if (searchMode) reasonParts.push("搜索模式")
  else if (explicitSearch) reasonParts.push("显式搜索动词")
  else if (hasUrl) reasonParts.push("含URL")
  else if (temporalTopic) reasonParts.push("时效话题+时间词")
  if (needsCapabilityCatalog) {
    if (hasMountedSkills) reasonParts.push("显式挂载技能")
    else if (hasSelectedConnectors) reasonParts.push("选中连接器")
    else if (hasSlashCommand) reasonParts.push("斜杠命令")
    else if (hasAgent) reasonParts.push("指定智能体")
    else if (hasImages) reasonParts.push("含图片")
    else if (hasBrowser) reasonParts.push("动态浏览器")
    else if (taskIntent) reasonParts.push("任务型意图")
  }
  if (needsMcp) reasonParts.push("显式MCP意图")
  if (needsConfigDoctor) reasonParts.push("能力不可用/配置体检")
  if (longQuery) reasonParts.push("长请求")

  return {
    simple,
    needsWebSearch,
    needsDeepResearch: deepResearch,
    needsCapabilityCatalog,
    needsMcp,
    needsMemory: true,
    needsConfigDoctor,
    reason: reasonParts.length > 0 ? reasonParts.join(" · ") : "日常问答（快路径）",
  }
}