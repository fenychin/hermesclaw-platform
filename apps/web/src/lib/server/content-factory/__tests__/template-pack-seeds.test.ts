// @vitest-environment node
import fs from "node:fs"
import path from "node:path"
import { describe, it, expect, beforeAll } from "vitest"
import { loadTemplatePackFiles, type TemplatePackFile } from "../template-pack-loader"

/**
 * M2-A 种子模板合同断言（真实 industry-packs 磁盘数据，非 fixture）。
 * spec Prompt 2 验收增补：policy 基线三条存在性断言（12 个种子全量）。
 * 12 分布下限：外贸产品展示 4 / 外贸询盘获客 2 / 电商 UGC 3 / 电商广告图 2 / 创始人 IP 1。
 * 追加 marketing-reference 12 条占位模板（产品静态 8 + 视频类 4）同受合同断言覆盖。
 */
describe("template-pack-seeds（M2-A 种子模板合同）", () => {
  let foreignTrade: TemplatePackFile[]
  let ecommerce: TemplatePackFile[]
  let allSeeds: TemplatePackFile[]

  beforeAll(() => {
    foreignTrade = loadTemplatePackFiles("foreign-trade")
    ecommerce = loadTemplatePackFiles("ecommerce-performance")
    allSeeds = [...foreignTrade, ...ecommerce, ...loadTemplatePackFiles("marketing-reference")]
  })

  function assertPolicyBaseline(seed: TemplatePackFile): void {
    expect(
      seed.policy.copyright.noReferenceReplication,
      `${seed.sourceFile}: 版权基线 noReferenceReplication 必须为 true`,
    ).toBe(true)
    expect(
      Object.keys(seed.policy.brandPresence).length,
      `${seed.sourceFile}: 品牌露出基线至少一条规则`,
    ).toBeGreaterThanOrEqual(1)
    expect(
      seed.policy.humanReviewRequired,
      `${seed.sourceFile}: 人工审批基线 humanReviewRequired 必须为 true（与 R4 对齐）`,
    ).toBe(true)
  }

  it("foreign-trade pack 种子 ≥6：产品展示（product_shot）≥4 + 询盘获客（ugc_video）≥2", () => {
    const productShot = foreignTrade.filter((t) => t.category === "product_shot")
    const inquiryHooks = foreignTrade.filter((t) => t.category === "ugc_video")

    expect(productShot.length).toBeGreaterThanOrEqual(4)
    expect(inquiryHooks.length).toBeGreaterThanOrEqual(2)
  })

  it("ecommerce-performance pack 种子 ≥6：UGC 3 + 广告图 2 + 创始人 IP 1", () => {
    const ugc = ecommerce.filter((t) => t.category === "ugc_video")
    const adImage = ecommerce.filter((t) => t.category === "ad_image")
    const founderIp = ecommerce.filter((t) => t.category === "founder_ip")

    expect(ugc.length).toBeGreaterThanOrEqual(3)
    expect(adImage.length).toBeGreaterThanOrEqual(2)
    expect(founderIp.length).toBeGreaterThanOrEqual(1)
  })

  it("marketing-reference pack 种子 ≥210：首批 12 条 + 206 条参考风格全量转化（数字人IP 归口 founder_ip）", () => {
    const reference = loadTemplatePackFiles("marketing-reference")

    // [长期红线] 首批 12 条 code 必须始终存在（海外营销参考模板基线）
    const codes = new Set(reference.map((t) => t.code))
    for (const code of [
      "mr-ps-hover-hero",
      "mr-ps-metal-texture",
      "mr-ps-chilled-drink",
      "mr-ps-dew-macro",
      "mr-ps-fabric-detail",
      "mr-ps-flatlay-stack",
      "mr-ps-ingredient-hero",
      "mr-ps-lid-lift",
      "mr-vm-fisheye-pop",
      "mr-vm-kinetic-caption",
      "mr-vm-macro-orbit",
      "mr-ugc-howto",
    ]) {
      expect(codes.has(code), `首批参考模板 ${code} 必须存在`).toBe(true)
    }
    // 参考风格全量转化：首批 12 + styles 206 = 218（poster/ugc 等目录全量）
    expect(reference.length).toBeGreaterThanOrEqual(210)
    // 类目分布（参考素材归口后）
    expect(reference.filter((t) => t.category === "product_shot").length).toBeGreaterThanOrEqual(20)
    expect(reference.filter((t) => t.category === "ugc_video").length).toBeGreaterThanOrEqual(10)
    expect(reference.filter((t) => t.category === "ad_image").length).toBeGreaterThanOrEqual(170)
    expect(reference.filter((t) => t.category === "founder_ip").length).toBeGreaterThanOrEqual(8)
    // code 全局唯一（DB @@unique 前提）
    expect(new Set(codes).size).toBe(codes.size)
  })

  it("种子模板总数 ≥12（spec 下限，30-50 扩充记入 M2A 报告 backlog）", () => {
    expect(allSeeds.length).toBeGreaterThanOrEqual(12)
  })

  it("policy 三基线 × 12 种子全量断言（版权 / 品牌露出 / 人工审批）", () => {
    expect(allSeeds.length).toBeGreaterThanOrEqual(12)
    for (const seed of allSeeds) {
      assertPolicyBaseline(seed)
    }
  })

  it("每个种子封面声明来源与说明（placeholder 占位 / marketing-reference 参考封面双形态）", () => {
    for (const seed of allSeeds) {
      expect(seed.cover, `${seed.sourceFile}: 种子模板必须声明 cover`).toBeDefined()
      expect(["placeholder", "reference-local"], `${seed.sourceFile}: cover.source 必须是合法枚举`).toContain(
        seed.cover?.source,
      )
      expect(seed.cover?.note.trim().length ?? 0).toBeGreaterThan(0)
    }
  })

  it("marketing-reference 12 条封面全部为 reference-local 且指向素材库真实文件（待逐一替换）", () => {
    const assetsRoot = path.resolve(
      process.cwd(),
      "..",
      "..",
      "industry-packs",
      "marketing-reference",
      "assets",
    )
    const reference = loadTemplatePackFiles("marketing-reference")
    for (const seed of reference) {
      expect(seed.cover?.source, `${seed.sourceFile}: 参考模板必须为 reference-local 封面`).toBe("reference-local")
      const asset = seed.cover?.referenceAsset
      const video = seed.cover?.referenceVideo
      expect(asset, `${seed.sourceFile}: referenceAsset 必填`).toBeTruthy()
      for (const rel of [asset, video]) {
        if (!rel) continue
        expect(fs.existsSync(path.join(assetsRoot, rel)), `${seed.sourceFile}: 素材库缺文件 ${rel}`).toBe(true)
      }
    }
  })

  it("模板 code 跨 pack 全局唯一（DB @@unique([workspaceId, code]) 导入前提）", () => {
    const codes = allSeeds.map((t) => t.code)
    expect(new Set(codes).size).toBe(codes.length)
  })

  it("每个种子 requiredSlots ≥1 且 outputContract 声明交付物（可执行合同语义）", () => {
    for (const seed of allSeeds) {
      expect(seed.requiredSlots.length, `${seed.sourceFile}: 至少一个必填槽位`).toBeGreaterThanOrEqual(1)
      expect(seed.outputContract.deliverables.length, `${seed.sourceFile}: 至少一种交付物`).toBeGreaterThanOrEqual(1)
    }
  })
})

