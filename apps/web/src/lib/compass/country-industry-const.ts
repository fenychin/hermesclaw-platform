/**
 * 全球企业 AI 诊断罗盘 V2.0 —— 常量层
 *
 * 四国/地区商业与治理边界基线、香港 Top 20 行业业态字典、各国 Top 10 行业矩阵、
 * 三大套餐定义与知识库 ETL 管线配置选项。
 *
 * 类型一律 satisfies 契约层 zod schema（compass-v2-schema），禁止组件内硬编码。
 * 文案红线：客户可见文案 100% 商业语言，合规法律术语（PDPO/PIPL/HIPAA 等）除外。
 */

import {
  type CompassCountry,
  type CountryBaseline,
  type IndustryProfile,
  type KbAssetType,
  type KbChunkingMode,
  type KbCleaningOperator,
  type KbVectorStore,
  type PackageDefinition,
} from "@orrix/agent-os/event-contracts";

// ── 四国/地区商业与治理边界矩阵 ─────────────────────────────────

export const COUNTRY_BASELINES: Record<CompassCountry, CountryBaseline> = {
  cn: {
    country: "cn",
    flag: "🇨🇳",
    label: "中国内地",
    currencyCode: "CNY",
    currencySymbol: "¥",
    baselineFrontlineSalary: 9_000,
    salarySliderMin: 4_000,
    salarySliderMax: 30_000,
    salarySliderStep: 500,
    sectorShares: [
      { sector: "服务业", sharePct: 54.6 },
      { sector: "制造业与工业", sharePct: 38.3 },
      { sector: "电商 / 供应链 / 智造", sharePct: 30 },
    ],
    privateDomainChannels: ["企业微信", "微信生态", "抖音", "小红书", "钉钉/飞书"],
    paymentMethods: ["微信支付", "支付宝", "对公转账"],
    complianceLaws: [
      { code: "PIPL", label: "《个人信息保护法》", scope: "个人信息脱敏与授权" },
      { code: "数据安全法", label: "《数据安全法》", scope: "数据分级与出境" },
      { code: "广告法", label: "《广告法》", scope: "极限词拦截（国家级/全网第一等）" },
    ],
    savingsBase: {
      outsourcingMonthly: 15_000,
      noShowPerBranchMonthly: 20_000,
      financeLeakPerBranchMonthly: 5_000,
    },
  },
  hk: {
    country: "hk",
    flag: "🇭🇰",
    label: "中国香港",
    currencyCode: "HKD",
    currencySymbol: "HK$",
    baselineFrontlineSalary: 22_000,
    salarySliderMin: 15_000,
    salarySliderMax: 45_000,
    salarySliderStep: 500,
    sectorShares: [
      { sector: "服务业", sharePct: 93.4 },
      { sector: "金融 / 贸易物流", sharePct: 58 },
      { sector: "专业服务 / 本地零售医美", sharePct: 35 },
    ],
    privateDomainChannels: ["WhatsApp Business", "IG", "FB", "小红书", "OpenRice"],
    paymentMethods: ["PayMe", "FPS 转数快", "八达通", "Stripe"],
    complianceLaws: [
      { code: "PDPO", label: "《个人资料（私隐）条例》", scope: "身份证/病历脱敏" },
      { code: "不良医药广告条例", label: "《不良医药广告条例》", scope: "医疗功效宣称拦截" },
      { code: "商品说明条例", label: "《商品说明条例》", scope: "虚假促销与价格陈述" },
    ],
    savingsBase: {
      outsourcingMonthly: 35_000,
      noShowPerBranchMonthly: 45_000,
      financeLeakPerBranchMonthly: 12_000,
    },
  },
  us: {
    country: "us",
    flag: "🇺🇸",
    label: "美国",
    currencyCode: "USD",
    currencySymbol: "$",
    baselineFrontlineSalary: 4_800,
    salarySliderMin: 2_500,
    salarySliderMax: 12_000,
    salarySliderStep: 100,
    sectorShares: [
      { sector: "服务业", sharePct: 80.1 },
      { sector: "医疗大健康", sharePct: 18 },
      { sector: "企服SaaS / 专业咨询 / 零售", sharePct: 40 },
    ],
    privateDomainChannels: ["SMS/iMessage", "Email", "Slack", "Instagram", "LinkedIn"],
    paymentMethods: ["Stripe", "Apple Pay", "ACH", "Square"],
    complianceLaws: [
      { code: "HIPAA", label: "HIPAA（医疗隐私）", scope: "PHI 病历信息脱敏" },
      { code: "CCPA/CPRA", label: "CCPA / CPRA", scope: "加州消费者隐私" },
      { code: "TCPA", label: "TCPA（防骚扰法）", scope: "短信/外呼频次与授权" },
      { code: "SOC2", label: "SOC 2", scope: "安全合规审计" },
    ],
    savingsBase: {
      outsourcingMonthly: 6_500,
      noShowPerBranchMonthly: 9_000,
      financeLeakPerBranchMonthly: 2_500,
    },
  },
  uk: {
    country: "uk",
    flag: "🇬🇧",
    label: "英国",
    currencyCode: "GBP",
    currencySymbol: "£",
    baselineFrontlineSalary: 3_200,
    salarySliderMin: 1_800,
    salarySliderMax: 8_000,
    salarySliderStep: 100,
    sectorShares: [
      { sector: "服务业", sharePct: 81.5 },
      { sector: "金融法律 / 跨境贸易", sharePct: 35 },
      { sector: "私人医疗 / 文创教育", sharePct: 25 },
    ],
    privateDomainChannels: ["WhatsApp", "Email", "Instagram", "LinkedIn", "Trustpilot"],
    paymentMethods: ["Stripe", "Faster Payments", "GoCardless"],
    complianceLaws: [
      { code: "UK GDPR", label: "UK GDPR", scope: "个人数据脱敏与合法基础" },
      { code: "消费者权益法", label: "《消费者权益法》", scope: "退换与冷静期" },
      { code: "ASA", label: "ASA 广告标准局规范", scope: "广告可信与合规" },
      { code: "FCA", label: "FCA 金融合规", scope: "金融推介与记录保存" },
    ],
    savingsBase: {
      outsourcingMonthly: 4_500,
      noShowPerBranchMonthly: 6_000,
      financeLeakPerBranchMonthly: 1_800,
    },
  },
} satisfies Record<CompassCountry, CountryBaseline>;

