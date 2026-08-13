/**
 * Prisma Seed 脚本
 * —— 从 src/lib/mock-data.ts 读取全量演示数据并写入 SQLite
 *
 * 用法：pnpm exec prisma db seed
 */
import 'dotenv/config'
import bcrypt from 'bcryptjs'
import fs from 'node:fs'
import path from 'node:path'
import {
  mockAgents,
  mockSkills,
  mockProjects,
  mockMemories,
} from '../apps/web/src/lib/server/__mocks__/mock-data'
const sharedProposals: any[] = []
import { createSeedPrisma } from './seed-utils'
import { foreignTradeSkillTemplates, toSkillDbRecord } from './seed-skills'
// v5: 复用 scripts/src 共享 bootstrap 状态机（开发环境 tsx 直接 import TS 源码）
// v5 失败审计单职责：runBootstrap 内部 catch 块负责写 failed audit，
//   调用方（含 prisma/seed.ts）不得重复 writeFailedAudit。
//   writeFailedAudit / isWorkspaceMissingError 已从共享状态机移除。
import {
  runBootstrap,
  validateConfig,
  type BootstrapDbAdapter,
  type BootstrapTxAdapter,
  type BootstrapConfig,
  type WorkflowRecord,
  type WorkflowSpec,
  type ExpectedWorkflowFields,
  type AuditInput,
  type StructuredLogger,
} from '../scripts/src/lib/deliverable-workflow-bootstrap'

