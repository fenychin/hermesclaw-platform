/**
 * Growth Pack 种子数据（CC-1）
 *
 * —— 幂等 upsert（ADR-001 契约6：重复跑不产生重复行）
 * —— 仅 seed「配置类」实体（7 个），供获客/内容工厂向导使用；
 *    运行时实体（Prospect / ProspectAssessment / OutreachDraft / ReferenceAnalysis /
 *    VideoScript / ShotCandidate / ShotSelection / VoiceTrack / MasterVideo /
 *    CoverImage / PerformanceSnapshot）由执行流程产生，不在 seed 阶段预置。
 *
 * 用法：在 prisma/seed.ts 的 main() 中 `await seedGrowth(prisma)`
 */
import type { PrismaClient } from '../apps/web/src/generated/prisma-v3/client'

export async function seedGrowth(prisma: PrismaClient, workspaceId: string): Promise<void> {
  const ws = workspaceId

  // ─── 获客配置 ──────────────────────────────────────────────
  await prisma.icpProfile.upsert({
    where: { id: 'icp-demo-1' },
    update: {},
    create: {
      id: 'icp-demo-1',
      workspaceId: ws,
      name: '北美工业品采购商',
      industry: 'industrial',
      countries: ['US', 'CA', 'MX'],
      companySize: '50-200',
      jobTitles: ['Procurement Manager', 'Sourcing Director'],
      exclusions: [],
    },
  })

  await prisma.complianceProfile.upsert({
    where: { id: 'compliance-demo-1' },
    update: {},
    create: {
      id: 'compliance-demo-1',
      workspaceId: ws,
      name: '标准外贸合规档',
      frequencyControl: { US: 3, EU: 2 },
      regions: ['US', 'EU'],
      suppressionList: [],
      active: true,
    },
  })

  await prisma.sequenceTemplate.upsert({
    where: { id: 'seq-demo-1' },
    update: {},
    create: {
      id: 'seq-demo-1',
      workspaceId: ws,
      name: '首触开发信序列',
      steps: [
        { order: 0, subject: 'Re: [Company] sourcing partnership', body: '...', delayHours: 0 },
        { order: 1, subject: 'Follow-up on [Company]', body: '...', delayHours: 48 },
      ],
    },
  })

  // ─── IP 与生产配置 ─────────────────────────────────────────
  await prisma.personaProfile.upsert({
    where: { id: 'persona-demo-1' },
    update: {},
    create: {
      id: 'persona-demo-1',
      workspaceId: ws,
      type: 'founder',
      name: '老板 IP',
      avatar: null,
      styleTags: ['反常识钩子', '快节奏'],
    },
  })

  await prisma.voiceProfile.upsert({
    where: { id: 'voice-demo-1' },
    update: {},
    create: {
      id: 'voice-demo-1',
      workspaceId: ws,
      name: '老板 IP 音色（已授权）',
      consentRef: 'consent-demo-0001', // 必填：本人授权凭证
      licenseStatus: 'verified',
      language: 'zh-CN',
      quality: 'IVC',
      audioAssetId: null,
    },
  })

  await prisma.brandKit.upsert({
    where: { id: 'brandkit-demo-1' },
    update: {},
    create: {
      id: 'brandkit-demo-1',
      workspaceId: ws,
      name: '默认品牌套件',
      subtitleStyle: { font: 'sans', highlight: 'yellow' },
      watermark: null,
      intro: null,
      outro: null,
    },
  })

  // RenderProfile：与 const_info v2 模型清单同步（5 视频 + 3 图像）
  // unitPrice：视频按每镜候选单价（USD）；图像按每张单价。maxCostPerRun 为单轮熔断上限。
  await prisma.renderProfile.deleteMany({ where: { id: 'render-demo-1' } }) // 清理 v1 旧记录
  const renderProfiles = [
    { id: 'render-video-seedance-2.5', name: 'Seedance 2.5（BytePlus 官方通道）', provider: 'byteplus', model: 'seedance-2.5', tier: 'standard', unitPrice: 0.5, maxCostPerRun: 30 },
    { id: 'render-video-seedance-2.0', name: 'Seedance 2.0（均衡档）', provider: 'byteplus', model: 'seedance-2.0', tier: 'standard', unitPrice: 0.3, maxCostPerRun: 30 },
    { id: 'render-video-minmax-h3', name: 'MinMax H3（指令跟随强）', provider: 'minimax', model: 'minmax-h3', tier: 'standard', unitPrice: 0.4, maxCostPerRun: 30 },
    { id: 'render-video-kling-v3', name: 'Kling V3（中文口型适配）', provider: 'kling', model: 'kling-v3', tier: 'standard', unitPrice: 0.45, maxCostPerRun: 30 },
    { id: 'render-video-veo-3.1', name: 'Veo 3.1（顶级画质）', provider: 'google', model: 'veo-3.1', tier: 'premium', unitPrice: 0.8, maxCostPerRun: 40 },
    { id: 'render-image-gpt-image-2', name: 'GPT Image 2（指令理解最佳）', provider: 'openai', model: 'gpt-image-2', tier: 'standard', unitPrice: 0.12, maxCostPerRun: 10 },
    { id: 'render-image-nano-banana-2', name: 'Nano Banana 2（批量试款）', provider: 'google', model: 'nano-banana-2', tier: 'standard', unitPrice: 0.06, maxCostPerRun: 10 },
    { id: 'render-image-seedream-5-pro', name: 'Seedream-5.0-pro（国产旗舰）', provider: 'byteplus', model: 'seedream-5.0-pro', tier: 'standard', unitPrice: 0.1, maxCostPerRun: 10 },
  ]
  for (const rp of renderProfiles) {
    await prisma.renderProfile.upsert({
      where: { id: rp.id },
      update: {},
      create: { workspaceId: ws, endpoint: null, fallbackChain: [], ...rp },
    })
  }
}
