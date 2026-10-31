/**
 * 香港企业「4+X 数字员工」深度定制诊断问卷 —— 题库
 *
 * 结构：5 大模块（营销/销售/客服/运营/X治理）× 8 题 = 40 题（深度立项模式）
 * ⚡8分钟首访破冰模式收录 core=true 的 15 道核心题（每模块 3 道）
 * 每题附「金牌销售现场追问金句 & 抗拒点拆解」提词胶囊（仅销售端展示，导出自动隐藏）
 *
 * 文案红线：所有选项文案面向客户展示，100% 业务语言 —— 禁止出现内部系统术语、
 * 架构词汇与英文技术词（如 Canary / Read-Only / Draft / Opt-out / API 端点名），
 * 合规法律术语（PDPO）与香港本地品牌（PayMe / FPS）除外。
 */

import type { ModuleId, SurveyQuestion } from "./types";

export interface ModuleDefinition {
  id: ModuleId;
  title: string;
  subtitle: string;
  /** 模块附加数值输入（渲染于模块题尾） */
  guardrail?: {
    key: "dailyContentBudgetCapHKD" | "minDiscountFloorPct" | "frontlineSoothingQuotaHKD";
    label: string;
    description: string;
  };
  questions: SurveyQuestion[];
}

// ══════════════════════════════════════════════
// Step 1 · 营销 Agent（流量捕手与内容工厂）
// ══════════════════════════════════════════════
const MARKETING: ModuleDefinition = {
  id: "marketing",
  title: "营销 Agent · 流量捕手与内容工厂",
  subtitle: "香港市场两文三语内容难产、投流烧钱不知转化的破局点",
  guardrail: {
    key: "dailyContentBudgetCapHKD",
    label: "单日内容生成与投流测试熔断上限",
    description: "当日测试消耗触及该上限时，数字员工自动停止投放并上报，防止预算失控",
  },
  questions: [
    {
      id: "mkt-channel",
      module: "marketing",
      kind: "single",
      core: true,
      title: "目前最核心的获客渠道是哪一个？",
      subtitle: "决定营销 Agent 首月兵力投放的主战场",
      options: [
        { value: "whatsapp", label: "WhatsApp 私域", hint: "老客转介绍、群发广播为主" },
        { value: "ig_red", label: "IG + 小红书内容种草", hint: "靠帖文/笔记引流私信" },
        { value: "paid_ads", label: "Google / Meta 投流", hint: "花钱买流量，成本持续上涨" },
        { value: "referral", label: "熟人转介绍", hint: "关系驱动，难以规模化" },
      ],
      tip: {
        ask: "「老板，而家新客主要从边个渠道嚟？WhatsApp定IG？」",
        objection: "我哋唔使做营销，全靠熟客。",
        rebuttal: "熟客是底仓，但香港租金人工年年涨，熟客自然流失率约两成——数字员工帮您把熟客转介绍自动化，再低成本补新客。",
      },
    },
    {
      id: "mkt-pain",
      module: "marketing",
      kind: "single",
      core: true,
      title: "当前营销上最烧钱的痛点是什么？",
      options: [
        { value: "outsourcing", label: "外包内容月费贵", hint: "代理商每月数万还不贴地气" },
        { value: "ads_burn", label: "投流烧钱不知转化", hint: "钱花出去了，客人从哪来答不上" },
        { value: "no_views", label: "帖文没人看", hint: "发了等于没发" },
        { value: "trilingual", label: "两文三语内容难产", hint: "粤语/英文/普通话写不过来" },
      ],
      tip: {
        ask: "「而家每个月喺内容同广告上使几多？觉得几多系白使嘅？」",
        objection: "我哋预算好少，唔请得起营销。",
        rebuttal: "正因为预算少，每一蚊都要花在刀刃上——数字员工 7×24 产出两文三语内容 + 盯转化，等于请了一个不睡觉的内容团队。",
      },
    },
    {
      id: "mkt-trend-radar",
      module: "marketing",
      kind: "single",
      core: false,
      title: "爆款拆解官：需要 AI 每日拆解同行爆款吗？",
      subtitle: "监控同区竞品的爆款帖文/笔记，自动拆解结构并产出仿写脚本",
      options: [
        { value: "daily", label: "每日自动拆解", hint: "竞品一有爆款，当日出仿写脚本" },
        { value: "weekly", label: "每周汇总拆解", hint: "每周一份爆款榜 + 拆解报告" },
        { value: "none", label: "先不用", hint: "自有内容策略" },
      ],
      tip: {
        ask: "「您有冇追开竞争对手嘅帖？边条爆咗您知唔知？」",
        objection: "抄人哋冇用，我哋风格唔同。",
        rebuttal: "唔系抄，系拆解——爆款的结构、钩子、发布时间拆出来套入您的风格，同区同行的流量密码不用白不用。",
      },
    },
    {
      id: "mkt-trilingual",
      module: "marketing",
      kind: "single",
      core: false,
      title: "两文三语内容生产官：期望的产出方式？",
      options: [
        { value: "full_auto", label: "粤语+英文+普通话全自动", hint: "一次选题，三语内容齐出" },
        { value: "two_lang", label: "粤语 + 英文为主", hint: "主打本地客与游客客" },
        { value: "assist", label: "人工为主 AI 辅助", hint: "AI 出初稿，员工改后发" },
      ],
      tip: {
        ask: "「您啲客系本地多定游客多？帖子要几 种语言？」",
        objection: "AI 写嘅嘢冇温度。",
        rebuttal: "数字员工先用您过往最好的帖文学习品牌语气，人味是练出来的——而且每篇都经您一键审批先发布，温度由您把关。",
      },
    },
    {
      id: "mkt-distribution",
      module: "marketing",
      kind: "multi",
      core: false,
      title: "全渠分发官：需要自动分发到哪些渠道？（可多选）",
      options: [
        { value: "whatsapp_status", label: "WhatsApp Status / 广播" },
        { value: "instagram", label: "Instagram 帖文/限时动态" },
        { value: "xiaohongshu", label: "小红书笔记" },
        { value: "facebook", label: "Facebook 专页" },
        { value: "google_business", label: "Google Business 最新动态" },
      ],
      tip: {
        ask: "「而家发一条promotion，要几多个人手先发得齐所有平台？」",
        objection: "我自己手動發下就得。",
        rebuttal: "手动发一次 20 分钟，一个月 90 次 = 30 个钟——数字员工一次生成五平台格式自动发，省下的时间正好用来服务大客。",
      },
    },
    {
      id: "mkt-ads-intercept",
      module: "marketing",
      kind: "single",
      core: false,
      title: "投流截流官：广告评论与私信需要秒回截流吗？",
      subtitle: "广告下的留言/私信 3 分钟内回复，可显著提升留资率",
      options: [
        { value: "yes", label: "需要，秒回截流", hint: "广告咨询 3 分钟内响应锁客" },
        { value: "later", label: "暂不需要", hint: "现有团队跟得来" },
      ],
      tip: {
        ask: "「广告留言通常几耐有人覆？夜晩12点后嘅查询点算？」",
        objection: "夜晚冇人查询㗎。",
        rebuttal: "数据说话：香港本地生活类广告晚 8 点到凌晨 1 点的查询占全天四成——这段时间客人等不到回复就去了竞争对手那边。",
      },
    },
    {
      id: "mkt-compliance",
      module: "marketing",
      kind: "single",
      core: true,
      title: "香港广告合规锁：内容宣称的合规等级？",
      subtitle: "医美/保健类宣称受香港法例严格监管，AI 生成内容需先审后发",
      options: [
        { value: "strict_medical", label: "医疗级预审", hint: "疗程/功效宣称一律先审后发" },
        { value: "general", label: "一般商品宣称", hint: "常规促销话术，风险较低" },
        { value: "all_review", label: "全部内容先审后发", hint: "最保守，所有 AI 内容人工批" },
      ],
      tip: {
        ask: "「之前有冇试过广告被投诉或者落架？最惊边类字眼？」",
        objection: "合规嗰啲我唔识，搵代理处理。",
        rebuttal: "代理收钱不担责，罚单是开给您的——数字员工内置香港广告合规锁，禁用词自动拦截，您不用变成法律专家。",
      },
    },
    {
      id: "mkt-budget-fuse",
      module: "marketing",
      kind: "single",
      core: false,
      title: "预算熔断机制：当前的投放预算控制方式？",
      options: [
        { value: "none", label: "无熔断，常超支", hint: "投手/代理花钱没硬顶" },
        { value: "rough_monthly", label: "有粗略月预算", hint: "月底才发现花超" },
        { value: "need_daily_fuse", label: "需要单日熔断自动停", hint: "触线即停 + 即时上报" },
      ],
      tip: {
        ask: "「试过一个月广告费突然爆几多？当时几耐先发现？」",
        objection: "超支咪超支囉，做生意唔使咁计较。",
        rebuttal: "小数怕长计：单日熔断是给您的钱包装一道闸——爆了即刻 WhatsApp 通知您，一秒止损。",
      },
    },
  ],
};

