/**
 * Compass 行业字典 → GICS 映射（B11 行业无关底座）
 *
 * 底座只保留「行业无关的诊断引擎」；行业分类统一收敛到 GICS 11 个 Sector。
 * 行业包 manifest 的 `gics` 字段与本映射使用同一套 sector 键，便于：
 *   - 诊断结果 → 推荐能力包（按 GICS 匹配）
 *   - 行业包分类 → 展示/筛选（官方插件 vs 行业包）
 *
 * 注意：本文件只是公共分类元数据，不含任何具体行业业务数据。
 */

export const GICS_SECTORS = [
  { sector: "energy", sectorName: "能源", nameEn: "Energy" },
  { sector: "materials", sectorName: "原材料", nameEn: "Materials" },
  { sector: "industrials", sectorName: "工业", nameEn: "Industrials" },
  { sector: "consumer-discretionary", sectorName: "可选消费", nameEn: "Consumer Discretionary" },
  { sector: "consumer-staples", sectorName: "日常消费", nameEn: "Consumer Staples" },
  { sector: "health-care", sectorName: "医疗保健", nameEn: "Health Care" },
  { sector: "financials", sectorName: "金融", nameEn: "Financials" },
  { sector: "information-technology", sectorName: "信息技术", nameEn: "Information Technology" },
  { sector: "communication-services", sectorName: "通信服务", nameEn: "Communication Services" },
  { sector: "utilities", sectorName: "公用事业", nameEn: "Utilities" },
  { sector: "real-estate", sectorName: "房地产", nameEn: "Real Estate" },
] as const

export type GicsSector = (typeof GICS_SECTORS)[number]["sector"]

export interface GicsClassification {
  sector: GicsSector
  sectorName: string
  industryGroup: string
  vertical: string
}

const S = Object.fromEntries(GICS_SECTORS.map((s) => [s.sector, s])) as Record<
  GicsSector,
  (typeof GICS_SECTORS)[number]
>

function gics(
  sector: GicsSector,
  industryGroup: string,
  vertical: string,
): GicsClassification {
  return { sector, sectorName: S[sector].sectorName, industryGroup, vertical }
}

