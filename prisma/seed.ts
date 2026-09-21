/**
 * Prisma Seed 脚本
 * —— 从 src/lib/mock-data.ts 读取全量演示数据并写入 SQLite
 *
 * 用法：pnpm exec prisma db seed
 */
import 'dotenv/config'
import bcrypt from 'bcryptjs'
import {
  mockAgents,
  mockSkills,
  mockProjects,
  mockMemories,
} from '../apps/web/src/lib/server/__mocks__/mock-data'
const sharedProposals: any[] = []
import { createSeedPrisma } from './seed-utils'
import { foreignTradeSkillTemplates, toSkillDbRecord } from './seed-skills'
import { SYSTEM_WORKSPACE_ID, ADMIN_SANDBOX_WORKSPACE_ID } from '../apps/web/src/lib/server/system-workspace'

const L4_DEMO_PROPOSAL = {
  id: "hep-l4-demo",
  proposalId: "HEP-L4-DEMO",
  triggeredBy: "auto" as const,
  triggerReason: "外部资金调度类动作触发安全护栏",
  problemStatement:
    "【演示】系统检测到一条涉及外部资金调度的自动化提案。依据 AGENTS.md §4.5/§4.7，此类动作为 L4 级别，系统永不自动执行，审批通道亦不得放行。该演示提案已被系统自动标记为已拒绝(rejected)，仅作为「L4 拦截演示」展示。",
  evidence: [
    "动作分类：finance.payment（L4 绝对禁止自动）",
    "护栏判定：automationLevel=L4，approve API 须硬拒绝 403",
    "演示状态：status=rejected，避免用户误以为可审批放行",
  ],
  proposedChange: {
    targetComponent: "安全护栏" as const,
    description:
      "自动发起一笔供应商货款支付。该动作涉及外部资金调度，属 L4 绝对禁止自动等级。",
    riskLevel: "high" as const,
    automationLevel: "L4" as const,
  },
  requiresHumanApproval: true,
  estimatedImpact: "若误放行将造成不可逆的资金损失，故审批通道必须硬拒绝。",
  affectedAgents: ["报价单 Agent", "财务 Agent"],
  rollbackPlan: "L4 动作不经审批通道执行，无系统级回滚；须由人工在源业务系统撤销。",
  // v3.44.x L4_FORBIDDEN 复盘修复 ❹：演示数据 status 调整为 rejected
  // —— 修复前 status="pending" 会误导用户在 approvals 页面尝试 approve L4 提案,触发后端 403 拒绝。
  //    修复后 status="rejected" 明确表示已被系统自动拦截,符合架构「L4 不应进入 pending 审批通道」原则。
  status: "rejected" as const,
  createdAt: "2026-06-09T10:00:00Z",
  workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
  reviewedBy: "system" as string | null,
  reviewedAt: "2026-06-09T10:00:01Z" as string | null,
}

const seedProposals = [
  ...sharedProposals.map((p) => ({ ...p })),
  L4_DEMO_PROPOSAL,
]

const prisma = createSeedPrisma()