// ══════════════════════════════════════════════
// Step 2 · 销售 Agent（7×24 锁客与毛利守门员）
// ══════════════════════════════════════════════
const SALES: ModuleDefinition = {
  id: "sales",
  title: "销售 Agent · 7×24 锁客与毛利守门员",
  subtitle: "夜间 WhatsApp 没人回、顾问乱打折、飞单私收的止血点",
  guardrail: {
    key: "minDiscountFloorPct",
    label: "免审批最低折扣红线",
    description: "高于该折扣（如 85 折）数字员工可按授权直接执行；触碰红线一律升级人工审批",
  },
  questions: [
    {
      id: "sal-breakdown",
      module: "sales",
      kind: "single",
      core: true,
      title: "前线沟通最大的崩溃点是哪个？",
      options: [
        { value: "night_gap", label: "夜间 WhatsApp 没人回", hint: "放工后查询石沉大海" },
        { value: "slow_followup", label: "询价后跟进不及时", hint: "隔天再跟，客人已凉" },
        { value: "quote_chaos", label: "方案来回改动混乱", hint: "版本满天飞，口径不一" },
      ],
      tip: {
        ask: "「夜晚11点有客WhatsApp问价，边个覆？几耐覆？」",
        objection: "收工之后我唔想员工再对住部电话。",
        rebuttal: "正正如此——数字员工接更，员工下班它上岗，黄金 15 分钟内秒回，第二朝员工上班已有热线索在手。",
      },
    },
    {
      id: "sal-lead-grading",
      module: "sales",
      kind: "single",
      core: false,
      title: "线索 S/A/B/C 分级官：现在的线索管理方式？",
      options: [
        { value: "none", label: "无分级一锅炖", hint: "所有查询同等对待" },
        { value: "manual", label: "人工凭经验分级", hint: "老手准，新手乱" },
        { value: "auto_grade", label: "需要 AI 自动 S/A/B/C 分级", hint: "按预算/意向/时机自动打分排序" },
      ],
      tip: {
        ask: "「今日嚟咗10个查询，边个最应该优先跟？点判断？」",
        objection: "我哋客量少，唔使分级。",
        rebuttal: "客量少更要分级——S 级客跟错时机就冷掉；AI 把 10 个查询排出优先级，员工每天先打最值钱的电话。",
      },
    },
    {
      id: "sal-quote-time",
      module: "sales",
      kind: "single",
      core: false,
      title: "查位方案一般耗时多久？（卡点定位）",
      options: [
        { value: "over_30min", label: "超过 30 分钟", hint: "要翻多个系统/问多个人" },
        { value: "10_30min", label: "10-30 分钟", hint: "有系统但操作繁琐" },
        { value: "under_10min", label: "10 分钟以内", hint: "流程已较顺畅" },
      ],
      tip: {
        ask: "「客人问『听日下昼有冇位』，由收到消息到准确答覆，最快几耐？」",
        objection: "快唔快冇所谓，客人会等。",
        rebuttal: "香港客不会等——问 3 家只有您 3 分钟答准确，单就是您的；查位方案压到 3 分钟内是本方案的基础指标。",
      },
    },
    {
      id: "sal-deposit-lock",
      module: "sales",
      kind: "single",
      core: true,
      title: "PayMe/FPS 定金锁客官：防 No-Show 定金机制？",
      subtitle: "预约时收小额定金（PayMe/FPS），No-Show 率可大幅下降",
      options: [
        { value: "need", label: "需要，AI 自动发收款码锁客", hint: "方案即附 PayMe/FPS 码，到账自动确认" },
        { value: "manual_exists", label: "已有人工流程", hint: "人工发码、人工对账" },
        { value: "not_now", label: "暂不需要", hint: "担心影响转化" },
      ],
      tip: {
        ask: "「而家 No-Show 大概几多？每个月因此白放几多个钟嘅房？」",
        objection: "收定金会吓走客人。",
        rebuttal: "真正会走的客人本来就会 No-Show；愿意付 HK$200 定金的才是真客——医美同行实测定金可拦走一半以上放飞机。",
      },
    },
    {
      id: "sal-discount-leak",
      module: "sales",
      kind: "single",
      core: false,
      title: "让利与飞单：最痛的漏点在哪里？",
      options: [
        { value: "random_discount", label: "顾问乱打折", hint: "为冲业绩随意让利" },
        { value: "private_deal", label: "飞单私收", hint: "绕过公司私下成交" },
        { value: "both", label: "两者都有", hint: "让利+飞单双重失血" },
      ],
      tip: {
        ask: "「上个月最大嘅单一折扣系几多折？老板您批咗未？」",
        objection: "我啲同事跟咗我好耐，唔会呢单。",
        rebuttal: "制度不是防好人，是防万一——毛利护栏把折扣红线写死在系统里，越线必须您批，人情归人情、数归数。",
      },
    },
    {
      id: "sal-margin-guard",
      module: "sales",
      kind: "single",
      core: true,
      title: "毛利护栏官：需要的护栏强度？",
      options: [
        { value: "price_formula", label: "锁死底价公式", hint: "AI 只能在底价之上浮动" },
        { value: "approval_flow", label: "折扣审批流", hint: "越线自动升级店长/老板批" },
        { value: "both", label: "两者都要", hint: "底价锁死 + 越线审批（推荐）" },
      ],
      tip: {
        ask: "「您每项服务嘅底价，全部销售都知晒？会唔会有人平咗卖？」",
        objection: "底价我脑裏面有数就得。",
        rebuttal: "您脑中的数管不住 12 个人的嘴——底价公式进系统，销售问 AI，AI 按公式答，谁的 FACE 都不用给。",
      },
    },
    {
      id: "sal-72h-revive",
      module: "sales",
      kind: "single",
      core: false,
      title: "72 小时追单唤醒官：未成交线索怎么跟？",
      options: [
        { value: "need_auto", label: "需要 AI 自动追单", hint: "24/48/72 小时阶梯唤醒" },
        { value: "crm_exists", label: "已有 CRM 提醒", hint: "有提醒但执行靠自觉" },
        { value: "none", label: "基本不跟", hint: "错过就错过" },
      ],
      tip: {
        ask: "「嚟过查询但未落单嘅客，之后仲有冇人跟？跟几耐？」",
        objection: "跟得太紧客人会烦。",
        rebuttal: "烦不烦取决于说什么——AI 按 24/48/72 小时节奏发不同内容（新案例/限额优惠/最后提醒），不是死缠烂打，是恰到时候的出现。",
      },
    },
    {
      id: "sal-auto-boundary",
      module: "sales",
      kind: "single",
      core: false,
      title: "销售自动化边界：AI 可以自动到什么程度？",
      options: [
        { value: "draft_only", label: "AI 只出草稿，人工发", hint: "最保守起步" },
        { value: "auto_routine", label: "常规问题 AI 直接回", hint: "复杂/议价转人工" },
        { value: "auto_with_approval", label: "可改价但需审批", hint: "AI 按授权处理 + 越线审批" },
      ],
      tip: {
        ask: "「如果AI答错价、应错客，您惊唔惊？惊嘅话我哋由草稿模式起步。」",
        objection: "AI 乱覆吓亲客点算？",
        rebuttal: "所以有四级边界：草稿→常规直回→审批后执行——第一个月 AI 全部出草稿给您看，满意了才逐级放权。",
      },
    },
  ],
};