/** 按国家格式化金额（本地货币千分位，无小数） */
export function formatMoney(country: CompassCountry, value: number): string {
  const baseline = COUNTRY_BASELINES[country];
  return `${baseline.currencySymbol}${Math.round(value).toLocaleString("en-US")}`;
}

// ── 中国香港 Top 20 核心行业业态（带占比权重与痛点锚点）────────────

export const HK_TOP20_INDUSTRIES: IndustryProfile[] = [
  {
    id: "hk-specialty-clinic",
    name: "专科医疗与私人诊所",
    sharePct: 8.5,
    painPoints: ["排期撞期", "病历 PDPO 脱敏", "报告查询慢"],
    prefillAnswers: { "sup-cross-lookup": "manual_slow", "gov-hk-compliance": ["pdpo_mask"] },
  },
  {
    id: "hk-medical-aesthetic",
    name: "医学美容与抗衰中心",
    sharePct: 7.8,
    painPoints: ["IG 获客贵", "25% 放飞机 No-Show", "顾问乱打折飞单"],
    prefillAnswers: {
      "mkt-pain": "ads_burn",
      "sal-deposit-lock": "need",
      "sal-margin-guard": "both",
      "mkt-compliance": "strict_medical",
    },
  },
  {
    id: "hk-tcm-physio",
    name: "中医诊疗与物理治疗/痛症中心",
    sharePct: 5.2,
    painPoints: ["疗程套票核销乱", "术后戒口重复问答", "复购断层"],
    prefillAnswers: { "sup-repetitive": "over_60", "ops-leakage": ["unredeemed"] },
  },
  {
    id: "hk-tcsp-corporate-services",
    name: "公司秘书、财税审计与持牌企服 (TCSP)",
    sharePct: 9.5,
    painPoints: ["年审报税死线催交材料耗人", "法定文件 OCR 录入慢"],
    prefillAnswers: { "ops-three-level-urge": "need", "sal-quote-time": "over_30min" },
  },
  {
    id: "hk-foreign-trade",
    name: "进出口贸易与跨境供应链",
    sharePct: 12.0,
    painPoints: ["多语种询盘分级", "MOQ 与底价护栏", "样品物流追踪"],
    prefillAnswers: {
      "sal-lead-grading": "auto_grade",
      "sal-margin-guard": "price_formula",
      "sup-cross-lookup": "manual_slow",
    },
  },
  {
    id: "hk-ifa-wealth",
    name: "财富管理、家族办公室与保险经纪 (IFA)",
    sharePct: 10.5,
    painPoints: ["高净值 KYC 背调耗时", "保单条款比对", "合规留痕"],
    prefillAnswers: { "sup-evidence-pack": "need", "gov-memory-depth": "lifecycle" },
  },
  {
    id: "hk-legal-immigration",
    name: "法律服务与移民/升学顾问",
    sharePct: 4.8,
    painPoints: ["海量案例检索慢", "签证申请进度查询黑洞", "文书起草耗时"],
    prefillAnswers: { "sup-cross-lookup": "manual_slow", "ops-three-level-urge": "need" },
  },
  {
    id: "hk-fnb-group",
    name: "连锁餐饮集团与茶餐厅/酒楼",
    sharePct: 6.5,
    painPoints: ["订座 No-Show", "OpenRice 差评公关", "多店食材与排班对账"],
    prefillAnswers: {
      "sal-deposit-lock": "need",
      "sup-review-flywheel": "need",
      "ops-group-chaos": ["roster_chaos", "task_no_track"],
    },
  },
  {
    id: "hk-property-agency",
    name: "地产代理与商业物业管理",
    sharePct: 7.2,
    painPoints: ["楼盘筍盘 WhatsApp 群发封号", "租务维修工单跨部门卡顿"],
    prefillAnswers: { "ops-three-level-urge": "need", "mkt-ads-intercept": "yes" },
  },
  {
    id: "hk-retail-pharmacy",
    name: "本地零售、美妆药房与跨境免税店",
    sharePct: 6.0,
    painPoints: ["小红书种草转化", "会员积分唤醒", "跨境快递查单"],
    prefillAnswers: { "mkt-channel": "ig_red", "sup-cross-lookup": "manual_slow" },
  },
  {
    id: "hk-fitness-wellness",
    name: "健身房、瑜伽普拉提与运动康复",
    sharePct: 3.2,
    painPoints: ["教练排课空置", "试堂客 Trial 转正价难", "死客唤醒"],
    prefillAnswers: { "sal-72h-revive": "need_auto", "ops-cross-store": "siloed" },
  },
  {
    id: "hk-education",
    name: "教育培训、国际学校升学与语言中心",
    sharePct: 3.8,
    painPoints: ["家长 WhatsApp 高频问询", "调堂改期繁琐", "续费提醒"],
    prefillAnswers: { "sup-repetitive": "over_60", "sal-72h-revive": "need_auto" },
  },
  {
    id: "hk-fintech-virtual-asset",
    name: "金融科技 (FinTech) 与虚拟资产合规服务",
    sharePct: 2.5,
    painPoints: ["7×24 多语种工单", "反洗钱 AML 初筛", "高危操作审批"],
    prefillAnswers: {
      "gov-approval-matrix": ["boss_veto", "no_self_approve"],
      "gov-permission": "draft",
    },
  },
  {
    id: "hk-hotel-travel",
    name: "酒店旅游、高端会所与跨境包车服务",
    sharePct: 3.0,
    painPoints: ["红日/夜间预订漏单", "临时改退单止损", "多平台房态同步"],
    prefillAnswers: { "sal-breakdown": "night_gap", "sup-refund-hole": "occasional" },
  },
  {
    id: "hk-hr-agency",
    name: "猎头招聘与灵活用工人力资源",
    sharePct: 2.2,
    painPoints: ["海量 CV 解析匹配慢", "候选人面试爽约", "雇佣合约核对"],
    prefillAnswers: { "sal-lead-grading": "auto_grade", "sal-deposit-lock": "manual_exists" },
  },
  {
    id: "hk-marketing-mcn",
    name: "数字营销、公关活动与 MCN 机构",
    sharePct: 2.0,
    painPoints: ["多客户短视频脚本难产", "投流 CPL 超支熔断", "结案报告耗时"],
    prefillAnswers: { "mkt-trilingual": "full_auto", "mkt-budget-fuse": "need_daily_fuse" },
  },
  {
    id: "hk-care-home",
    name: "家政服务、高端月子与养老护理机构",
    sharePct: 1.8,
    painPoints: ["护工档期匹配", "家属每日健康汇报", "突发投诉安抚"],
    prefillAnswers: { "ops-cross-store": "siloed", "sup-cantonese-cooling": "need" },
  },
  {
    id: "hk-pet-care",
    name: "宠物医疗、美容与高端寄养服务",
    sharePct: 1.3,
    painPoints: ["疫苗驱虫到期提醒", "寄养实时视频安抚", "医疗纠纷定损"],
    prefillAnswers: { "sal-72h-revive": "need_auto", "sup-evidence-pack": "need" },
  },
  {
    id: "hk-interior-renovation",
    name: "室内设计、装修工程与智能家居",
    sharePct: 1.2,
    painPoints: ["定制报价核算慢", "施工节点延期预警", "尾款催收难"],
    prefillAnswers: { "sal-quote-time": "over_30min", "ops-three-level-urge": "need" },
  },
  {
    id: "hk-luxury-jewelry",
    name: "珠宝钟表、奢侈品养护与拍卖行",
    sharePct: 1.0,
    painPoints: ["VIP 私密接待脱敏", "真伪鉴定进度追踪", "高客单审批防线"],
    prefillAnswers: { "gov-permission": "draft", "sup-evidence-pack": "need" },
  },
] satisfies IndustryProfile[];