async function main() {
  console.log('🌱 开始填充种子数据...\n')

  console.log('→ 清理旧版冲突数据...')
  await prisma.actionReceipt.deleteMany().catch(() => {})
  await prisma.connectorLease.deleteMany().catch(() => {})
  await prisma.connector.deleteMany().catch(() => {})
  await prisma.agent.deleteMany().catch(() => {})
  await prisma.skill.deleteMany().catch(() => {})
  await prisma.project.deleteMany().catch(() => {})
  await prisma.memory.deleteMany().catch(() => {})
  await prisma.harnessProposal.deleteMany().catch(() => {})
  await prisma.industryPackInstallation.deleteMany().catch(() => {})

  // ---- 系统工作区 + admin 个人沙箱（default 共享工作区已退役）----
  console.log('→ 创建系统工作区与 admin 个人沙箱...')
  await prisma.workspace.upsert({
    where: { id: SYSTEM_WORKSPACE_ID },
    update: {},
    create: {
      id: SYSTEM_WORKSPACE_ID,
      name: '系统工作区（平台级）',
      plan: 'free',
    },
  })
  await prisma.workspace.upsert({
    where: { id: ADMIN_SANDBOX_WORKSPACE_ID },
    update: {},
    create: {
      id: ADMIN_SANDBOX_WORKSPACE_ID,
      name: '管理员个人沙箱',
      plan: 'free',
    },
  })

  // ---- 基础工作流（Chat Direct — 新对话入口 TaskEnvelope 外键依赖）----
  console.log('→ 创建基础工作流...')
  await prisma.workflow.upsert({
    where: { id: 'chat-direct' },
    update: { name: 'Chat Direct', status: 'active', nodes: '[]', edges: '[]' },
    create: {
      id: 'chat-direct',
      // 平台级兜底工作流：新对话入口 TaskEnvelope 外键依赖，落系统工作区
      workspaceId: SYSTEM_WORKSPACE_ID,
      name: 'Chat Direct',
      status: 'active',
      nodes: '[]',
      edges: '[]',
    },
  })

  // ---- 默认管理员账户 ----
  // P0-004: ADMIN_PASSWORD 缺失时 fail-fast，禁止随机生成并明文打印
  const rawAdminPassword = process.env.ADMIN_PASSWORD
  if (!rawAdminPassword || rawAdminPassword.trim() === '') {
    console.error('❌ ADMIN_PASSWORD 环境变量未设置。Seed 需要该变量来创建管理员账户。')
    console.error('   请在 .env 或环境中设置 ADMIN_PASSWORD 后重试。')
    process.exit(1)
  }
  // P0-004: admin 邮箱也可配置，默认仍为 admin@orrix.ai 但可通过 ADMIN_EMAIL 覆盖
  const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@orrix.ai'
  const hashedPassword = await bcrypt.hash(rawAdminPassword, 12)
  await prisma.user.upsert({
    where: { email: adminEmail },
    update: { password: hashedPassword },
    create: {
      email: adminEmail,
      name: '管理员',
      password: hashedPassword,
      role: 'admin',
    },
  })

  // ---- 默认工作空间成员（admin → OWNER）----
  const adminUser = await prisma.user.findUnique({ where: { email: adminEmail } })
  if (adminUser) {
    await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: ADMIN_SANDBOX_WORKSPACE_ID, userId: adminUser.id } },
      update: { role: 'OWNER' },
      create: { workspaceId: ADMIN_SANDBOX_WORKSPACE_ID, userId: adminUser.id, role: 'OWNER' },
    })
    console.log('→ 已将管理员添加至个人沙箱 (OWNER)')
  }

  // ---- 默认预算策略（Stage 1 P0）----
  const existingDefaultPolicy = await prisma.budgetPolicy.findFirst({
    where: { workspaceId: ADMIN_SANDBOX_WORKSPACE_ID, isDefault: true },
  })
  if (!existingDefaultPolicy) {
    await prisma.budgetPolicy.create({
      data: {
        workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
        dailyTaskQuota: 100,
        dailyRealLlmCallQuota: 50,
        connectorCallQuota: 200,
        llmNodeWhitelist: JSON.stringify(['llm_summarize', 'llm_classify', 'llm_generate']),
        isDefault: true,
        createdBy: adminUser?.id ?? 'seed',
      },
    })
    console.log('→ 已创建默认预算策略 (dailyTask=100, llmCall=50, connector=200)')
  }

  // ---- 技能（通用 + 外贸行业模板）----
  const totalSkills = mockSkills.length + foreignTradeSkillTemplates.length
  console.log(`→ 写入技能（${totalSkills} 条：通用 ${mockSkills.length} + 外贸 ${foreignTradeSkillTemplates.length}）...`)
  for (const s of mockSkills) {
    await prisma.skill.create({
      data: {
        id: s.id,
        workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
        name: s.name,
        description: s.description,
        version: s.version,
        category: s.category,
        source: s.source,
        status: s.status,
        inputSchema: s.inputSchema,
        outputSchema: s.outputSchema,
        usedByAgents: JSON.stringify(s.usedByAgents),
        scenarios: JSON.stringify(s.scenarios),
        updatedAt: new Date(s.updatedAt),
      },
    })
  }

  // 外贸行业技能模板 —— 源自 .claude/skills/ft-*/SKILL.md（Claude Code Skills 规范）
  for (const tmpl of foreignTradeSkillTemplates) {
    const skillId = `skill-${tmpl.commandName}`
    const data = toSkillDbRecord(tmpl)
    await prisma.skill.upsert({
      where: { id: skillId },
      update: data,
      // toSkillDbRecord 不含 workspaceId，create 分支须显式指定（schema 已移除 @default）
      create: { id: skillId, workspaceId: ADMIN_SANDBOX_WORKSPACE_ID, ...data },
    })
  }

  // ---- 连接器（v3.44.10-dev：改为 real-connectors 真元数据 upsert） ----
  console.log('→ 写入连接器（13 条：6 真实可立即接入 + 7 真实可申请 OAuth/API Key）...')
  const { REAL_CONNECTORS } = await import('../apps/web/src/lib/server/connectors/real-connectors')
  for (const c of REAL_CONNECTORS) {
    await prisma.connector.upsert({
      where: { id: c.id },
      update: {
        name: c.name,
        iconEmoji: c.iconEmoji,
        description: c.description,
        // 不在 seed 覆盖 status：保留用户手动切换的状态
        category: c.category,
        source: c.source,
        packId: c.packId ?? null,
        requiredAutomationLevel: c.requiredAutomationLevel,
        permissions: JSON.stringify(c.permissions),
        usedByAgents: JSON.stringify([]),
      },
      create: {
        id: c.id,
        workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
        name: c.name,
        iconEmoji: c.iconEmoji,
        description: c.description,
        status: c.defaultStatus,
        category: c.category,
        source: c.source,
        packId: c.packId ?? null,
        requiredAutomationLevel: c.requiredAutomationLevel,
        permissions: JSON.stringify(c.permissions),
        usedByAgents: JSON.stringify([]),
      },
    })
  }

  // ---- 智能体 ----
  // 统一口径（2026-09-07）：以下 mock 是 seed 演示假数据，一律标 source='demo'，
  //   不再伪装成 builtin/industry 的真实预置资产。行业包预装智能体（source='pack'）
  //   由下方 installPack 写入，是管理员与个人账户共同的唯一权威来源。
  // P0 终态固化（2026-09-07）：以下 3 个 mock 与行业包 agent 同名，已被旧版 installPack
  //   无差别同名去重从线上删除、P0 修复亦未恢复（包内同名 agent 是唯一权威版本），
  //   seed 不再重建，否则新环境将多出 3 个与包冲突的演示体（终态 22 会漂移为 25）：
  //   - agent-001 (Leon) / agent-002 (Clara)：与 foreign-trade 包 agent-001/002 同名
  //   - agent-008 (Victor)：与 foreign-trade 包 agent-005 (Victor) 同名
  //   剔除后口径：demo 7 + foreign-trade 包 10 + industry-intelligence-v2 包 5 = 22
  const RETIRED_MOCK_AGENT_IDS = new Set(['agent-001', 'agent-002', 'agent-008'])
  const demoAgents = mockAgents.filter((a) => !RETIRED_MOCK_AGENT_IDS.has(a.id))
  console.log(`→ 写入演示智能体（${demoAgents.length}/${mockAgents.length} 条，source=demo，${RETIRED_MOCK_AGENT_IDS.size} 个同名 mock 已按 P0 终态退役）...`)
  for (const a of demoAgents) {
    await prisma.agent.create({
      data: {
        id: a.id,
        workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
        name: a.name,
        role: a.role,
        description: a.description,
        status: a.status,
        source: "demo",
        category: JSON.stringify(a.category),
        bindSkills: JSON.stringify(a.bindSkills),
        bindConnectors: JSON.stringify(a.bindConnectors),
        memoryPermission: a.memoryPermission,
        harnessVersion: a.harnessVersion,
        canDo: JSON.stringify(a.canDo),
        cannotDo: JSON.stringify(a.cannotDo),
        statsJson: JSON.stringify(a.stats),
        lastActive: a.lastActive,
        createdAt: new Date(a.createdAt),
        industryId: a.industryId ?? null,
        templateId: a.templateId ?? null,
      },
    })
  }

  // ---- 项目 ----
  console.log('→ 写入项目空间（8 条）...')
  for (const p of mockProjects) {
    await prisma.project.create({
      data: {
        id: p.id,
        workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
        name: p.name,
        type: p.type,
        status: p.status,
        owner: p.owner,
        relatedClient: p.relatedClient ?? null,
        country: p.country ?? null,
        productLine: p.productLine ?? null,
        activeAgents: JSON.stringify(p.activeAgents),
        riskPoints: JSON.stringify(p.riskPoints),
        nextActions: JSON.stringify(p.nextActions),
        tags: JSON.stringify(p.tags),
        createdAt: new Date(p.createdAt),
        updatedAt: new Date(p.updatedAt),
      },
    })
  }

  // ---- 记忆 ----
  console.log('→ 写入记忆（12 条：短期 4 + 中期 4 + 长期 4）...')
  for (const m of mockMemories) {
    await prisma.memory.create({
      data: {
        id: m.id,
        workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
        type: m.type,
        content: m.content,
        summary: m.summary,
        source: m.source,
        relatedProject: m.relatedProject ?? null,
        relatedAgent: m.relatedAgent ?? null,
        confidence: m.confidence,
        frozen: m.frozen,
        tags: JSON.stringify(m.tags),
        projectId: m.relatedProject ?? null,
        createdAt: new Date(m.createdAt),
      },
    })
  }

  // ---- Harness 提案 ----
  console.log(`→ 写入 Harness 进化提案（${seedProposals.length} 条）...`)
  for (const h of seedProposals) {
    await prisma.harnessProposal.create({
      data: {
        id: h.id,
        proposalId: h.proposalId,
        workspaceId: h.workspaceId ?? ADMIN_SANDBOX_WORKSPACE_ID,
        triggeredBy: h.triggeredBy,
        triggerReason: h.triggerReason ?? '',
        problemStatement: h.problemStatement,
        evidence: h.evidence,
        proposedChange: h.proposedChange,
        requiresHumanApproval: h.requiresHumanApproval ?? true,
        estimatedImpact: h.estimatedImpact,
        affectedAgents: h.affectedAgents ?? [],
        rollbackPlan: h.rollbackPlan ?? '',
        status: h.status,
        reviewedBy: h.reviewedBy ?? null,
        reviewedAt: h.reviewedAt ? new Date(h.reviewedAt) : null,
        createdAt: new Date(h.createdAt),
      },
    })
  }

  // ---- 写入默认的行业包安装记录 ----
  // P0 修复（2026-07-30）：改用 installPack 闭环，确保 CapabilityVersion / Skill / Connector / Workflow / Agent / SkillBinding / AuditLog 同步写入
  //   - 旧实现直接 prisma.industryPackInstallation.create 裸写，导致能力注册表为空、版本号与 manifest 不一致、installedCapabilities 与实际能力不符
  //   - 新实现通过 compilePackManifest + installPack 走完整安装路径，与真实用户安装行为一致
  //   - 通过 deps.prisma 注入 seed 实例，避免 industry-pack-loader 内部 @/lib/prisma 单例创建第二个连接池
  // P0 终态固化（2026-09-07）：双包安装 foreign-trade（10 agents）+ industry-intelligence-v2（5 agents），
  //   对齐线上 22 智能体终态（demo 7 + 包 15）
  const SEED_PACK_IDS = ['foreign-trade', 'industry-intelligence-v2'] as const
  for (const packId of SEED_PACK_IDS) {
    console.log(`→ 通过 installPack 闭环安装行业包 ${packId}（同步注册 CapabilityVersion / Skill / Connector / Workflow / Agent）...`)
    try {
      const { compilePackManifest } = await import('../packages/agent-os/src/sdk/manifest-compiler')
      const { installPack, PackAlreadyInstalledError } = await import('../apps/web/src/lib/server/industry-pack-loader')
      const manifest = compilePackManifest(packId)
      await installPack(manifest, ADMIN_SANDBOX_WORKSPACE_ID, 'seed-script', { prisma })
      console.log(`   ✓ ${packId} 安装完成：${manifest.capabilities.length} 项能力 / ${manifest.agents?.length || 0} 个 agent`)
    } catch (err: any) {
      // PackAlreadyInstalledError 视为成功（幂等场景）
      if (err?.name === 'PackAlreadyInstalledError' || err?.constructor?.name === 'PackAlreadyInstalledError') {
        console.log(`   ⚠ ${packId} 已安装，跳过（幂等）`)
      } else {
        console.warn(`   ⚠ ${packId} installPack 闭环失败（不阻断 seed）: ${err?.message || err}`)
      }
    }
  }

  // ---- 连接器 CapabilityRegistry 注册（v3.44.10-dev R-04：13 个 connector 注册） ----
  // R-04 修复（2026-07-19）：seed 完成后调用 registerAllConnectors
  //   - 将 6 builtin + 7 OAuth/API Key connector 注册到 CapabilityRegistry
  //   - capabilityId 命名空间：connector:${connectorType}（如 connector:email、connector:gmail）
  //   - 幂等：已注册的会跳过；失败不阻断 seed 主流程
  console.log('→ 注册 13 个 connector 到 CapabilityRegistry...')
  try {
    const { registerAllConnectors } = await import('../apps/web/src/lib/server/connectors/connector-registry')
    // 与上方 connector 行写入一致：演示资产落 admin 个人沙箱
    const targetWsId = ADMIN_SANDBOX_WORKSPACE_ID
    const results = await registerAllConnectors(targetWsId, 'seed-script')
    const registered = results.filter((r) => r.registered).length
    const skipped = results.length - registered
    console.log(`   ✓ CapabilityRegistry 注册完成：${registered} 新增 / ${skipped} 跳过（共 ${results.length}）`)
  } catch (err: any) {
    console.warn(`   ⚠ CapabilityRegistry 注册失败（不阻断 seed）: ${err?.message || err}`)
  }

  // CC-1：Growth Pack 配置类实体（7 个，幂等 upsert，不阻断 seed）
  console.log('→ 写入 Growth Pack 配置实体（ICP/合规/序列/IP/声音/品牌/渲染）...')
  try {
    const { seedGrowth } = await import('./seed-growth')
    await seedGrowth(prisma, ADMIN_SANDBOX_WORKSPACE_ID)
    console.log('   ✓ Growth Pack 配置实体写入完成（7 个）')
  } catch (err: any) {
    console.warn(`   ⚠ Growth Pack 配置实体写入失败（不阻断 seed）: ${err?.message || err}`)
  }

  // m1-7：内容工厂 v2 演示数据（1 BrandKit + 2 Product + 5 Asset，幂等 upsert，不阻断 seed）
  console.log('→ 写入内容工厂演示数据（BrandKit/Product/Asset）...')
  try {
    const { seedContentFactory } = await import('./seed-content-factory')
    await seedContentFactory(prisma, ADMIN_SANDBOX_WORKSPACE_ID)
    console.log('   ✓ 内容工厂演示数据写入完成（1 BrandKit + 2 Product + 5 Asset）')
  } catch (err: any) {
    console.warn(`   ⚠ 内容工厂演示数据写入失败（不阻断 seed）: ${err?.message || err}`)
  }

  // m2-7a：内容工厂 v2 M2-A 模板种子（IndustryPack 3 + CreativeTemplate 24，幂等 upsert，不阻断 seed）
  //   - 事实源：industry-packs/<packId>/templates/*.yaml（loader Zod 校验，非法 fail-fast）
  //   - 系统模板 status=published + isSystemTemplate=true，浏览页与 m2-8 E2E 直接可用
  console.log('→ 写入内容工厂系统模板种子（IndustryPack/CreativeTemplate）...')
  try {
    const { seedContentFactoryTemplates } = await import('./seed-content-factory-templates')
    const seeded = await seedContentFactoryTemplates(prisma, ADMIN_SANDBOX_WORKSPACE_ID)
    console.log(`   ✓ 内容工厂系统模板写入完成（IndustryPack ${seeded.packs} + CreativeTemplate ${seeded.templates}）`)
  } catch (err: any) {
    console.warn(`   ⚠ 内容工厂系统模板写入失败（不阻断 seed）: ${err?.message || err}`)
  }

  // m6：内容工厂 v2 M6 外贸终验演示种子（cf-ft-demo-* 全链，幂等 upsert，不阻断 seed）
  //   - 前置依赖：上方 seedContentFactoryTemplates 已跑（foreign-trade 包模板行必须存在）
  //   - 静态完成链：Script(approved) → Checkpoint(approved) → Job(SUCCEEDED) →
  //     PublishTask(PUBLISHED) → PerformanceMetric(mock)；Brief 2/3 留给 Runbook 现场 API 演示
  console.log('→ 写入内容工厂 M6 外贸演示链种子（BrandKit/Product/Campaign/Brief/Script/Job/Publish/Metric）...')
  try {
    const { seedContentFactoryDemo } = await import('./seed-content-factory-demo')
    await seedContentFactoryDemo(prisma, ADMIN_SANDBOX_WORKSPACE_ID)
    console.log('   ✓ M6 外贸演示链写入完成（1 BrandKit + 2 Product + 1 Campaign + 3 Brief + 完成链 5 件套）')
  } catch (err: any) {
    console.warn(`   ⚠ M6 外贸演示链写入失败（不阻断 seed）: ${err?.message || err}`)
  }

  console.log('\n✅ 种子数据填充完成！')
  // P0-004: 不打印密码或任何凭据信息
  console.log(`   - 管理员账户: ${adminEmail}（密码已从 ADMIN_PASSWORD 环境变量加载）`)
  console.log(`   - 智能体：demo ${demoAgents.length} 条（P0 终态口径，已退役 ${RETIRED_MOCK_AGENT_IDS.size} 个同名 mock）`)
  console.log(`   - 技能：${mockSkills.length} 条通用 + ${foreignTradeSkillTemplates.length} 条外贸模板`)
  console.log(`   - 连接器：${(await import('../apps/web/src/lib/server/connectors/real-connectors')).REAL_CONNECTORS.length} 条（real-connectors.ts）`)
  console.log(`   - 项目：${mockProjects.length} 条`)
  console.log(`   - 记忆：${mockMemories.length} 条`)
  console.log(`   - Harness 提案：${seedProposals.length} 条`)
  console.log(`   - 行业包安装记录：${SEED_PACK_IDS.length} 条 (${SEED_PACK_IDS.join(' + ')})`)
  console.log('   - 内容工厂演示：BrandKit 1 / Product 2 / Asset 5（brandkit-cf-demo-1）')
  console.log('   - 内容工厂模板：IndustryPack 3 / CreativeTemplate 24（foreign-trade + ecommerce-performance + marketing-reference）')
  console.log('   - 内容工厂 M6 外贸演示链：cf-ft-demo-*（1 BrandKit + 2 Product + 1 Campaign en-US + 3 Brief + 完成链 5 件套）')
}

main()
  .then(async () => {
    await prisma.$disconnect()
  })
  .catch(async (e) => {
    console.error('❌ Seed 失败：', e)
    await prisma.$disconnect()
    process.exit(1)
  })
