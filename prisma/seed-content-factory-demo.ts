/**
 * 内容工厂 v2 · M6 外贸终验演示种子（Prompt 8 正文④ 演示种子 + 注入② locale 贯通）
 *
 * —— 幂等 upsert（ADR-001 契约6：重复跑不产生重复行，update:{} 保留用户侧编辑）
 * —— 对齐 spec：docs/content-factory/02-prompt-pack.md §11 Prompt 8
 *    "1 BrandKit(multiLanguageRules) + 2 Product + 1 Campaign(en-US) + 3 Brief + 1 完成链"
 *
 * 与 seed-content-factory.ts（brandkit-cf-demo-1 电商向 zh-CN）互不影响：
 * 本模块独立创建外贸演示链 cf-ft-demo-*，覆盖 Prompt 8 六需求中的三条演示路径：
 *   - 静态完成链（打开即看）：Script(approved) → ApprovalCheckpoint(approved) →
 *     GenerationJob(SUCCEEDED) → PublishTask(PUBLISHED) → PerformanceMetric(mock 回流)
 *   - 可交互演示（Runbook 现场 API）：Brief 2/3 保持 approved 未生产，
 *     现场 generateScript 验证 multiLanguageRules → language_rule 注入
 *
 * 形态对齐（直写静态快照必须与真实服务层产物一致，禁止自造形态）：
 *   - checkpointId = `acp-script-${scriptId}`（buildScriptDecisionCheckpointId）
 *   - triggerReason 运行时值 'brief.decision.review'（枚举键 ≠ 运行时值，M3A §2 教训）
 *   - policySnapshotVersion = 'growth-content-factory-v1'（SCRIPT_DECISION_POLICY_SNAPSHOT_VERSION）
 *   - attribution 冻结快照含 chainComplete（attribution-resolver 产物形态）
 *
 * 前置依赖：seedContentFactoryTemplates 已跑（IndustryPack code='foreign-trade' 与
 * CreativeTemplate ft-* 行必须存在，缺失即 throw 由 seed.ts 外层捕获 warn）。
 *
 * 用法：在 prisma/seed.ts 的 main() 中 `await seedContentFactoryDemo(prisma, wsId)`
 *   （演示数据统一落 ADMIN_SANDBOX_WORKSPACE_ID）
 */