// ══════════════════════════════════════════════
// Step 3 · 客服 Agent（黄金3分钟查单与有据止损）
// ══════════════════════════════════════════════
const SUPPORT: ModuleDefinition = {
  id: "support",
  title: "客服 Agent · 黄金 3 分钟查单与有据止损",
  subtitle: "超时退单黑洞、盲目退赔、重复问答耗尽前线正能量的止血点",
  guardrail: {
    key: "frontlineSoothingQuotaHKD",
    label: "一线客服小额免审安抚额度",
    description: "该额度内（如 HK$300）一线可即时安抚补偿，超额自动升级审批，有据可查",
  },
  questions: [
    {
      id: "sup-refund-hole",
      module: "support",
      kind: "single",
      core: true,
      title: "超时退单黑洞：目前超时/投诉退单的规模？",
      options: [
        { value: "mass", label: "每月大量", hint: "是稳定的失血点" },
        { value: "occasional", label: "偶发", hint: "旺季/特定项目集中" },
        { value: "rare", label: "很少", hint: "流程基本可控" },
      ],
      tip: {
        ask: "「上个月退咗几多单？总计几多钱？呢个数您有冇统计过？」",
        objection: "退单係正常损耗。",
        rebuttal: "损耗也分可救不可救——超时退单六成是「响应慢」造成的情绪退，黄金 3 分钟响应能拦回来的就是纯利。",
      },
    },
    {
      id: "sup-cross-lookup",
      module: "support",
      kind: "single",
      core: true,
      title: "3 分钟跨系统穿透查单官：客人查单要等多久？",
      subtitle: "AI 穿透预约/收银/会员多系统，一次问答出全息订单视图",
      options: [
        { value: "need", label: "需要，跨系统穿透查单", hint: "预约+收银+会员一次看清" },
        { value: "manual_slow", label: "人工查多系统，很慢", hint: "客人在线等，员工翻半天" },
        { value: "single_system", label: "单系统可查", hint: "暂时够用" },
      ],
      tip: {
        ask: "「客人话『我上礼拜book咗嘅嘢点解冇消息』，您嘅同事要开几个系统先查到？」",
        objection: "我哋冇系统，全部喺WhatsApp记录度搵。",
        rebuttal: "WhatsApp 记录就是一座金矿——数字员工接通后把散装记录整理成客户档案，3 分钟出结果，而且越用越懂您的客。",
      },
    },
    {
      id: "sup-repetitive",
      module: "support",
      kind: "single",
      core: false,
      title: "重复问答占比：前线每天被同样问题消耗多少？",
      options: [
        { value: "over_60", label: "超过 60%", hint: "地址/价钱/营业时间无限循环" },
        { value: "30_60", label: "30%-60%", hint: "重复问题占比过半" },
        { value: "under_30", label: "30% 以下", hint: "问题较多样" },
      ],
      tip: {
        ask: "「『几多点关门』『泊车点算』呢啲问题，一日答几多次？」",
        objection: "答下呢啲唔使几耐啫。",
        rebuttal: "一次 2 分钟 × 一日 40 次 = 80 分钟；数字员工接走这些，您的同事每天多一个钟卖大项目——省人账就是这么来的。",
      },
    },
    {
      id: "sup-cantonese-cooling",
      module: "support",
      kind: "single",
      core: false,
      title: "高情商粤语降温分流官：客诉情绪怎么处理？",
      options: [
        { value: "need", label: "需要，AI 先降温再分流", hint: "粤语高情商安抚 + 按情绪分级转人" },
        { value: "script_hard", label: "现有话术生硬", hint: "照本宣科火上浇油" },
        { value: "boss_handles", label: "老板亲自兜底", hint: "大客诉全部升级到老板" },
      ],
      tip: {
        ask: "「闹得最犀利嗰次客诉，最后点收科？使咗几多钱收科？」",
        objection: "客闹就要人先安抚，AI 做唔到。",
        rebuttal: "AI 不抢这一步——它先接住情绪（粤语道歉+即刻跟进承诺），把事实理清，再带着完整记录转给最合适的人；客人被「听见」了，火已经消一半。",
      },
    },
    {
      id: "sup-blind-compensation",
      module: "support",
      kind: "single",
      core: false,
      title: "盲目退赔：目前为息事宁人乱赔的情况？",
      options: [
        { value: "often", label: "常为息事宁人乱赔", hint: "一线没标准，赔多赔少看心情" },
        { value: "policy_no_exec", label: "有标准但不执行", hint: "赔偿政策存在，落地走样" },
        { value: "rare", label: "很少赔偿", hint: "流程严谨" },
      ],
      tip: {
        ask: "「上个月赔偿总额几多？其中几多喺有制度依据嘅？」",
        objection: "赔少啲客人会上网闹。",
        rebuttal: "乱赔才养出职业投诉客——有据赔付（额度内即时安抚 + 超额审批 + 证据包留底）既保口碑又止血，Google 评价还可能因此变好。",
      },
    },
    {
      id: "sup-evidence-pack",
      module: "support",
      kind: "single",
      core: false,
      title: "3 分钟客诉全息证据包归集官：需要吗？",
      subtitle: "聊天记录+订单+时间线自动归档，谈判/诉讼/平台申诉都有据",
      options: [
        { value: "need", label: "需要，自动归集证据包", hint: "客诉一出，证据三分钟成包" },
        { value: "manual_screenshot", label: "人工截图拼凑", hint: "出事才临时找记录" },
        { value: "none", label: "不需要", hint: "客诉量少" },
      ],
      tip: {
        ask: "「同客人各执一词嗰阵，您攞唔攞得出完整时间线？」",
        objection: "我做生意讲个信字。",
        rebuttal: "您讲信字，对面可能讲律师信——证据包是您的底气：3 分钟出齐记录，小事当场解决，大事有备无患。",
      },
    },
    {
      id: "sup-review-flywheel",
      module: "support",
      kind: "single",
      core: false,
      title: "Google Maps / OpenRice 好评裂变官：需要吗？",
      options: [
        { value: "need", label: "需要，好评自动引导", hint: "服务满意点自动邀评 + 差评预警" },
        { value: "script_exists", label: "有固定邀评话术", hint: "执行靠人自觉" },
        { value: "none", label: "不需要", hint: "不依赖线上评价" },
      ],
      tip: {
        ask: "「您Google评分几多？知唔知差评出现到几耐先有人处理？」",
        objection: "评分嗰啲嘢听天由命。",
        rebuttal: "差评 48 小时不处理，损失的是接下来三个月的新客——AI 实时盯评 + 满意客自动邀好评，评分是养出来的。",
      },
    },
    {
      id: "sup-compensation-redline",
      module: "support",
      kind: "single",
      core: true,
      title: "赔付审批红线：期望的赔付授权结构？",
      options: [
        { value: "frontline_quota", label: "一线小额免审 + 超额上报", hint: "额度内即时安抚（推荐）" },
        { value: "manager_all", label: "全部店长批", hint: "一线无赔付权" },
        { value: "boss_all", label: "全部老板批", hint: "最集权，响应最慢" },
      ],
      tip: {
        ask: "「而家一线同事可唔可以当场送小礼物/退返部分钱安抚客人？」",
        objection: "畀佢哋赔权会畀到尽。",
        rebuttal: "所以叫「额度」——HK$300 内免审即时处理（留记录），超过一蚊都要升级审批：既快又有闸。",
      },
    },
  ],
};