// ── 内地 / 美国 / 英国 Top 10 行业矩阵 ─────────────────────────

export const CN_TOP10_INDUSTRIES: IndustryProfile[] = [
  { id: "cn-ecommerce-livestream", name: "电商零售与直播带货", sharePct: 16.0, painPoints: ["大促客服洪峰", "直播间询单秒回", "退换货止损"] },
  { id: "cn-smart-manufacturing", name: "智能制造与工厂供应链", sharePct: 14.0, painPoints: ["报价核算链条长", "订单交期跟催", "质检报告归档"] },
  { id: "cn-b2b-industrial-trade", name: "B2B 工业品与外贸出口", sharePct: 12.0, painPoints: ["多语种询盘分级", "样品与物流追踪", "底价护栏"] },
  { id: "cn-fnb-chain", name: "餐饮连锁与新茶饮", sharePct: 10.0, painPoints: ["外卖差评公关", "多店排班对账", "会员复购"] },
  { id: "cn-medical-aesthetic", name: "医美与私立医疗", sharePct: 9.0, painPoints: ["获客成本高", "咨询顾问乱承诺", "广告极限词"] },
  { id: "cn-education-training", name: "教育培训与职教", sharePct: 8.0, painPoints: ["家长群高频问答", "续费提醒", "试听转化"] },
  { id: "cn-realty-home", name: "房产中介与家装家居", sharePct: 8.0, painPoints: ["房源询盘分流", "带看爽约", "工期节点跟催"] },
  { id: "cn-local-life-service", name: "本地生活与到家服务", sharePct: 8.0, painPoints: ["订单改期繁琐", "师傅调度空置", "服务纠纷定损"] },
  { id: "cn-content-mcn", name: "文娱内容与 MCN 机构", sharePct: 7.5, painPoints: ["脚本难产", "商单排期", "数据复盘耗时"] },
  { id: "cn-logistics-crossborder", name: "物流快递与跨境仓配", sharePct: 7.5, painPoints: ["查件重复问答", "异常件主动通知", "对账跑冒滴漏"] },
] satisfies IndustryProfile[];