import type { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import { Prisma } from '../apps/web/src/generated/prisma-v3/client'

const BRAND_KIT_ID = 'brandkit-cf-ft-demo-1'
const PRODUCT_VALVE_ID = 'product-cf-ft-demo-1'
const PRODUCT_ACTUATOR_ID = 'product-cf-ft-demo-2'
const CAMPAIGN_ID = 'campaign-cf-ft-demo-1'
const BRIEF_HERO_ID = 'brief-cf-ft-demo-1'
const BRIEF_SCENE_ID = 'brief-cf-ft-demo-2'
const BRIEF_HOOK_ID = 'brief-cf-ft-demo-3'
const SCRIPT_ID = 'script-cf-ft-demo-1'
const CHECKPOINT_ID = `acp-script-${SCRIPT_ID}`
const JOB_ID = 'job-cf-ft-demo-1'
const PUBLISH_TASK_ID = 'publish-cf-ft-demo-1'
const METRIC_ID = 'metric-cf-ft-demo-1'

/** 演示链固定时间戳（幂等稳定，勿用 now()） */
const T_CAMPAIGN = new Date('2026-09-14T08:00:00Z')
const T_BRIEF = new Date('2026-09-14T09:00:00Z')
const T_SCRIPT = new Date('2026-09-15T02:00:00Z')
const T_JOB = new Date('2026-09-15T02:10:00Z')
const T_PUBLISH = new Date('2026-09-15T03:00:00Z')
const T_METRIC_DATE = new Date('2026-09-16T00:00:00Z')

/** M6 演示三镜 storyboard（30s → 4/22/4，对齐 mockScriptProvider splitDurationSec 形态） */
function buildDemoStoryboard(brandKitName: string): Array<Record<string, unknown>> {
  const generationPrompt = [
    `brand: ${brandKitName}`,
    'tone_of_voice: professional',
    'slot product_benefit: PN16 气动蝶阀，0.2 秒快速切断',
    'language_rule: Always address buyers as \'you\' and keep sentences short and direct.',
    'language_rule: End every piece with an inquiry-focused CTA.',
  ].join('\n')
  return [
    {
      shotId: 'ft-shot-1',
      sequence: 1,
      durationSec: 4,
      shotType: 'hook',
      productVisibility: 'partial',
      visualDescription: "Opening hook: still deciding which valve supplier to trust?",
      dialogue: '',
      caption: "Still comparing valve suppliers? Look at the response curve first.",
      audioInstruction: 'Light industrial BGM (licensed), clear voiceover',
      generationPrompt,
      safeArea: 'vertical_full_bleed',
      assetReferences: [],
      approvalStatus: 'approved',
    },
    {
      shotId: 'ft-shot-2',
      sequence: 2,
      durationSec: 22,
      shotType: 'scene_demo',
      productVisibility: 'full',
      visualDescription: 'Scene demo: PN16 pneumatic butterfly valve cutting off flow in 0.2s on a test bench',
      dialogue: 'PN16 pneumatic butterfly valve, 0.2s fast shut-off, 500k cycles tested on our own bench.',
      caption: '0.2s shut-off · 500k cycle bench-tested',
      audioInstruction: 'Voiceover-led, BGM low volume',
      generationPrompt,
      safeArea: 'vertical_full_bleed',
      assetReferences: [],
      approvalStatus: 'approved',
    },
    {
      shotId: 'ft-shot-3',
      sequence: 3,
      durationSec: 4,
      shotType: 'cta',
      productVisibility: 'full',
      visualDescription: 'Call to action: send your spec sheet for a same-week quotation',
      dialogue: '',
      caption: 'Send your spec sheet — same-week quotation.',
      audioInstruction: 'BGM fade-out with closing voiceover',
      generationPrompt,
      safeArea: 'vertical_full_bleed',
      assetReferences: [],
      approvalStatus: 'approved',
    },
  ]
}

export async function seedContentFactoryDemo(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<void> {
  const ws = workspaceId

  // ─── 前置依赖（fail-fast：模板种子未跑则本模块无法成立）─────────────
  const ftPack = await prisma.industryPack.findUnique({ where: { code: 'foreign-trade' } })
  if (!ftPack) {
    throw new Error("演示种子前置缺失：IndustryPack code='foreign-trade' 不存在（请先跑 seedContentFactoryTemplates）")
  }
  const heroTemplate = await prisma.creativeTemplate.findUnique({
    where: { workspaceId_code: { workspaceId: ws, code: 'ft-product-hero-01' } },
  })
  if (!heroTemplate) {
    throw new Error("演示种子前置缺失：CreativeTemplate code='ft-product-hero-01' 不存在（请先跑 seedContentFactoryTemplates）")
  }

  // ─── 1 个外贸演示 BrandKit（含 M6 multiLanguageRules，注入②）────────
  // brandKitContextSchema 形态：multiLanguageRules 为 locale 键控规则清单（z.record 非空键 → 非空规则数组）
  const brandKitName = 'Acme Flow Control 出海品牌'
  await prisma.brandKit.upsert({
    where: { id: BRAND_KIT_ID },
    update: {}, // 保留用户在 UI 中的后续编辑（同 seed-content-factory 约定）
    create: {
      id: BRAND_KIT_ID,
      workspaceId: ws,
      name: brandKitName,
      description:
        '内容工厂 M6 外贸演示品牌：流体控制设备 B2B 出海（北美/欧洲工业买家），主打快速响应与真实测试数据口径。',
      targetMarkets: ['US', 'DE', 'MX'],
      toneOfVoice: 'professional',
      primaryColor: '#0F766E',
      secondaryColor: '#F59E0B',
      // 发布门禁三必填（PUBLISH_BRAND_REQUIRED_FIELDS）之一：logoUrl 必须非空，否则 publish 403
      logoUrl: 'https://acme-flow.example.com/brand/acme-logo.svg',
      // M6 注入②：按 locale 键控的多语言文案规则（script-factory 按 campaign.locale 选取注入 prompt）
      multiLanguageRules: {
        'en-US': [
          "Always address buyers as 'you' and keep sentences short and direct.",
          'End every piece with an inquiry-focused CTA.',
        ],
        'zh-CN': ['面向海外买家的中文内部文案统一使用第二人称，语气克制不夸大。'],
      } as unknown as Prisma.InputJsonValue,
      disallowedTerms: ['最便宜', '国家级', 'NO.1', '永久保用'],
      sensitiveClaims: ['医用级', '治疗'],
      complianceNotes:
        'M6 五禁基线：不虚构认证资质/客户案例/产能数据/物流时效承诺/产品功效检测数据；能力表述以自有实测口径为准。',
      defaultLocale: 'en-US',
      subtitleStyle: { font: 'sans', highlight: 'yellow' },
      watermark: null,
      intro: null,
      outro: null,
    },
  })

  // ─── 2 个外贸演示 Product（挂 BRAND_KIT_ID）──────────────────────
  await prisma.product.upsert({
    where: { id: PRODUCT_VALVE_ID },
    update: {},
    create: {
      id: PRODUCT_VALVE_ID,
      workspaceId: ws,
      brandKitId: BRAND_KIT_ID,
      name: 'PN16 气动蝶阀 AV-330',
      sku: 'ACME-AV330',
      category: '流体控制阀门',
      productUrl: 'https://acme-flow.example.com/products/av330',
      priceRange: '$45 - $120',
      sellingPoints: [
        '0.2 秒快速切断，自有台架 50 万次循环实测',
        'PN16 压力等级，DN50-DN200 全口径覆盖',
        '对夹式安装，替换旧阀免改管道',
      ],
      targetUsers: ['工业设备集成商', '水处理工程承包商', 'MRO 采购经理'],
      useCases: ['产线气源快速切断', '污水处理曝气支路启闭', '罐区进出料隔离'],
      cta: 'Send your spec sheet for a same-week quotation',
      regionLanguage: 'US/en',
    },
  })

  await prisma.product.upsert({
    where: { id: PRODUCT_ACTUATOR_ID },
    update: {},
    create: {
      id: PRODUCT_ACTUATOR_ID,
      workspaceId: ws,
      brandKitId: BRAND_KIT_ID,
      name: '电动执行器 EB-500',
      sku: 'ACME-EB500',
      category: '阀门执行器',
      productUrl: 'https://acme-flow.example.com/products/eb500',
      priceRange: '$180 - $420',
      sellingPoints: [
        'IP67 防护，户外仪表风环境免维护运行',
        '内置过力矩保护与断电手动操作',
        'Modbus 标准协议，接入现有 DCS 免网关',
      ],
      targetUsers: ['自动化集成商', '电站辅机检修方', '市政水务运营方'],
      useCases: ['远控阀门开关位调节', '无人泵站轮巡启停', '老旧产线电动化改造'],
      cta: 'Request the wiring diagram and lead time',
      regionLanguage: 'DE/en',
    },
  })

  // ─── 1 个外贸演示 Campaign（en-US，M6 locale 贯通演示载体）─────────
  await prisma.campaign.upsert({
    where: { id: CAMPAIGN_ID },
    update: {},
    create: {
      id: CAMPAIGN_ID,
      workspaceId: ws,
      brandKitId: BRAND_KIT_ID,
      industryPackId: ftPack.id,
      name: 'Acme 流体控制北美询盘季（M6 演示）',
      description: 'M6 外贸终验演示 Campaign：en-US 询盘获取，演示 multiLanguageRules → language_rule 注入全链。',
      businessGoal: 'lead_generation',
      targetAudience: '北美工业设备集成商与 MRO 采购经理（20-200 人企业）',
      productIds: [PRODUCT_VALVE_ID, PRODUCT_ACTUATOR_ID] as unknown as Prisma.InputJsonValue,
      channels: ['website', 'linkedin'] as unknown as Prisma.InputJsonValue,
      locale: 'en-US',
      budgetRange: '$500 - $2000',
      deadline: new Date('2026-10-31T23:59:59Z'),
      status: 'IN_PRODUCTION',
      version: 1,
      createdBy: 'seed-script',
      createdAt: T_CAMPAIGN,
      updatedAt: T_CAMPAIGN,
    },
  })

  // ─── 3 个 approved CreativeBrief（1 条已走完生产链 + 2 条现场演示用）──
  const briefs = [
    {
      id: BRIEF_HERO_ID,
      briefNo: 1,
      templateCode: 'ft-product-hero-01',
      creativeAngle: '响应速度对比：0.2 秒切断 vs 行业常规',
      hook: "Still comparing valve suppliers? Look at the response curve first.",
      keyMessage: 'PN16 气动蝶阀，0.2 秒快速切断，自有台架 50 万次循环实测',
      proof: '自有台架 50 万次循环实测（测试视频可现场复现）',
      cta: 'Send your spec sheet for a same-week quotation',
      riskNotes: '五禁自查通过：仅陈述自有台架实测，无认证/案例/产能/时效承诺表述',
      productVersion: 1,
    },
    {
      id: BRIEF_SCENE_ID,
      briefNo: 2,
      templateCode: 'ft-product-scene-02',
      creativeAngle: '场景代入：水处理曝气支路的日常启闭',
      hook: "Your aeration branch valves open twice a day. How long do they last?",
      keyMessage: '对夹式安装替换旧阀，免改管道，日常启闭 50 万次实测口径',
      proof: '安装前后对比演示（现场可复现的替换流程）',
      cta: 'Request the retrofit checklist',
      riskNotes: '五禁自查通过：场景演示不引用客户案例',
      productVersion: 1,
    },
    {
      id: BRIEF_HOOK_ID,
      briefNo: 3,
      templateCode: 'ft-inquiry-hook-05',
      creativeAngle: '采购疑问切入：MOQ 与交期如何答复',
      hook: "What's the real MOQ for DN50-DN200 butterfly valves?",
      keyMessage: '标准口径直接答复 MOQ 与报价流程，引导 RFQ',
      proof: '报价流程说明（Sales 现场可答复口径）',
      cta: 'Send an RFQ — we reply with the standard answer sheet',
      riskNotes: '五禁自查通过：不承诺具体交期天数，答复口径走 RFQ 流程',
      productVersion: 1,
    },
  ]
  for (const b of briefs) {
    const template = await prisma.creativeTemplate.findUnique({
      where: { workspaceId_code: { workspaceId: ws, code: b.templateCode } },
    })
    if (!template) {
      throw new Error(`演示种子前置缺失：CreativeTemplate code='${b.templateCode}' 不存在（请先跑 seedContentFactoryTemplates）`)
    }
    await prisma.creativeBrief.upsert({
      where: { campaignId_briefNo: { campaignId: CAMPAIGN_ID, briefNo: b.briefNo } },
      update: {},
      create: {
        id: b.id,
        workspaceId: ws,
        campaignId: CAMPAIGN_ID,
        productId: PRODUCT_VALVE_ID,
        templateId: template.id,
        briefNo: b.briefNo,
        creativeAngle: b.creativeAngle,
        hook: b.hook,
        keyMessage: b.keyMessage,
        proof: b.proof,
        cta: b.cta,
        riskNotes: b.riskNotes,
        channelSpec: {
          channel: 'website',
          format: b.templateCode === 'ft-product-hero-01' ? '1:1' : '9:16',
          durationHint: '15-30s',
        } as unknown as Prisma.InputJsonValue,
        strategyOutput: {
          contentGoal: 'lead_generation',
          targetAudience: '北美工业设备集成商与 MRO 采购经理',
          recommendedTemplate: b.templateCode,
          hotReferenceSummary: null,
          note: 'M6 演示静态快照（对齐 strategyOutput 形态，非真实策略调用产物）',
        } as unknown as Prisma.InputJsonValue,
        strategyProvider: 'mock',
        strategyProviderVersion: 'mock-v1',
        inputProductVersion: b.productVersion,
        inputBrandKitVersion: 1,
        templateVersion: template.version,
        status: 'approved',
        createdBy: 'seed-script',
        version: 1,
        createdAt: T_BRIEF,
        updatedAt: T_BRIEF,
      },
    })
  }

  // ─── 静态完成链 ①：approved VideoScript（storyboard + language_rule 注入演示）──
  await prisma.videoScript.upsert({
    where: { id: SCRIPT_ID },
    update: {},
    create: {
      id: SCRIPT_ID,
      workspaceId: ws,
      workflowRunId: null,
      personaProfileId: '',
      storyboard: buildDemoStoryboard(brandKitName) as unknown as Prisma.InputJsonValue,
      cta: 'Send your spec sheet for a same-week quotation',
      platformVariants: {} as unknown as Prisma.InputJsonValue,
      evidenceRefs: [] as unknown as Prisma.InputJsonValue,
      version: '1',
      campaignId: CAMPAIGN_ID,
      briefId: BRIEF_HERO_ID,
      templateId: heroTemplate.id,
      productId: PRODUCT_VALVE_ID,
      brandKitId: BRAND_KIT_ID,
      language: 'en-US',
      title: "Acme Flow Control | 0.2s shut-off pneumatic butterfly valve",
      voiceover: [
        "Still comparing valve suppliers? Look at the response curve first.",
        'PN16 pneumatic butterfly valve, 0.2s fast shut-off, 500k cycles tested on our own bench.',
        'Send your spec sheet for a same-week quotation.',
      ].join('\n'),
      captions: [
        "Still comparing valve suppliers? Look at the response curve first.",
        '0.2s shut-off · 500k cycle bench-tested',
        'Send your spec sheet — same-week quotation.',
      ] as unknown as Prisma.InputJsonValue,
      publishCopy: [
        "Still comparing valve suppliers? Look at the response curve first.",
        'PN16 pneumatic butterfly valve: 0.2s fast shut-off, 500k cycles bench-tested.',
        'Send your spec sheet for a same-week quotation.',
      ].join('\n'),
      tags: ['#flowcontrol', '#valve', '#B2B'] as unknown as Prisma.InputJsonValue,
      reviewNotes: null,
      status: 'approved',
      targetDurationSec: 30,
      scriptProvider: 'mock',
      scriptProviderVersion: 'mock-v1',
      referenceAnalysisSnapshot: Prisma.JsonNull,
      createdAt: T_SCRIPT,
      updatedAt: T_SCRIPT,
    },
  })

  // ─── 静态完成链 ②：approved ApprovalCheckpoint（形态对齐 createScriptDecisionCheckpoint）──
  await prisma.approvalCheckpoint.upsert({
    where: { checkpointId: CHECKPOINT_ID },
    update: {},
    create: {
      checkpointId: CHECKPOINT_ID,
      workspaceId: ws,
      taskId: null,
      workflowRunId: null,
      proposalId: null,
      decision: 'approved',
      // 运行时值（枚举键 ≠ 运行时值，M3A §2 教训）
      triggerReason: 'brief.decision.review',
      riskLevel: 'medium',
      automationLevel: 'L2',
      actionSummary: `内容工厂脚本整体审批：Acme Flow Control | 0.2s shut-off pneumatic butterfly valve（3 镜头 / 30s）`,
      inputSnapshot: {
        targetKind: 'script',
        scriptId: SCRIPT_ID,
        campaignId: CAMPAIGN_ID,
        briefId: BRIEF_HERO_ID,
        shotCount: 3,
      } as unknown as Prisma.InputJsonValue,
      policySnapshotVersion: 'growth-content-factory-v1',
      entityType: 'script',
      entityId: SCRIPT_ID,
      requestedBy: 'seed-script',
      decidedBy: 'seed-script',
      decidedAt: T_SCRIPT,
      reviewComment: 'M6 演示链静态快照：三镜时长 4/22/4 合计 30s，五禁自查通过',
      expiresAt: new Date(T_SCRIPT.getTime() + 7 * 24 * 60 * 60 * 1000),
      createdAt: T_SCRIPT,
      updatedAt: T_SCRIPT,
    },
  })

  // ─── 静态完成链 ③：SUCCEEDED GenerationJob（deterministic-mock 零成本）──
  await prisma.generationJob.upsert({
    where: { workspaceId_idempotencyKey: { workspaceId: ws, idempotencyKey: `${JOB_ID}:video` } },
    update: {},
    create: {
      id: JOB_ID,
      workspaceId: ws,
      idempotencyKey: `${JOB_ID}:video`,
      campaignId: CAMPAIGN_ID,
      scriptId: SCRIPT_ID,
      shotId: 'ft-shot-2',
      templateId: heroTemplate.id,
      templateVersion: heroTemplate.version,
      jobType: 'video',
      provider: 'deterministic-mock',
      model: 'mock-video-v1',
      inputSnapshot: {
        compiledPrompt: 'Scene demo: PN16 pneumatic butterfly valve cutting off flow in 0.2s on a test bench',
        inputVersionSnapshot: { scriptVersion: '1', templateVersion: heroTemplate.version },
        providerOptions: { durationSec: 22, aspectRatio: '9:16' },
      } as unknown as Prisma.InputJsonValue,
      status: 'SUCCEEDED',
      costEstimate: 0,
      actualCost: 0,
      outputAssetIds: [] as unknown as Prisma.InputJsonValue,
      retryCount: 0,
      startedAt: T_JOB,
      finishedAt: T_JOB,
      createdBy: 'seed-script',
      createdAt: T_JOB,
      updatedAt: T_JOB,
    },
  })

  // ─── 静态完成链 ④：PUBLISHED PublishTask（mock 渠道回执）────────────
  await prisma.publishTask.upsert({
    where: { id: PUBLISH_TASK_ID },
    update: {},
    create: {
      id: PUBLISH_TASK_ID,
      workspaceId: ws,
      campaignId: CAMPAIGN_ID,
      scriptId: SCRIPT_ID,
      brandKitId: BRAND_KIT_ID,
      title: "Acme Flow Control | 0.2s shut-off pneumatic butterfly valve",
      caption: [
        "Still comparing valve suppliers? Look at the response curve first.",
        'PN16 pneumatic butterfly valve: 0.2s fast shut-off, 500k cycles bench-tested.',
        'Send your spec sheet for a same-week quotation.',
      ].join('\n'),
      hashtags: ['#flowcontrol', '#valve', '#B2B'] as unknown as Prisma.InputJsonValue,
      locale: 'en-US',
      channel: 'mock',
      scheduledAt: T_PUBLISH,
      status: 'PUBLISHED',
      exportPackageUrl: null,
      externalReference: {
        provider: 'mock',
        receiptId: 'mft-cf-ft-demo-1',
        status: 'posted',
        postedUrl: 'https://demo.acme-flow.example.com/posts/mft-cf-ft-demo-1',
        finishedAt: T_PUBLISH.toISOString(),
      } as unknown as Prisma.InputJsonValue,
      retryCount: 0,
      createdBy: 'seed-script',
      updatedBy: 'seed-script',
      createdAt: T_PUBLISH,
      updatedAt: T_PUBLISH,
    },
  })

  // ─── 静态完成链 ⑤：PerformanceMetric（mock 回流 + attribution 冻结快照）──
  const impressions = 12400
  const clicks = 322
  await prisma.performanceMetric.upsert({
    where: { publishTaskId_metricDate_source: { publishTaskId: PUBLISH_TASK_ID, metricDate: T_METRIC_DATE, source: 'mock' } },
    update: {},
    create: {
      id: METRIC_ID,
      workspaceId: ws,
      publishTaskId: PUBLISH_TASK_ID,
      metricDate: T_METRIC_DATE,
      impressions,
      views: 8680,
      watch3sRate: 0.62,
      completionRate: 0.41,
      clicks,
      ctr: clicks / impressions,
      engagements: 289,
      leads: 17,
      conversions: 0,
      revenue: 0,
      source: 'mock',
      rawPayload: {
        provider: 'deterministic-mock-metrics',
        params: { seed: 'cf-ft-demo-1', metricDate: '2026-09-16' },
      } as unknown as Prisma.InputJsonValue,
      attribution: {
        templateId: heroTemplate.id,
        templateVersion: heroTemplate.version,
        briefId: BRIEF_HERO_ID,
        creativeAngle: '响应速度对比：0.2 秒切断 vs 行业常规',
        hook: "Still comparing valve suppliers? Look at the response curve first.",
        channel: 'mock',
        locale: 'en-US',
        assets: [],
        links: [
          { hop: 'publishTask', resolved: true },
          { hop: 'videoScript', resolved: true },
          { hop: 'creativeBrief', resolved: true },
          { hop: 'template', resolved: true },
        ],
        chainComplete: true,
      } as unknown as Prisma.InputJsonValue,
      importedBy: 'seed-script',
      createdAt: T_PUBLISH,
      updatedAt: T_PUBLISH,
    },
  })
}