// ══════════════════════════════════════════════
// Step 4 · 运营 Agent（跨店调度与销冠复盘教练）
// ══════════════════════════════════════════════
const OPS: ModuleDefinition = {
  id: "ops",
  title: "运营 Agent · 跨店调度与销冠复盘教练",
  subtitle: "内部群刷屏、跨店忙闲不均、跑冒滴漏看不见的治理点",
  questions: [
    {
      id: "ops-group-chaos",
      module: "ops",
      kind: "multi",
      core: true,
      title: "内部群协同乱象：最痛的是哪些？（可多选）",
      options: [
        { value: "group_flood", label: "微信/WhatsApp 群刷屏", hint: "重要信息被淹没" },
        { value: "roster_chaos", label: "排班混乱", hint: "旺季缺人淡季闲" },
        { value: "handover_yell", label: "交接靠喊", hint: "口头交接，换班即断档" },
        { value: "task_no_track", label: "任务没追踪", hint: "布置了没人跟到底" },
      ],
      tip: {
        ask: "「您有几多个内部群？重要通知发咗之后，点知大家真係收到？」",
        objection: "用开个群就得，唔使系统。",
        rebuttal: "群解决「通知」，解决不了「追踪」——谁看了、谁做了、谁卡住了，群里是问不出来的；运营 Agent 让每件事有主、有期限、有回执。",
      },
    },
    {
      id: "ops-cross-store",
      module: "ops",
      kind: "single",
      core: false,
      title: "跨店智能削峰填谷调度官：多店忙闲怎么调？",
      options: [
        { value: "need", label: "需要智能调度", hint: "按预约热力跨店调配人手/房间" },
        { value: "manual_ok", label: "人工排班够用", hint: "店不多，脑子转得过来" },
        { value: "siloed", label: "多店各自为政", hint: "A店排长龙B店在嗑瓜子" },
      ],
      tip: {
        ask: "「同一日，旺角店排长龙，尖沙咀店坐喺度玩手机——呢种情况一个月几次？」",
        objection: "调人好麻烦，费事搞。",
        rebuttal: "调度不是搬家，是「预知」——AI 提前 48 小时预测各店负荷，提前调档期，客人约旺店时自动被引导到近的闲店。",
      },
    },
    {
      id: "ops-three-level-urge",
      module: "ops",
      kind: "single",
      core: false,
      title: "15/30/60 分钟三级夺命催办官：需要吗？",
      subtitle: "超时任务 15 分钟提醒当事人 → 30 分钟提醒店长 → 60 分钟升级老板",
      options: [
        { value: "need", label: "需要三级自动催办", hint: "超时自动逐级上报，无人可装睡" },
        { value: "phone_urge", label: "现在靠电话催", hint: "老板亲自当催办员" },
        { value: "none", label: "不需要", hint: "任务量少" },
      ],
      tip: {
        ask: "「有单嘢同事拖咗三日，您几耐先知？点知嘅？」",
        objection: "我日日都喺铺头，自己睇得住。",
        rebuttal: "您在场是盯一家店，数字员工盯全部店全部任务——它做「坏人」逐级催，您只接最后一级，权威和和气都保住。",
      },
    },
    {
      id: "ops-leakage",
      module: "ops",
      kind: "multi",
      core: false,
      title: "跑冒滴漏黑洞：哪些损耗目前看不见？（可多选）",
      options: [
        { value: "inventory", label: "库存/耗材损耗", hint: "用多用少没人知" },
        { value: "unredeemed", label: "到店未核销", hint: "卖出的券/疗程没核销" },
        { value: "dormant_cards", label: "会员卡沉睡", hint: "余额躺在账上没人唤醒" },
        { value: "staff_private", label: "员工飞单/私收", hint: "现金流体外循环" },
      ],
      tip: {
        ask: "「您确定每张卖出嘅券都核销咗？冇核销嘅嗰啲钱去咗边？」",
        objection: "啲数差唔多就得，唔使咁执着。",
        rebuttal: "跑冒滴漏最伤的就是「差不多」——每间店每月漏 2-3% 很常见；AI 对账不睡觉，差一蚊都标红。",
      },
    },
    {
      id: "ops-morning-brief",
      module: "ops",
      kind: "single",
      core: true,
      title: "老板早报驾驶舱：想要什么形态？",
      options: [
        { value: "daily_9am", label: "每日 9 点经营早报", hint: "昨夜战报+今日预约+风险提示，WhatsApp 直达" },
        { value: "realtime", label: "实时看板", hint: "随时打开看全局" },
        { value: "weekly", label: "周报即可", hint: "不用天天看" },
      ],
      tip: {
        ask: "「您而家想知琴日做咗几多生意，要唔要打电话问或者返铺头先知？」",
        objection: "数我晚黑自己睇 Excel 就得。",
        rebuttal: "您看得来的 Excel，是员工人手填的——隔夜又容易错；早报 9 点自动到您 WhatsApp，看 30 秒等于巡完所有店。",
      },
    },
    {
      id: "ops-top-sales-coach",
      module: "ops",
      kind: "single",
      core: false,
      title: "Top Sales 话术萃取教练：需要吗？",
      subtitle: "自动萃取销冠聊天记录中的成单话术，训练新人 + 沉淀企业资产",
      options: [
        { value: "need", label: "需要，自动萃取训练", hint: "销冠话术变团队弹药" },
        { value: "oral", label: "老带新口传", hint: "销冠一走，方法全带走" },
        { value: "none", label: "不需要", hint: "团队话术已标准化" },
      ],
      tip: {
        ask: "「您个Top Sales如果听日辞职，佢套话术留得低几多？」",
        objection: "呢啲嘢教嚟教去都係嗰几句。",
        rebuttal: "成单话术 80% 藏在聊天记录里，没被写下来过——AI 萃取的不是几句口号，是每一步怎么接、怎么引导、怎么收盘。",
      },
    },
    {
      id: "ops-canary-boundary",
      module: "ops",
      kind: "single",
      core: false,
      title: "灰度试点边界：新话术/新策略怎么上线？",
      options: [
        { value: "one_store_first", label: "先 1 店灰度再放量", hint: "安全验证 → 全网推广（推荐）" },
        { value: "all_at_once", label: "全店同步上", hint: "快但风险集中" },
        { value: "manual_review", label: "人工审核后上线", hint: "每条策略人工把关" },
      ],
      tip: {
        ask: "「上次全线换新话术，效果系好咗定差咗？点验证嘅？」",
        objection: "乜嘢灰度？直接试咪得囉。",
        rebuttal: "全店齐试，错就是全店齐错——先拿一家店当「小白鼠」，数字说话，好就推、差就秒回滚，一分钟都不担惊。",
      },
    },
    {
      id: "ops-data-isolation",
      module: "ops",
      kind: "single",
      core: true,
      title: "多门店客户数据：期望的隔离结构？",
      subtitle: "PDPO 之下，门店间客户资料不可互看互用",
      options: [
        { value: "strict_isolated", label: "按店隔离 + 总部汇总", hint: "门店只见自己的客，老板看全局（推荐）" },
        { value: "shared_pool", label: "全店共享池", hint: "方便但有 PDPO 风险" },
        { value: "single_store", label: "单店经营", hint: "暂无此问题" },
      ],
      tip: {
        ask: "「旺角店嘅同事可唔可以调出尖沙咀店VIP嘅电话？」",
        objection: "都係自己人，隔离做咩。",
        rebuttal: "客户跟开哪个姑娘就是哪个姑娘的——隔离既是 PDPO 要求，也是防飞单的墙；总部看的是统计数，不看散客明细。",
      },
    },
  ],
};

