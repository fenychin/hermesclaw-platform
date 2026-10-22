/**
 * 内容工厂 v2 · M1 种子数据（m1-7）
 *
 * —— 幂等 upsert（ADR-001 契约6：重复跑不产生重复行）
 * —— 对齐 spec：docs/content-factory/02-prompt-pack.md §4 Prompt 1
 *    "提供至少 1 个演示 BrandKit、2 个 Product、5 个 Asset 种子数据"
 *
 * 与 seed-growth.ts 的 brandkit-demo-1（视频向「默认品牌套件」）互不影响：
 * 本模块独立创建内容工厂演示套件 brandkit-cf-demo-1，Product/Asset 均挂其下。
 *
 * Asset 演示集刻意覆盖三种 licenseStatus，用于演示 assertAssetUsable 硬门禁：
 *   declared ×3 / undecided ×1 / rejected ×1
 *   （undecided 与 rejected 两条不可进入 P4/P5 生产任务）
 *
 * 用法：在 prisma/seed.ts 的 main() 中 `await seedContentFactory(prisma, wsId)`
 *   （与 seed-growth 相同模式，演示数据统一落 ADMIN_SANDBOX_WORKSPACE_ID）
 */
import type { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'

const BRAND_KIT_ID = 'brandkit-cf-demo-1'
const PRODUCT_IE200_ID = 'product-cf-demo-1'
const PRODUCT_DC150_ID = 'product-cf-demo-2'

export async function seedContentFactory(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<void> {
  const ws = workspaceId

  // ─── 1 个演示 BrandKit ─────────────────────────────────────
  // subtitleStyle 为旧版视频链路必填字段（Json），沿用 seed-growth 的形状；
  // 其余为 M1 内容工厂新增字段（description/disallowedTerms/...）。
  await prisma.brandKit.upsert({
    where: { id: BRAND_KIT_ID },
    update: {}, // 保留用户在 UI 中的后续编辑（同 seed-growth 约定）
    create: {
      id: BRAND_KIT_ID,
      workspaceId: ws,
      name: 'Acme Industrial 出海品牌',
      description:
        '内容工厂演示品牌：北美工业品 B2B 出海，主打工厂直供与合规卖点。',
      targetMarkets: ['US', 'CA', 'DE'],
      toneOfVoice: '专业可靠、数据说话、克制不夸大',
      primaryColor: '#1D4ED8',
      secondaryColor: '#F59E0B',
      logoUrl: null,
      // 与 checkBrandCompliance（m1-4）联动的禁用词演示集（中英混合）
      disallowedTerms: ['最便宜', '国家级', 'NO.1', '永久保用'],
      sensitiveClaims: ['医用级', '治疗'],
      complianceNotes:
        '绝对化用语一律禁用；涉及认证/检测声明须附证书编号后使用。',
      defaultLocale: 'zh-CN',
      subtitleStyle: { font: 'sans', highlight: 'yellow' },
      watermark: null,
      intro: null,
      outro: null,
    },
  })

  // ─── 2 个演示 Product（必须挂 BrandKit：brandKitId 必填硬约束）───
  await prisma.product.upsert({
    where: { id: PRODUCT_IE200_ID },
    update: {},
    create: {
      id: PRODUCT_IE200_ID,
      workspaceId: ws,
      brandKitId: BRAND_KIT_ID,
      name: '工业内窥镜 IE200',
      sku: 'ACME-IE200',
      category: '工业检测设备',
      productUrl: 'https://acme.example.com/products/ie200',
      priceRange: '$89 - $129',
      // sellingPoints 为 P3/P4 内容生成的事实主张来源（spec 注释约定）
      sellingPoints: [
        '1080P 防水探头，6 小时连续作业',
        'IP67 整机防水，管道/引擎/墙体三场景通吃',
        'WiFi 直连手机 App，即拍即传即判',
      ],
      targetUsers: ['设备巡检工程师', '汽修连锁门店', '家政管道服务商'],
      useCases: ['产线例行巡检留档', '发动机积碳与缸壁检查', '下水管道堵塞点定位'],
      cta: '索取样机试用',
      regionLanguage: 'US/en',
    },
  })

  await prisma.product.upsert({
    where: { id: PRODUCT_DC150_ID },
    update: {},
    create: {
      id: PRODUCT_DC150_ID,
      workspaceId: ws,
      brandKitId: BRAND_KIT_ID,
      name: '智能数显卡尺 DC150',
      sku: 'ACME-DC150',
      category: '精密测量工具',
      productUrl: 'https://acme.example.com/products/dc150',
      priceRange: '$19.9 - $29.9',
      sellingPoints: [
        '0.01mm 分辨率，不锈钢机身',
        'IP54 防溅水，车间级耐用',
        'mm/inch 一键切换，带数据保持',
      ],
      targetUsers: ['五金加工坊', '质检实验室', 'DIY 爱好者'],
      useCases: ['来料零件抽检', '内径/深度/台阶三用测量'],
      cta: '批发询价',
      regionLanguage: 'DE/de',
    },
  })

  // ─── 5 个演示 Asset（覆盖三种 licenseStatus）────────────────
  const assets = [
    {
      id: 'asset-cf-demo-1',
      productId: PRODUCT_IE200_ID,
      fileName: 'ie200-probe-closeup-01.jpg',
      fileType: 'image/jpeg',
      fileSize: 812345,
      fileUrl: '/uploads/demo/ie200-probe-closeup-01.jpg',
      purpose: '产品特写主图',
      source: 'brand-self-shot',
      licenseStatus: 'declared',
      licenseNote: '自有摄影师拍摄，物权与肖像授权书 #ACME-IMG-2026-011 已归档',
    },
    {
      id: 'asset-cf-demo-2',
      productId: PRODUCT_IE200_ID,
      fileName: 'ie200-factory-floor-15s.mp4',
      fileType: 'video/mp4',
      fileSize: 24500000,
      fileUrl: '/uploads/demo/ie200-factory-floor-15s.mp4',
      purpose: '工厂实拍短视频',
      source: 'brand-self-shot',
      licenseStatus: 'declared',
      licenseNote: '工厂自有素材，授权链路完整',
    },
    {
      id: 'asset-cf-demo-3',
      productId: PRODUCT_IE200_ID,
      fileName: 'ie200-user-unboxing-04.jpg',
      fileType: 'image/jpeg',
      fileSize: 733120,
      fileUrl: null,
      purpose: '用户开箱实拍',
      source: 'customer-contributed',
      licenseStatus: 'undecided',
      licenseNote: '客户微信提供，授权凭证待补签（assertAssetUsable 将拒绝）',
    },
    {
      id: 'asset-cf-demo-4',
      productId: null, // 仅挂 BrandKit，不挂具体商品
      fileName: 'acme-logo-dark.svg',
      fileType: 'image/svg+xml',
      fileSize: 18400,
      fileUrl: '/uploads/demo/acme-logo-dark.svg',
      purpose: '品牌 Logo（深色底）',
      source: 'designer-deliverable',
      licenseStatus: 'declared',
      licenseNote: '设计师交付合同 #ACME-DSN-2026-003 含完整版权转让',
    },
    {
      id: 'asset-cf-demo-5',
      productId: PRODUCT_DC150_ID,
      fileName: 'competitor-ad-screenshot.jpg',
      fileType: 'image/jpeg',
      fileSize: 421990,
      fileUrl: null,
      purpose: '竞品广告参考（仅内部）',
      source: 'competitor-reference',
      licenseStatus: 'rejected',
      licenseNote: '竞品广告截图存在版权风险，硬门禁必须拒绝，禁止用于生产',
    },
  ]
  for (const a of assets) {
    await prisma.asset.upsert({
      where: { id: a.id },
      update: {},
      create: {
        id: a.id,
        workspaceId: ws,
        brandKitId: BRAND_KIT_ID,
        ...a,
      },
    })
  }
}
