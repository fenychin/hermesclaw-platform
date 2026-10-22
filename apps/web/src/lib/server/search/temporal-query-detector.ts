/**
 * Temporal Query Detector — 时间敏感查询检测器
 *
 * 纯规则引擎，零 LLM 调用，零网络请求，零延迟。
 * 检测用户查询是否涉及需要最新网络信息的话题。
 * 结果作为搜索管线的前置增强信号，与 SearchIntentRouter 正交。
 *
 * 三域归属：Hermes Control Kernel（意图判断层，不做执行）
 *
 * 设计原则：
 * - 两条件同时满足才触发：话题关键词 + 时间词
 * - 单有"美元"不提"今天/最新"不触发（可能只是问定义）
 * - 任何异常 → 返回 { isTemporallySensitive: false }，Fail-Closed
 *
 * Feature flag：无（纯规则，零副作用，始终可用）
 */

// ─── 1. 时间敏感话题关键词（通用业务行业重点）───────────────────────────

const TEMPORAL_TOPIC_PATTERNS: Array<{ category: string; re: RegExp }> = [
  // 费率/货币
  {
    category: "forex",
    re: /费率|exchange\s*rate|forex|外汇|换汇|USD|EUR|CNY|JPY|GBP|AUD|CAD|CHF|HKD|人民币|美元|欧元|日元|英镑|澳元|加元|在岸|离岸|CNH|中间价/i,
  },
  // 关税/贸易壁垒
  {
    category: "tariff",
    re: /关税|tariff|反倾销|anti.?dumping|贸易战|trade\s*war|制裁|sanction|禁运|embargo|反补贴|countervailing|保障措施|safeguard|301\s*条款|232\s*条款/i,
  },
  // 运费/物流（通用业务高频，时效极强）
  {
    category: "freight",
    re: /运费|freight|海运|航运|空运|集装箱|container|港口|port|拥堵|congestion|苏伊士|suez|巴拿马|panama|红海|red\s*sea|绕航|海运费|SCFI|CCFI|波罗的海|BDI|货代|forwarder/i,
  },
  // 股票/商品/金融
  {
    category: "commodity",
    re: /股价|stock\s*price|股市|期货|futures|大宗商品|commodity|黄金|gold|原油|crude\s*oil|铜|copper|锂|lithium|镍|nickel|铝|aluminum|铁矿石|iron\s*ore|天然气|natural\s*gas|布伦特|brent|WTI/i,
  },
  // 政策/法规（时效性强）
  {
    category: "policy",
    re: /(最新|新出|刚出|生效|实施|公布|发布|出台).{0,6}(政策|法规|法律|条例|办法|规定|通知)/,
  },
  {
    category: "policy_en",
    re: /policy|regulation|directive|compliance|legislation|EU\s*DR|CBAM|REACH|RoHS|CE\s*marking|FDA|EPA|USMCA|RCEP|CPTPP/i,
  },
  // 行业新闻/事件
  {
    category: "news",
    re: /(最新|近期|最近|刚刚|breaking).{0,6}(新闻|消息|动态|事件|报道|公告)/,
  },
  {
    category: "news_en",
    re: /breaking|latest|recent|just\s*in/i,
  },
  // 展会（时效敏感 — 展期、参展商、新品发布）
  {
    category: "exhibition",
    re: /展会|exhibition|trade\s*show|expo|广交会|canton\s*fair|CES|IFA|MWC|Hannover\s*Messe|香港展|华交会|义博会|进博会/i,
  },
  // 疫情影响/突发事件
  {
    category: "event",
    re: /疫情|pandemic|地震|earthquake|台风|typhoon|罢工|strike|暴乱|riot|战争|war|冲突|conflict|断供|shortage/i,
  },
  // 竞争对手动态
  {
    category: "competitor",
    re: /竞争对手|competitor|竞品|市占率|market\s*share|出货量|shipment|财报|earnings|营收|revenue|融资|funding/i,
  },
]

// ─── 2. 显式时间触发词 ─────────────────────────────────────────────

const EXPLICIT_TIME_PATTERNS: RegExp[] = [
  // 中文时间词
  /今天|今日|现在|当前|目前|实时|最新|近期|最近|刚刚|刚出/,
  /本周|本月|今年|本季度|上半年|下半年/,
  /这周|这个月|今年内/,
  /近[一二三五六七八九]天|近[一两三]周|近[一两三]个月/,
  // 英文时间词
  /today|now|current|latest|recent|real.?time/i,
  /this\s*(week|month|quarter|year)/i,
  /in\s*(the\s*)?past\s*(day|week|month|year)/i,
  // 年份（明确指向当前/近期年度）
  /202[5-9]年|203[0-9]年/i,
  // 精确到日期的询问
  /(什么时候|何时|几点|何时生效|截止日期|deadline\s*(date)?|due\s*date)/i,
  // 隐含最新意图
  /(现在|当前).{0,4}(多少|什么|怎么|如何)/,
]

// ─── 3. 检测函数 ──────────────────────────────────────────────────

export interface TemporalQueryResult {
  /** 是否识别为需要实时网络信息的时间敏感查询 */
  isTemporallySensitive: boolean
  /** 命中的话题类别列表（用于日志/审计） */
  matchedCategories: string[]
  /** 建议的搜索查询词（可安全传入 multiSearch），当非敏感时为 null */
  suggestedSearchQuery: string | null
}

/**
 * 检测用户查询是否属于时间敏感话题。
 *
 * 触发条件：话题关键词（费率/关税/运费/政策/新闻/展会等）AND 时间词（今天/最新/当前等）
 * 只有话题+时间词同时存在才触发，单有"美元"不提时效不触发。
 *
 * @param text 用户原始查询文本
 * @returns TemporalQueryResult — fail-safe: 任何异常返回 false
 */
export function detectTemporalQuery(text: string): TemporalQueryResult {
  // 空输入 → 不触发
  if (!text || typeof text !== "string" || text.trim().length === 0) {
    return { isTemporallySensitive: false, matchedCategories: [], suggestedSearchQuery: null }
  }

  try {
    // 步骤 1：检测话题关键词
    const matched: string[] = []
    for (const { category, re } of TEMPORAL_TOPIC_PATTERNS) {
      if (re.test(text)) {
        matched.push(category)
      }
    }

    // 无匹配话题 → 不触发
    if (matched.length === 0) {
      return { isTemporallySensitive: false, matchedCategories: [], suggestedSearchQuery: null }
    }

    // 步骤 2：检测时间词
    const hasTimeKeyword = EXPLICIT_TIME_PATTERNS.some((re) => re.test(text))

    if (!hasTimeKeyword) {
      return { isTemporallySensitive: false, matchedCategories: matched, suggestedSearchQuery: null }
    }

    // 步骤 3：两条件齐备 → 触发
    return {
      isTemporallySensitive: true,
      matchedCategories: matched,
      suggestedSearchQuery: text.trim(),
    }
  } catch {
    // 任何异常 → fail-closed，不触发搜索
    return { isTemporallySensitive: false, matchedCategories: [], suggestedSearchQuery: null }
  }
}