// ══════════════════════════════════════════════
// Step 5 · 「X」企业上下文与香港治理底座
// ══════════════════════════════════════════════
const GOVERNANCE: ModuleDefinition = {
  id: "governance",
  title: "X 治理底座 · 钥匙、账本与紧箍咒",
  subtitle: "数据钥匙开放到哪、权限给到哪、审批怎么批、法规怎么锁",
  questions: [
    {
      id: "gov-data-assets",
      module: "governance",
      kind: "single",
      core: false,
      title: "数据资产现状：客户/经营数据目前放在哪里？",
      options: [
        { value: "scattered_docs", label: "散装文档", hint: "Excel/纸本/手机备忘录" },
        { value: "saas", label: "Mindbody 等 SaaS", hint: "行业系统托管" },
        { value: "self_erp", label: "自建 ERP/系统", hint: "有自研或外包系统" },
        { value: "wa_phones", label: "工作手机 WhatsApp 记录", hint: "客户资产全在聊天记录里" },
      ],
      tip: {
        ask: "「如果听日您部手机坏咗，流失几多客嘅联系方式？」",
        objection: "我啲数据喺我个脑度最安全。",
        rebuttal: "脑里的数据请不了假也升不了级——数据资产入系统后，AI 帮您干活，数据本身还升值（沉睡客唤醒就是现钱）。",
      },
    },
    {
      id: "gov-connectors",
      module: "governance",
      kind: "multi",
      core: true,
      title: "首期开放连接器：先接通哪些？（可多选）",
      subtitle: "首期宁少勿滥，接一个成一个",
      options: [
        { value: "whatsapp_biz", label: "WhatsApp 官方商用通道", hint: "替代人手登入，官方合规接入" },
        { value: "ig_xhs_dm", label: "IG & 小红书私信", hint: "内容渠道咨询统一收口" },
        { value: "google_cal", label: "Google 日历", hint: "预约/档期联动" },
        { value: "payme_fps", label: "PayMe & FPS 收款确认", hint: "定金到账自动确认锁客" },
      ],
      tip: {
        ask: "「如果只可以先用一个渠道试90日，您会拣边个？」",
        objection: "一次过全部接晒咪方便啲。",
        rebuttal: "全部一起接 = 全部一起出问题都唔知边度出——首期聚焦 WhatsApp（您 90% 客户在这），跑通了再逐个开。",
      },
    },
    {
      id: "gov-memory-depth",
      module: "governance",
      kind: "single",
      core: false,
      title: "记忆深度：数字员工需要记住客户到什么程度？",
      options: [
        { value: "session_only", label: "单次会话", hint: "当次对话有效，转身就忘" },
        { value: "lifecycle", label: "客户全生命周期画像", hint: "跨月度记住偏好/禁忌/消费史" },
        { value: "org_brain", label: "组织级共享大脑", hint: "全店沉淀、新员工即用（推荐）" },
      ],
      tip: {
        ask: "「个客嚟过三次，唔同同事接手，佢使唔使由头讲一次自己嘅要求？」",
        objection: "记住晒啲客嘢，会唔会好易外泄？",
        rebuttal: "记忆分级 + PDPO 脱敏锁：能记的进画像，身份证/病历这类敏感字段自动脱敏；记忆是资产，但锁在您的保险库裏。",
      },
    },
    {
      id: "gov-permission",
      module: "governance",
      kind: "single",
      core: true,
      title: "系统权限起步：首期给数字员工什么权限？",
      options: [
        { value: "read_only", label: "纯只读观察", hint: "AI 只能看不能动，最安全起步" },
        { value: "draft", label: "受控草稿", hint: "AI 拟稿（回复/改期/方案），人工点发才生效" },
        { value: "rw_receipt", label: "授权执行 + 每笔留底", hint: "约定动作直接办，每一步留回执可查" },
      ],
      tip: {
        ask: "「您可以接受AI直接帮客人改期，定係一定要您哋同事㩒个制确认先？」",
        objection: "冇可能畀AI郁我嘅系统。",
        rebuttal: "首月可以只读——AI 只看不动，先证明它看得懂；您信任它了，再一级一级放权，主动权永远在您手上。",
      },
    },
    {
      id: "gov-approval-matrix",
      module: "governance",
      kind: "multi",
      core: true,
      title: "资金与跨人审批矩阵：启用哪些层级？（可多选）",
      subtitle: "核心原则：严禁自审自批——谁发起、谁不能批",
      options: [
        { value: "manager_discount", label: "店长批常规折让", hint: "常规让利店长一线快批" },
        { value: "director_overbudget", label: "总监批超预算", hint: "超额支出上二级" },
        { value: "boss_veto", label: "老板一票否决退现与改底价", hint: "现金流出/底价变动必须老板" },
        { value: "no_self_approve", label: "严禁自审自批", hint: "发起人永不审批自己的单（推荐必选）" },
      ],
      tip: {
        ask: "「而家同事想平啲卖个客，流程系点？使唔使经过您？」",
        objection: "全部我批咪我好攰。",
        rebuttal: "矩阵就是让您只批最关键的——常规店长批、超额总监批、退现改底价才到您；而且谁提的谁不能批，账目自然清。",
      },
    },
    {
      id: "gov-approval-ux",
      module: "governance",
      kind: "single",
      core: false,
      title: "审批交互方式：老板/管理层希望怎么批？",
      options: [
        { value: "wa_card", label: "WhatsApp 卡片 3 秒秒批", hint: "卡片直接批/拒，无需开电脑（推荐）" },
        { value: "console", label: "后台集中批阅", hint: "定时打开审批台统一处理" },
        { value: "timeout_escalate", label: "超时自动升级", hint: "超 30 分钟未批自动升级上级" },
      ],
      tip: {
        ask: "「您哋而家批嘢系咪靠WhatsApp留言？试过漏批未？」",
        objection: "又多个系统要登入，好烦。",
        rebuttal: "不用登任何新系统——审批卡片直接在您天天用的 WhatsApp 裏，3 秒批完；漏批的自动升级，绝不积压。",
      },
    },
    {
      id: "gov-hk-compliance",
      module: "governance",
      kind: "multi",
      core: false,
      title: "香港法规安全锁：首期启用哪些？（可多选）",
      options: [
        { value: "pdpo_mask", label: "PDPO 身份证与病历脱敏锁", hint: "敏感资料自动打码，防外泄" },
        { value: "price_lock", label: "底价防套话锁", hint: "任何角色（含 AI）都问不出底价" },
        { value: "optout_hard", label: "拒收名单硬拦截", hint: "客人说一次「唔好再发」，就永远不会再收到" },
      ],
      tip: {
        ask: "「客人话唔想再收推广消息，您哋而家点确保真係唔会再发？」",
        objection: "呢啲法律嘢我唔识㗎。",
        rebuttal: "您不用懂，锁会懂——PDPO 罚款上不封顶；三把锁把最危险的场景（敏感资料、底价、拒收）从物理上锁死。",
      },
    },
    {
      id: "gov-rollout-pace",
      module: "governance",
      kind: "single",
      core: false,
      title: "90 天上线节奏：确认采用三阶段灰度节奏？",
      subtitle: "首月影子陪跑 → 次月半自动 → 三月灰度放量，全程 1 秒一键熔断回滚",
      options: [
        { value: "full_three_phase", label: "确认，三阶段全走", hint: "影子→半自动→灰度放量（推荐）" },
        { value: "shadow_first", label: "先做首月影子观察", hint: "月底看数据再定后续" },
        { value: "custom", label: "自定义节奏", hint: "现场与顾问商定" },
      ],
      tip: {
        ask: "「如果第一个月AI全部只出建议唔郁手，您愿唔愿意畀佢喺旁边学30日？」",
        objection: "三个月先见效，太慢㗎啫。",
        rebuttal: "影子期数字员工已经省人力（出草稿+整理记录），只是不碰您的客人——30 日后它带着「预习功课」上岗，快过请人培训半年。",
      },
    },
  ],
};

/** 全量模块定义（顺序即问卷 Step 1-5） */
export const SURVEY_MODULES: ModuleDefinition[] = [
  MARKETING,
  SALES,
  SUPPORT,
  OPS,
  GOVERNANCE,
];

/** 全量题目索引表 */
export const ALL_QUESTIONS: SurveyQuestion[] = SURVEY_MODULES.flatMap((m) => m.questions);

/** 核心题数量校验：⚡8分钟模式固定 15 道核心题 */
export const CORE_QUESTION_COUNT = ALL_QUESTIONS.filter((q) => q.core).length;

/** 按模式过滤题目 */
export function questionsForMode(mode: "quick" | "deep"): SurveyQuestion[] {
  return mode === "quick" ? ALL_QUESTIONS.filter((q) => q.core) : ALL_QUESTIONS;
}

/** 按模块 + 模式过滤题目 */
export function questionsForModule(
  moduleId: ModuleId,
  mode: "quick" | "deep",
): SurveyQuestion[] {
  const list = questionsForMode(mode);
  return list.filter((q) => q.module === moduleId);
}
