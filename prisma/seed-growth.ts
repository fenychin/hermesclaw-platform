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

export async function seedGrowth(prisma: PrismaClient): Promise<void> {
  const ws = 'default'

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

  await prisma.renderProfile.upsert({
    where: { id: 'render-demo-1' },
    update: {},
    create: {
      id: 'render-demo-1',
      workspaceId: ws,
      name: 'Seedance 2.5（BytePlus 官方通道）',
      provider: 'byteplus',
      model: 'seedance-2.5',
      tier: 'standard',
      endpoint: null,
      fallbackChain: [],
      unitPrice: 0.5,
      maxCostPerRun: 30, // 必填：成本熔断依据
    },
  })
}
