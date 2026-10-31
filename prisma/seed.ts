/**
 * Prisma Seed 脚本
 * —— 从 prisma/seed-data.ts 读取行业无关的通用演示数据并写入 PostgreSQL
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
} from './seed-data'
const sharedProposals: any[] = []
import { createSeedPrisma } from './seed-utils'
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
  affectedAgents: ["财务 Agent", "采购 Agent"],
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

  // ---- 通用技能（行业无关；行业专属技能由 Industry Pack 安装时注册）----
  console.log(`→ 写入通用技能（${mockSkills.length} 条）...`)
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
  // 演示智能体（source=demo，仅通用岗位；行业岗位由能力包安装时注册）
  const demoAgents = mockAgents
  console.log(`→ 写入通用演示智能体（${demoAgents.length} 条，source=demo）...`)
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

  // ---- 行业包/官方插件不随基础 seed 安装 ----
  // 安装由用户在「插件」/「行业包」页面触发（签名/兼容/权限校验在安装器内完成）。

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

  // ORRIX OS B3.2c：内容工厂 / Growth Pack 演示种子已随行业包迁出底座，
  // 由 industry-packs/content-factory 的 SQL seed（schemas/seeds/*.sql）与发行版负责。

  // B6：LLM Gateway 默认 Provider 端点（幂等 upsert，不阻断 seed）
  console.log('→ 写入 LLM Gateway 默认 Provider 端点...')
  try {
    const { seedLlmGateway } = await import('./seed-llm-gateway')
    const gatewayCount = await seedLlmGateway(prisma)
    console.log(`   ✓ LLM Gateway 端点写入完成（${gatewayCount} 个）`)
  } catch (err: any) {
    console.warn(`   ⚠ LLM Gateway 端点写入失败（不阻断 seed）: ${err?.message || err}`)
  }

  console.log('\n✅ 种子数据填充完成！')
  // P0-004: 不打印密码或任何凭据信息
  console.log(`   - 管理员账户: ${adminEmail}（密码已从 ADMIN_PASSWORD 环境变量加载）`)
  console.log(`   - 智能体：demo ${demoAgents.length} 条（通用岗位）`)
  console.log(`   - 技能：${mockSkills.length} 条通用（不含行业模板）`)
  console.log(`   - 连接器：${(await import('../apps/web/src/lib/server/connectors/real-connectors')).REAL_CONNECTORS.length} 条（real-connectors.ts）`)
  console.log(`   - 项目：${mockProjects.length} 条`)
  console.log(`   - 记忆：${mockMemories.length} 条`)
  console.log(`   - Harness 提案：${seedProposals.length} 条`)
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