/** Compass 细分行业（country-industry-const 的 50 个行业）→ GICS */
export const INDUSTRY_GICS_MAP: Record<string, GicsClassification> = {
  // 香港 Top 20
  "hk-specialty-clinic": gics("health-care", "医疗保健服务", "专科医疗"),
  "hk-medical-aesthetic": gics("health-care", "医疗保健服务", "医学美容"),
  "hk-tcm-physio": gics("health-care", "医疗保健服务", "中医理疗"),
  "hk-tcsp-corporate-services": gics("industrials", "专业服务", "企业服务"),
  "hk-trade-logistics": gics("industrials", "贸易公司与分销商", "商贸物流"),
  "hk-ifa-wealth": gics("financials", "资本市场", "财富管理"),
  "hk-legal-immigration": gics("industrials", "专业服务", "法律移民"),
  "hk-fnb-group": gics("consumer-discretionary", "酒店餐饮与休闲", "餐饮集团"),
  "hk-property-agency": gics("real-estate", "房地产管理与开发", "房产中介"),
  "hk-retail-pharmacy": gics("consumer-staples", "日常消费品分销与零售", "零售药房"),
  "hk-fitness-wellness": gics("consumer-discretionary", "休闲产品与服务", "健身康养"),
  "hk-education": gics("consumer-discretionary", "多元化消费者服务", "教育"),
  "hk-fintech-virtual-asset": gics("financials", "金融服务", "虚拟资产"),
  "hk-hotel-travel": gics("consumer-discretionary", "酒店餐饮与休闲", "酒店旅游"),
  "hk-hr-agency": gics("industrials", "专业服务", "人力资源"),
  "hk-marketing-mcn": gics("communication-services", "媒体与娱乐", "营销 MCN"),
  "hk-care-home": gics("health-care", "医疗保健服务", "养老照护"),
  "hk-pet-care": gics("consumer-discretionary", "多元化消费者服务", "宠物服务"),
  "hk-interior-renovation": gics("consumer-discretionary", "家庭耐用消费品", "家装"),
  "hk-luxury-jewelry": gics("consumer-discretionary", "专业零售", "奢侈品"),

  // 中国内地 Top 10
  "cn-ecommerce-livestream": gics("consumer-discretionary", "综合零售", "电商直播"),
  "cn-smart-manufacturing": gics("industrials", "机械制造", "智能制造"),
  "cn-b2b-industrial": gics("industrials", "贸易公司与分销商", "商贸流通"),
  "cn-fnb-chain": gics("consumer-discretionary", "酒店餐饮与休闲", "餐饮连锁"),
  "cn-medical-aesthetic": gics("health-care", "医疗保健服务", "医学美容"),
  "cn-education-training": gics("consumer-discretionary", "多元化消费者服务", "教育培训"),
  "cn-realty-home": gics("real-estate", "房地产管理与开发", "房产家装"),
  "cn-local-life-service": gics("consumer-discretionary", "多元化消费者服务", "本地生活"),
  "cn-content-mcn": gics("communication-services", "媒体与娱乐", "内容 MCN"),
  "cn-logistics-crossborder": gics("industrials", "航空货运与物流", "物流仓配"),

  // 美国 Top 10
  "us-healthcare-clinic": gics("health-care", "医疗保健服务", "医疗健康"),
  "us-professional-services": gics("industrials", "专业服务", "专业咨询"),
  "us-saas-it": gics("information-technology", "软件与服务", "SaaS IT"),
  "us-retail-ecommerce": gics("consumer-discretionary", "综合零售", "零售电商"),
  "us-finance-insurance": gics("financials", "保险", "金融保险"),
  "us-realty-property": gics("real-estate", "房地产管理与开发", "房地产"),
  "us-fnb-chain": gics("consumer-discretionary", "酒店餐饮与休闲", "餐饮连锁"),
  "us-logistics-transport": gics("industrials", "航空货运与物流", "物流运输"),
  "us-education-training": gics("consumer-discretionary", "多元化消费者服务", "教育培训"),
  "us-auto-services": gics("consumer-discretionary", "汽车", "汽车服务"),

  // 英国 Top 10
  "uk-finance-fintech": gics("financials", "金融服务", "金融科技"),
  "uk-legal-professional": gics("industrials", "专业服务", "法律服务"),
  "uk-trade-ecommerce": gics("industrials", "贸易公司与分销商", "贸易电商"),
  "uk-private-healthcare": gics("health-care", "医疗保健服务", "私立医疗"),
  "uk-creative-media": gics("communication-services", "媒体与娱乐", "创意媒体"),
  "uk-education": gics("consumer-discretionary", "多元化消费者服务", "教育"),
  "uk-realty-letting": gics("real-estate", "房地产管理与开发", "租赁管理"),
  "uk-hospitality-tourism": gics("consumer-discretionary", "酒店餐饮与休闲", "酒店旅游"),
  "uk-manufacturing-engineering": gics("industrials", "机械制造", "制造工程"),
  "uk-retail-chain": gics("consumer-staples", "日常消费品分销与零售", "零售连锁"),
}

export function getGicsForIndustry(industryId: string): GicsClassification | null {
  return INDUSTRY_GICS_MAP[industryId] ?? null
}

/** 校验一组行业 id 的 GICS 覆盖率（供测试/诊断数据自检） */
export function checkGicsCoverage(industryIds: string[]): {
  missing: string[]
  invalid: string[]
  sectors: GicsSector[]
} {
  const validSectors = new Set(GICS_SECTORS.map((s) => s.sector))
  const missing: string[] = []
  const invalid: string[] = []
  const sectors = new Set<GicsSector>()
  for (const id of industryIds) {
    const mapping = INDUSTRY_GICS_MAP[id]
    if (!mapping) {
      missing.push(id)
      continue
    }
    if (!validSectors.has(mapping.sector)) invalid.push(id)
    else sectors.add(mapping.sector)
  }
  return { missing, invalid, sectors: Array.from(sectors) }
}