describe("template-pack-seeds（M6 外贸模板精化，Prompt 8 正文①）", () => {
  let foreignTrade: TemplatePackFile[]
  let ecommerce: TemplatePackFile[]

  beforeAll(() => {
    foreignTrade = loadTemplatePackFiles("foreign-trade")
    ecommerce = loadTemplatePackFiles("ecommerce-performance")
  })

  it("foreign-trade 全部模板声明 policy.compliance 五禁块且文案统一（虚构红线）", () => {
    expect(foreignTrade.length).toBeGreaterThanOrEqual(6)
    const fiveProhibitions = [
      "认证资质（ISO/CE/FDA 等未持有的认证）",
      "客户案例与合作伙伴背书",
      "产能数据",
      "物流时效承诺",
      "产品功效与检测数据",
    ]
    for (const seed of foreignTrade) {
      const compliance = seed.policy.compliance
      expect(compliance, `${seed.sourceFile}: 必须声明 compliance 基线`).toBeDefined()
      expect(compliance?.prohibitedFabrications, `${seed.sourceFile}: 五禁清单须逐字统一`).toEqual(fiveProhibitions)
      expect(compliance?.notes?.trim().length ?? 0, `${seed.sourceFile}: notes 须说明事实来源要求`).toBeGreaterThan(0)
    }
  })

  it("ecommerce 模板未声明 compliance 仍通过加载（additive 可选块向后兼容）", () => {
    for (const seed of ecommerce) {
      expect(seed.policy.compliance, `${seed.sourceFile}: 未声明则保持 undefined`).toBeUndefined()
    }
  })

  it("foreign-trade 全部模板声明 locale 槽位（M6 多语言贯通的模板侧前提）", () => {
    for (const seed of foreignTrade) {
      const slotKeys = [...seed.requiredSlots, ...seed.optionalSlots].map((slot) => slot.key)
      expect(slotKeys, `${seed.sourceFile}: 必须声明 locale 槽位`).toContain("locale")
    }
  })

  it("foreign-trade channels 精化后覆盖外贸主投渠道（含社媒 tiktok/instagram/linkedin）", () => {
    const used = new Set(foreignTrade.flatMap((seed) => seed.channels))
    for (const channel of ["website", "alibaba", "made-in-china", "linkedin", "tiktok", "instagram"] as const) {
      expect(used.has(channel), `外贸包应至少一个模板投放到 ${channel}`).toBe(true)
    }
  })
})