export const US_TOP10_INDUSTRIES: IndustryProfile[] = [
  { id: "us-healthcare-clinic", name: "医疗与健康服务（诊所/牙科/理疗）", sharePct: 18.0, painPoints: ["HIPAA 病历脱敏", "预约 No-Show", "保险理赔查询"] },
  { id: "us-professional-services", name: "专业服务与咨询（法律/会计）", sharePct: 15.0, painPoints: ["计时计费对账", "文书起草耗时", "客户进度查询"] },
  { id: "us-saas-it", name: "企服 SaaS 与 IT 服务", sharePct: 14.0, painPoints: ["7×24 多语种工单", "续约预警", "SLA 超时督办"] },
  { id: "us-retail-ecommerce", name: "零售与电商（DTC/连锁）", sharePct: 13.0, painPoints: ["WISMO 查单", "退换货止损", "会员唤醒"] },
  { id: "us-finance-insurance", name: "金融服务与保险经纪", sharePct: 11.0, painPoints: ["合规留痕", "保单比对", "高净值跟进"] },
  { id: "us-realty-property", name: "房地产与物业管理", sharePct: 9.0, painPoints: ["租务工单卡顿", "带看排期", "续租提醒"] },
  { id: "us-fnb-chain", name: "餐饮连锁与咖啡茶饮", sharePct: 7.0, painPoints: ["订座 No-Show", "差评公关", "排班对账"] },
  { id: "us-logistics-transport", name: "物流运输与仓储", sharePct: 5.0, painPoints: ["异常件通知", "司机调度", "对账黑洞"] },
  { id: "us-education-training", name: "教育与培训（K12/职教）", sharePct: 4.5, painPoints: ["家长问询洪峰", "调课改期", "续费提醒"] },
  { id: "us-auto-services", name: "汽车销售与维修服务", sharePct: 3.5, painPoints: ["报价核算慢", "维修进度查询", "回厂唤醒"] },
] satisfies IndustryProfile[];