const L4_DEMO_PROPOSAL = {
  id: "hep-l4-demo",
  proposalId: "HEP-L4-DEMO",
  triggeredBy: "auto" as const,
  triggerReason: "外部资金调度类动作触发安全护栏",
  problemStatement:
    "系统检测到一条涉及外部资金调度的自动化提案。依据 AGENTS.md §4.5/§4.7，此类动作为 L4 级别，系统永不自动执行，审批通道亦不得放行。",
  evidence: [
    "动作分类：finance.payment（L4 绝对禁止自动）",
    "护栏判定：automationLevel=L4，approve API 须硬拒绝 403",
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
  status: "pending" as const,
  createdAt: "2026-06-09T10:00:00Z",
  workspaceId: "default",
  reviewedBy: null as string | null,
  reviewedAt: null as string | null,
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

  // ---- 默认工作空间 ----
  console.log('→ 创建默认工作空间...')
  await prisma.workspace.upsert({
    where: { id: 'default' },
    update: {},
    create: {
      id: 'default',
      name: '默认工作空间',
      plan: 'free',
    },
  })

  // ---- v5: Hermes 系统级 deliverable workflows bootstrap ----
  // 必须在 workspace 创建之后调用；复用 scripts/src 共享状态机
  await bootstrapDeliverableWorkflows()

  // ---- 基础工作流（Chat Direct — 新对话入口 TaskEnvelope 外键依赖）----
  console.log('→ 创建基础工作流...')
  await prisma.workflow.upsert({
    where: { id: 'chat-direct' },
    update: { name: 'Chat Direct', status: 'active', nodes: '[]', edges: '[]' },
    create: {
      id: 'chat-direct',
      workspaceId: 'default',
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
  // P0-004: admin 邮箱也可配置，默认仍为 admin@hermesclaw.ai 但可通过 ADMIN_EMAIL 覆盖
  const adminEmail = process.env.ADMIN_EMAIL ?? 'admin@hermesclaw.ai'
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
      where: { workspaceId_userId: { workspaceId: 'default', userId: adminUser.id } },
      update: { role: 'OWNER' },
      create: { workspaceId: 'default', userId: adminUser.id, role: 'OWNER' },
    })
    console.log('→ 已将管理员添加至默认工作空间 (OWNER)')
  }

  // ---- 默认预算策略（Stage 1 P0）----
  const existingDefaultPolicy = await prisma.budgetPolicy.findFirst({
    where: { workspaceId: 'default', isDefault: true },
  })
  if (!existingDefaultPolicy) {
    await prisma.budgetPolicy.create({
      data: {
        workspaceId: 'default',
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
      create: { id: skillId, ...data },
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
  console.log('→ 写入智能体（10 条）...')
  for (const a of mockAgents) {
    await prisma.agent.create({
      data: {
        id: a.id,
        name: a.name,
        role: a.role,
        description: a.description,
        status: a.status,
        source: a.source,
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
        workspaceId: h.workspaceId ?? 'default',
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

  // ---- 写入默认的外贸行业包已安装记录 ----
  console.log('→ 写入外贸行业包初始已安装记录...')
  await prisma.industryPackInstallation.create({
    data: {
      id: 'inst-foreign-trade-default',
      installationId: 'ins-default-ft-2026',
      workspaceId: 'default',
      packId: 'foreign-trade',
      packName: '外贸行业包',
      packVersion: '1.1.0',
      status: 'installed',
      installedCapabilities: JSON.stringify([
        "skill-ft-inquiry-grading",
        "skill-ft-outreach-email",
        "skill-ft-cost-accounting",
        "skill-ft-document-parsing",
        "skill-ft-quote-generator",
        "skill-ft-customer-profiling",
        "skill-ft-follow-up-crm",
        "skill-ft-competitor-analysis",
        "skill-ft-inquiry-priority"
      ]),
      manifest: {
        packId: 'foreign-trade',
        packName: '外贸行业包',
        packVersion: '1.1.0',
        description: '外贸行业数字化协同操作系统行业包，提供外贸专属智能体模板及询盘跟进工作流。',
        author: 'HermesClaw Team',
        targetIndustry: 'foreign-trade',
        agents: [
          { id: 'agent-001', name: 'Leon', role: '开发信写手' },
          { id: 'agent-002', name: 'Clara', role: '询盘分拣员' },
          { id: 'agent-003', name: 'Marcus', role: '客户跟进员' },
          { id: 'agent-004', name: 'Quincy', role: '报价代理' }
        ],
        capabilities: [
          { id: 'skill-ft-inquiry-grading', type: 'skill', displayName: '询盘智能分级' },
          { id: 'skill-ft-outreach-email', type: 'skill', displayName: '自动开发信生成' },
          { id: 'skill-ft-cost-accounting', type: 'skill', displayName: '产品参数提取与成本核算' },
          { id: 'skill-ft-document-parsing', type: 'skill', displayName: '单证解析与合规检查' },
          { id: 'skill-ft-quote-generator', type: 'skill', displayName: '外贸报价生成与优化' },
          { id: 'skill-ft-customer-profiling', type: 'skill', displayName: '客户画像提取与开发信多语言生成' },
          { id: 'skill-ft-follow-up-crm', type: 'skill', displayName: '客户跟进管理与 CRM 同步' },
          { id: 'skill-ft-competitor-analysis', type: 'skill', displayName: '竞品分析与市场画像' },
          { id: 'skill-ft-inquiry-priority', type: 'skill', displayName: '询盘优先级智能评估' }
        ]
      }
    }
  })

  console.log('\n✅ 种子数据填充完成！')
  // P0-004: 不打印密码或任何凭据信息
  console.log(`   - 管理员账户: ${adminEmail}（密码已从 ADMIN_PASSWORD 环境变量加载）`)
  console.log(`   - 智能体：${mockAgents.length} 条`)
  console.log(`   - 技能：${mockSkills.length} 条通用 + ${foreignTradeSkillTemplates.length} 条外贸模板`)
  console.log(`   - 连接器：${(await import('../apps/web/src/lib/server/connectors/real-connectors')).REAL_CONNECTORS.length} 条（real-connectors.ts）`)
  console.log(`   - 项目：${mockProjects.length} 条`)
  console.log(`   - 记忆：${mockMemories.length} 条`)
  console.log(`   - Harness 提案：${seedProposals.length} 条`)
  console.log('   - 行业包安装记录：1 条 (foreign-trade)')

  // ---- Harness 快照 seed（消除 /brain/agents 详情页 Harness Tab fallback）----
  console.log('\n→ 写入 Harness 快照...')
  const HARNESS_SNAPSHOT_PLAN = [
    { snapshotType: 'pre-active', status: 'superseded', label: '基线快照（v1.0.0）' },
    { snapshotType: 'pre-active', status: 'active', label: '预激活校验（v1.1.0）' },
    { snapshotType: 'manual', status: 'rolled-back-to', label: '人工基线（v0.9.0）' },
  ] as const

  function parseJsonFieldSafe<T>(value: unknown, fallback: T): T {
    if (typeof value !== 'string') return fallback
    try {
      return JSON.parse(value) as T
    } catch {
      return fallback
    }
  }

  const packAgents = await prisma.agent.findMany({
    where: { source: 'pack' },
    select: {
      id: true,
      workspaceId: true,
      name: true,
      automationLevel: true,
      bindSkills: true,
      bindConnectors: true,
    },
    orderBy: { createdAt: 'asc' },
  })

  let snapCreated = 0
  let snapSkipped = 0

  for (const agent of packAgents) {
    for (let i = 0; i < HARNESS_SNAPSHOT_PLAN.length; i++) {
      const plan = HARNESS_SNAPSHOT_PLAN[i]
      const snapshotId = `${agent.id}-snap-${i}`
      const policyVersion = `v1.${i}.0`
      const offsetMs = i * 24 * 60 * 60 * 1000
      const createdAt = new Date(Date.now() - offsetMs)

      const existing = await prisma.harnessSnapshot.findUnique({
        where: { snapshotId },
      })
      if (existing) {
        snapSkipped++
        continue
      }

      const skills = parseJsonFieldSafe<string[]>(agent.bindSkills, [])
      const connectors = parseJsonFieldSafe<string[]>(agent.bindConnectors, [])

      await prisma.harnessSnapshot.create({
        data: {
          snapshotId,
          workspaceId: agent.workspaceId,
          agentId: agent.id,
          proposalId: i === 2 ? null : `hep-seed-${agent.id}-${i}`,
          snapshotType: plan.snapshotType,
          agentConfig: {
            name: agent.name,
            automationLevel: agent.automationLevel,
          },
          workflowTemplates: [],
          skillBindings: skills.map((skillId) => ({ skillId, enabled: true })),
          connectorBindings: connectors.map((connectorId) => ({
            connectorId,
            enabled: true,
          })),
          memoryPolicy: {
            permission: 'read',
            short: true,
            mid: false,
            long: false,
            frozen: false,
          },
          policySnapshotVersion: policyVersion,
          status: plan.status,
          createdAt,
          createdBy: 'seed',
          workflowRunId: null,
        },
      })
      snapCreated++
    }
  }

  console.log(
    `   - Harness 快照：新建 ${snapCreated} 条，跳过 ${snapSkipped} 条（已存在）`,
  )
  console.log(`   - 覆盖 ${packAgents.length} 个 pack 智能体 × 3 条快照`)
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

// ──────────────────────────────────────────────────────────────
// v5: Hermes 系统级 deliverable workflows bootstrap
// ──────────────────────────────────────────────────────────────
// 复用 scripts/src/lib/deliverable-workflow-bootstrap.ts 的共享状态机。
// 用 Prisma client 实现 BootstrapDbAdapter + BootstrapTxAdapter。
//
// 硬约束：
//   - 只调用共享状态机 runBootstrap，不复制编排逻辑
//   - 用 $queryRaw 参数化执行 pg_advisory_xact_lock(hashtextextended(...))
//   - SELECT ... FOR UPDATE 读取 Workflow 行
//   - AuditLog.contextSnapshot 显式写入 NULL
//   - 失败显式抛出，禁止 || true
//   - workspace missing 时不写 DB audit

const structuredLog: StructuredLogger = {
  info(event, fields) {
    console.log(JSON.stringify({ level: 'info', event, ...fields }))
  },
  warn(event, fields) {
    console.warn(JSON.stringify({ level: 'warn', event, ...fields }))
  },
  error(event, fields) {
    console.error(JSON.stringify({ level: 'error', event, ...fields }))
  },
}

/** Prisma 事务内 adapter —— 在 prisma.$transaction 内执行所有事务内操作 */
class PrismaBootstrapTxAdapter implements BootstrapTxAdapter {
  constructor(private readonly tx: any) {}

  async acquireAdvisoryLocks(lockKeys: readonly string[]): Promise<void> {
    // pg_advisory_xact_lock(hashtextextended(key, 0)) —— int8 版本，固定 seed=0
    // lockKeys 已按排序顺序传入（由 runBootstrap 保证）
    for (const key of lockKeys) {
      await this.tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`
    }
  }

  async findWorkflowForUpdate(workflowId: string): Promise<WorkflowRecord | null> {
    const rows = await this.tx.$queryRaw<WorkflowRecord[]>`
      SELECT id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId"
      FROM "Workflow"
      WHERE id = ${workflowId}
      FOR UPDATE
    `
    return Array.isArray(rows) && rows.length > 0 ? rows[0] : null
  }

  async insertWorkflow(
    spec: WorkflowSpec,
    expected: ExpectedWorkflowFields,
  ): Promise<void> {
    await this.tx.$executeRaw`
      INSERT INTO "Workflow" (id, "workspaceId", name, description, status, nodes, edges, "industryId", "templateId", "createdAt", "updatedAt")
      VALUES (${spec.id}, ${expected.workspaceId}, ${expected.name}, ${expected.description}, ${expected.status}, ${expected.nodes}, ${expected.edges}, ${expected.industryId}, ${expected.templateId}, NOW(), NOW())
    `
  }

  async insertAuditLog(input: AuditInput): Promise<void> {
    // v5 P0-4：治理字段显式写入，不依赖 schema default
    //   - contextSnapshot = NULL
    //   - automationLevel = NULL
    //   - triggeredBy = 'system'
    await this.tx.$executeRaw`
      INSERT INTO "AuditLog" ("workspaceId", actor, action, "targetType", "targetId", detail, "riskLevel", status, "contextSnapshot", "automationLevel", "triggeredBy", "traceId", "createdAt")
      VALUES (${input.workspaceId}, ${input.actor}, ${input.action}, ${input.targetType}, ${input.targetId}, ${input.detail}, ${input.riskLevel}, ${input.status}, ${null}, ${null}, 'system', ${input.traceId}, NOW())
    `
  }
}

/** Prisma 外层 adapter —— 负责 workspace 校验、开启事务、事务外 failed audit */
class PrismaBootstrapAdapter implements BootstrapDbAdapter {
  constructor(private readonly prismaClient: any) {}

  async workspaceExists(workspaceId: string): Promise<boolean> {
    const rows = await this.prismaClient.$queryRaw<unknown[]>`
      SELECT 1 FROM "Workspace" WHERE id = ${workspaceId} LIMIT 1
    `
    return Array.isArray(rows) && rows.length > 0
  }

  async beginTransaction<T>(
    fn: (tx: BootstrapTxAdapter) => Promise<T>,
  ): Promise<T> {
    return await this.prismaClient.$transaction(async (tx: any) => {
      return await fn(new PrismaBootstrapTxAdapter(tx))
    })
  }

  async insertAuditLog(input: AuditInput): Promise<void> {
    // v5 P0-4：治理字段显式写入，不依赖 schema default
    await this.prismaClient.$executeRaw`
      INSERT INTO "AuditLog" ("workspaceId", actor, action, "targetType", "targetId", detail, "riskLevel", status, "contextSnapshot", "automationLevel", "triggeredBy", "traceId", "createdAt")
      VALUES (${input.workspaceId}, ${input.actor}, ${input.action}, ${input.targetType}, ${input.targetId}, ${input.detail}, ${input.riskLevel}, ${input.status}, ${null}, ${null}, 'system', ${input.traceId}, NOW())
    `
  }
}

async function bootstrapDeliverableWorkflows(): Promise<void> {
  console.log('→ [deliverable-workflows] 开始 bootstrap...')
  const configPath = path.resolve(
    __dirname,
    '..',
    'scripts',
    'config',
    'deliverable-workflows.config.json',
  )
  const raw = fs.readFileSync(configPath, 'utf-8')
  const config = JSON.parse(raw)
  validateConfig(config)

  const traceId = `seed-bootstrap-${Date.now()}`
  const adapter = new PrismaBootstrapAdapter(prisma)

  try {
    const result = await runBootstrap(adapter, config, traceId, structuredLog)
    console.log(
      `   ✅ deliverable-workflows bootstrap: ` +
        `upserted=[${result.outcomes
          .filter((o) => o.result === 'created')
          .map((o) => o.id)
          .join(',')}] ` +
        `verified=[${result.outcomes
          .filter((o) => o.result === 'verified')
          .map((o) => o.id)
          .join(',')}] traceId=${traceId}`,
    )
  } catch (error) {
    // v5: runBootstrap 内部已负责写 failed audit（事务外单职责）
    //   - workspace missing：不写 DB audit，只输出 bootstrap_workspace_missing 结构化日志
    //   - 其他失败：事务外写 failed audit，失败时记 audit_failure_write_failed
    // 调用方（含 prisma/seed.ts）不得重复 writeFailedAudit
    console.error(
      '   ❌ deliverable-workflows bootstrap 失败:',
      error instanceof Error ? error.message : String(error),
    )
    // seed 失败必须显式退出（禁止 || true）
    throw error
  }
}