export const UK_TOP10_INDUSTRIES: IndustryProfile[] = [
  { id: "uk-finance-fintech", name: "金融服务与 Fintech", sharePct: 16.0, painPoints: ["FCA 合规留痕", "KYC 背调耗时", "多语种工单"] },
  { id: "uk-legal-professional", name: "法律与专业服务（律所/会计）", sharePct: 15.0, painPoints: ["判例检索慢", "计费对账", "文书起草"] },
  { id: "uk-trade-ecommerce", name: "跨境贸易与电商", sharePct: 13.0, painPoints: ["多语种询盘", "清关物流查单", "VAT 对账"] },
  { id: "uk-private-healthcare", name: "私人医疗与社会照护", sharePct: 12.0, painPoints: ["GDPR 病历脱敏", "预约 No-Show", "照护汇报"] },
  { id: "uk-creative-media", name: "创意文创与媒体制作", sharePct: 10.0, painPoints: ["脚本难产", "客户结案报告", "素材版权核验"] },
  { id: "uk-education", name: "教育与培训（私校/语言）", sharePct: 9.0, painPoints: ["家长问询", "调课改期", "续费提醒"] },
  { id: "uk-realty-letting", name: "房地产与租赁管理", sharePct: 8.0, painPoints: ["维修工单", "看房排期", "押金争议"] },
  { id: "uk-hospitality-tourism", name: "酒店餐饮与旅游", sharePct: 7.0, painPoints: ["预订漏单", "改退单止损", "点评公关"] },
  { id: "uk-manufacturing-engineering", name: "制造与工程服务", sharePct: 6.0, painPoints: ["报价链条长", "交期跟催", "质检归档"] },
  { id: "uk-retail-chain", name: "零售连锁与高端买手店", sharePct: 4.0, painPoints: ["会员唤醒", "库存对账", "VIP 接待脱敏"] },
] satisfies IndustryProfile[];

/** 按国家取行业字典（香港 Top 20 / 其他 Top 10） */
export function industriesForCountry(country: CompassCountry): IndustryProfile[] {
  switch (country) {
    case "hk":
      return HK_TOP20_INDUSTRIES;
    case "cn":
      return CN_TOP10_INDUSTRIES;
    case "us":
      return US_TOP10_INDUSTRIES;
    case "uk":
      return UK_TOP10_INDUSTRIES;
  }
}

/** 按国家 + 行业 ID 查找行业档案 */
export function findIndustry(
  country: CompassCountry,
  industryId: string,
): IndustryProfile | undefined {
  return industriesForCountry(country).find((i) => i.id === industryId);
}

// ── 三大套餐定义 ────────────────────────────────────────────────

export const PACKAGE_DEFINITIONS: PackageDefinition[] = [
  {
    id: "growth_4x",
    name: "4+X 业务增长标准包",
    tagline: "{营销、销售、客服、运营} + X",
    description: "聚焦前线获客、锁单、防退单与门店协同的 40 题标准诊断矩阵",
    modules: ["营销", "销售", "客服", "运营", "X 治理"],
  },
  {
    id: "enterprise_6x",
    name: "6+X 全域企管旗舰包",
    tagline: "{营销、销售、客服、运营、HR、财务} + X",
    description: "在 4+X 基础上新增 HR Agent（人才与组织）与财务 Agent（业财与资金风控）",
    modules: ["营销", "销售", "客服", "运营", "HR", "财务", "X 治理"],
  },
  {
    id: "knowledge_infra",
    name: "企业 AI 知识库与知识图谱基建包",
    tagline: "RAG + Graph 全套离线 ETL 工程底座",
    description: "数据清洗、OCR 版面分析、语义分片、向量化与向量库落库的五阶段工程问卷",
    modules: ["数据源", "清洗", "分片", "向量化", "落库"],
  },
] satisfies PackageDefinition[];

// ── 知识库 ETL 管线配置选项（客户可见文案）────────────────────────

export const KB_ASSET_TYPE_OPTIONS: {
  value: KbAssetType;
  label: string;
  hint: string;
}[] = [
  {
    value: "complex_docs",
    label: "复杂排版文档",
    hint: "PDF 价目表、Word 合同模板、Markdown 技术手册、TXT 日志",
  },
  {
    value: "scans",
    label: "影像与扫描件",
    hint: "历史纸质病历/审计底稿扫描件、手写签字单、证照与发票图片",
  },
  {
    value: "av_media",
    label: "音视频多模态资产",
    hint: "金牌销冠通话录音、门店监控/培训视频、双语语音备忘录",
  },
];

export const KB_CLEANING_OPERATOR_OPTIONS: {
  value: KbCleaningOperator;
  label: string;
  hint: string;
}[] = [
  {
    value: "table_restore",
    label: "A · 复杂跨页表格无损还原",
    hint: "阶梯报价表、财务报表、疗程参数对比表 → 结构化表格",
  },
  {
    value: "formula_preserve",
    label: "B · 公式与专业符号保留",
    hint: "毛利核算公式、医药分子式、精算模型完整提取",
  },
  {
    value: "multilingual_ocr_asr",
    label: "C · 多语种高精度 OCR 与语音转写",
    hint: "繁中/手写体识别；双语语音高精度转写与说话人分离",
  },
  {
    value: "privacy_masking",
    label: "D · 隐私与合规前置清洗",
    hint: "入库前按属地法规自动脱敏身份证/卡号等敏感实体",
  },
];

export const KB_CHUNKING_MODE_OPTIONS: {
  value: KbChunkingMode;
  label: string;
  hint: string;
}[] = [
  {
    value: "semantic",
    label: "模式 A · 语义边界自适应分片",
    hint: "按条款/问答对切分，防止上下文被截断",
  },
  {
    value: "parent_child",
    label: "模式 B · 父子文档层级分片",
    hint: "小块精准检索 + 大块完整上下文回传",
  },
];

export const KB_CHUNK_SIZE_OPTIONS: { value: 256 | 512 | 1024; label: string }[] = [
  { value: 256, label: "256 Token · 细粒度" },
  { value: 512, label: "512 Token · 均衡（推荐）" },
  { value: 1024, label: "1024 Token · 长上下文" },
];

export const KB_VECTOR_STORE_OPTIONS: {
  value: KbVectorStore;
  label: string;
  hint: string;
}[] = [
  {
    value: "pgvector",
    label: "A · PGVector（复用现有数据库）",
    hint: "零额外运维成本，适合中小规模快速上线",
  },
  {
    value: "qdrant_milvus",
    label: "B · Qdrant / Milvus 独立集群",
    hint: "亿级向量、多租户物理隔离与毫秒级检索",
  },
  {
    value: "hybrid_rerank_guardrail",
    label: "C · 混合检索重排护栏",
    hint: "二次精排 + 相似度不足强制拒答转人工，杜绝胡编乱造",
  },
];
