/**
 * m3：default 共享工作区退役迁移（一次性，幂等）
 *
 * 迁移策略（与 seed.ts 重写后的工作区拓扑对齐）：
 *   - 平台级资产 → ws-system：能力注册表（ToolRegistry / CapabilityVersion）、
 *     id 以 "default:" 为前缀的预置 Agent、chat-direct / auto-schedule-default 工作流
 *   - 其余 default 数据（admin 的业务数据 / 日志 / 演示资产）→ ws-admin（admin 个人沙箱）
 *   - default 的 WorkspaceMember（admin）→ upsert 为 ws-admin OWNER 后删除原行
 *   - 全部数据迁离后删除 default Workspace 行
 *
 * 安全设计：
 *   - 单事务执行全部写入，任一步失败整体回滚
 *   - 幂等：无 default 数据时为空操作，可安全重放
 *   - 防御：若 default 存在非 admin 成员则中止（不把他人数据静默并入 admin 沙箱）
 *   - 已知历史脏数据（workspaceId = webhook-inbound / __dev_bypass__ 等，引用不存在的
 *     workspace）不属于 default，本脚本不处理
 *
 * 用法：
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/migrate-retire-default-workspace.ts --dry-run
 *   pnpm --filter @hermesclaw/web exec tsx ../../prisma/migrate-retire-default-workspace.ts
 */
import 'dotenv/config'
import { createSeedPrisma } from './seed-utils'
import { SYSTEM_WORKSPACE_ID, ADMIN_SANDBOX_WORKSPACE_ID } from '../apps/web/src/lib/server/system-workspace'

const prisma = createSeedPrisma()
const LEGACY_WS = 'default'
const DRY_RUN = process.argv.includes('--dry-run')

// 平台级资产：整表 default 行落 ws-system（能力注册表与 register-ft-capabilities.ts 同源）
const SYSTEM_TABLES = new Set(['ToolRegistry', 'CapabilityVersion'])
// 平台级兜底工作流（新对话入口 TaskEnvelope 外键依赖，与 seed.ts 同源）
const SYSTEM_WORKFLOW_IDS = ['chat-direct', 'auto-schedule-default']

async function listWorkspaceTables(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
    `SELECT table_name FROM information_schema.columns
     WHERE column_name = 'workspaceId' AND table_schema = 'public'
     ORDER BY table_name`,
  )
  return rows.map((r) => r.table_name)
}

async function countDefault(table: string): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<Array<{ cnt: bigint }>>(
    `SELECT COUNT(*) AS cnt FROM "${table}" WHERE "workspaceId" = '${LEGACY_WS}'`,
  )
  return Number(rows[0]?.cnt ?? 0)
}

async function main() {
  console.log(`=== default 工作区退役迁移${DRY_RUN ? '（dry-run 预览）' : ''} ===\n`)

  // ---- 前置检查 ----
  const legacy = await prisma.workspace.findUnique({ where: { id: LEGACY_WS } })
  if (!legacy) {
    console.log('✓ default workspace 不存在，无需迁移（可能已执行过）')
    return
  }

  const legacyMembers = await prisma.workspaceMember.findMany({ where: { workspaceId: LEGACY_WS } })
  const nonAdminMembers = legacyMembers.filter((m) => m.role !== 'OWNER' && m.role !== 'ADMIN')
  if (nonAdminMembers.length > 0) {
    console.error(`✗ 中止：default 存在非 admin 成员（${nonAdminMembers.length} 个），需人工确认归属后再迁移`)
    for (const m of nonAdminMembers) console.error(`   userId=${m.userId} role=${m.role}`)
    process.exit(1)
  }

  const tables = await listWorkspaceTables()
  console.log(`含 workspaceId 列的表：${tables.length} 张\n`)

  // ---- 计划预览 ----
  let total = 0
  for (const t of tables) {
    const n = await countDefault(t)
    if (n > 0) {
      const target = t === 'WorkspaceMember' ? '(upsert→ws-admin 后删除)' : SYSTEM_TABLES.has(t) ? SYSTEM_WORKSPACE_ID : ADMIN_SANDBOX_WORKSPACE_ID
      console.log(`  ${t}: ${n} 行 → ${target}`)
      total += n
    }
  }
  console.log(`\n待迁移行数合计：${total}`)

  // Agent / Workflow 表存在 default 数据时提示特判拆分
  const agentDefault = await countDefault('Agent')
  if (agentDefault > 0) {
    const preset = await prisma.agent.count({ where: { workspaceId: LEGACY_WS, id: { startsWith: 'default:' } } })
    console.log(`  [特判] Agent：${preset} 行（default: 前缀预置 agent）→ ${SYSTEM_WORKSPACE_ID}，其余 ${agentDefault - preset} 行 → ${ADMIN_SANDBOX_WORKSPACE_ID}`)
  }
  const workflowDefault = await countDefault('Workflow')
  if (workflowDefault > 0) {
    const platform = await prisma.workflow.count({ where: { workspaceId: LEGACY_WS, id: { in: SYSTEM_WORKFLOW_IDS } } })
    console.log(`  [特判] Workflow：${platform} 行（平台兜底工作流）→ ${SYSTEM_WORKSPACE_ID}，其余 ${workflowDefault - platform} 行 → ${ADMIN_SANDBOX_WORKSPACE_ID}`)
  }

  if (DRY_RUN) {
    console.log('\n[dry-run] 未执行任何写入。去掉 --dry-run 以实际执行。')
    return
  }

  // ---- 事务执行 ----
  const migrated: Array<{ table: string; rows: number; target: string }> = []

  await prisma.$transaction(async (tx) => {
    // 1. 目标工作区（幂等 upsert）
    await tx.workspace.upsert({
      where: { id: SYSTEM_WORKSPACE_ID },
      update: {},
      create: { id: SYSTEM_WORKSPACE_ID, name: '系统工作区（平台级）', plan: 'free' },
    })
    await tx.workspace.upsert({
      where: { id: ADMIN_SANDBOX_WORKSPACE_ID },
      update: {},
      create: { id: ADMIN_SANDBOX_WORKSPACE_ID, name: '管理员个人沙箱', plan: 'free' },
    })

    // 2. default 成员 → ws-admin OWNER（先 upsert 后删原行，规避 workspaceId_userId 唯一冲突）
    for (const m of legacyMembers) {
      await tx.workspaceMember.upsert({
        where: { workspaceId_userId: { workspaceId: ADMIN_SANDBOX_WORKSPACE_ID, userId: m.userId } },
        update: { role: 'OWNER' },
        create: { workspaceId: ADMIN_SANDBOX_WORKSPACE_ID, userId: m.userId, role: 'OWNER' },
      })
      await tx.workspaceMember.delete({ where: { id: m.id } })
    }
    migrated.push({ table: 'WorkspaceMember', rows: legacyMembers.length, target: ADMIN_SANDBOX_WORKSPACE_ID })

    // 3. 数据搬迁（WorkspaceMember 已特判处理，跳过）
    for (const t of tables) {
      if (t === 'WorkspaceMember' || t === 'Workspace') continue
      if (t === 'Agent') {
        // P0 修复（2026-09-07 审查）：废弃 `id LIKE 'default:%'` = 平台资产 的启发式判据。
        //   缺陷：installPack 的 toScopedId() 同样生成 `<workspaceId>:<agentId>` 形态，
        //   当管理员安装在共享 default 工作区时，其行业包智能体主键恰为 `default:agent-00X`，
        //   被本迁移误判为平台预置资产迁入 ws-system（成员数 0 → 页面永久不可见），
        //   且仅改写 SkillBinding.workspaceId、未改写 agentId，遗留 53 行悬空绑定。
        //   新判据：仅当该 `default:` 前缀 Agent 未被任何行业包安装记录声明时，才视为平台资产；
        //   凡包声明过的，一律归 admin 个人沙箱。
        const n1 = await tx.$executeRawUnsafe(
          `UPDATE "Agent" SET "workspaceId" = '${SYSTEM_WORKSPACE_ID}'
            WHERE "workspaceId" = '${LEGACY_WS}' AND "id" LIKE 'default:%'
              AND NOT EXISTS (
                SELECT 1 FROM "IndustryPackInstallation" i
                 WHERE i."manifest" -> 'agents' @>
                       jsonb_build_array(jsonb_build_object('id', substring("Agent"."id" from 9)))
              )`,
        )
        const n2 = await tx.$executeRawUnsafe(
          `UPDATE "Agent" SET "workspaceId" = '${ADMIN_SANDBOX_WORKSPACE_ID}' WHERE "workspaceId" = '${LEGACY_WS}'`,
        )
        if (n1 > 0) migrated.push({ table: 'Agent(平台预置，非包声明)', rows: n1, target: SYSTEM_WORKSPACE_ID })
        if (n2 > 0) migrated.push({ table: 'Agent', rows: n2, target: ADMIN_SANDBOX_WORKSPACE_ID })

        // 包声明过的 default: 前缀 Agent：主键必须同步改为 ws-admin: 形态，否则
        // installPack / uninstallPack / rollbackPack 按 workspaceId 推导 toScopedId 时
        // 找不到实体；其 SkillBinding.agentId 亦须同步重指向。
        // 注意：SkillBinding.agentId 外键为 IMMEDIATE 非延迟约束，直接 UPDATE 父表主键或
        // 先改子表都会即刻违反外键，必须「INSERT 复制新行 → 重指向子表 → DELETE 旧行」。
        const renames = await tx.$queryRawUnsafe<Array<{ from_id: string; to_id: string }>>(
          `SELECT a."id" AS from_id, '${ADMIN_SANDBOX_WORKSPACE_ID}:' || substring(a."id" from 9) AS to_id
             FROM "Agent" a
            WHERE a."workspaceId" = '${ADMIN_SANDBOX_WORKSPACE_ID}' AND a."id" LIKE 'default:%'`,
        )
        let renamed = 0
        let rebound = 0
        if (renames.length > 0) {
          const colRows = await tx.$queryRawUnsafe<Array<{ column_name: string }>>(
            `SELECT column_name FROM information_schema.columns
              WHERE table_name = 'Agent' AND table_schema = 'public' ORDER BY ordinal_position`,
          )
          const passthrough = colRows.map((c) => c.column_name).filter((c) => c !== 'id' && c !== 'workspaceId')
          const insertCols = ['id', 'workspaceId', ...passthrough].map((c) => `"${c}"`).join(', ')
          const selectCols = passthrough.map((c) => `"${c}"`).join(', ')
          for (const r of renames) {
            await tx.$executeRawUnsafe(
              `INSERT INTO "Agent" (${insertCols}) SELECT '${r.to_id}', '${ADMIN_SANDBOX_WORKSPACE_ID}', ${selectCols} FROM "Agent" WHERE "id" = '${r.from_id}'`,
            )
            rebound += await tx.$executeRawUnsafe(
              `UPDATE "SkillBinding" SET "agentId" = '${r.to_id}' WHERE "agentId" = '${r.from_id}'`,
            )
            await tx.$executeRawUnsafe(
              `UPDATE "AgentLog" SET "agentId" = '${r.to_id}' WHERE "agentId" = '${r.from_id}'`,
            )
            renamed += await tx.$executeRawUnsafe(`DELETE FROM "Agent" WHERE "id" = '${r.from_id}'`)
          }
        }
        if (renamed > 0) {
          migrated.push({ table: 'Agent(包实体主键 scoped 化)', rows: renamed, target: ADMIN_SANDBOX_WORKSPACE_ID })
          console.log(`  [特判] 包实体主键 scoped 化 ${renamed} 行，SkillBinding 重指向 ${rebound} 行`)
        }
        continue
      }
      if (t === 'Workflow') {
        const idList = SYSTEM_WORKFLOW_IDS.map((id) => `'${id}'`).join(', ')
        const n1 = await tx.$executeRawUnsafe(
          `UPDATE "Workflow" SET "workspaceId" = '${SYSTEM_WORKSPACE_ID}' WHERE "workspaceId" = '${LEGACY_WS}' AND "id" IN (${idList})`,
        )
        const n2 = await tx.$executeRawUnsafe(
          `UPDATE "Workflow" SET "workspaceId" = '${ADMIN_SANDBOX_WORKSPACE_ID}' WHERE "workspaceId" = '${LEGACY_WS}'`,
        )
        if (n1 > 0) migrated.push({ table: 'Workflow(平台兜底)', rows: n1, target: SYSTEM_WORKSPACE_ID })
        if (n2 > 0) migrated.push({ table: 'Workflow', rows: n2, target: ADMIN_SANDBOX_WORKSPACE_ID })
        continue
      }
      const target = SYSTEM_TABLES.has(t) ? SYSTEM_WORKSPACE_ID : ADMIN_SANDBOX_WORKSPACE_ID
      const n = await tx.$executeRawUnsafe(
        `UPDATE "${t}" SET "workspaceId" = '${target}' WHERE "workspaceId" = '${LEGACY_WS}'`,
      )
      if (n > 0) migrated.push({ table: t, rows: n, target })
    }

    // 4. 删除 default workspace（数据已全部迁离，外键安全）
    await tx.workspace.delete({ where: { id: LEGACY_WS } })
  })

  console.log('\n=== 迁移结果 ===')
  for (const m of migrated) console.log(`  ${m.table}: ${m.rows} 行 → ${m.target}`)

  // ---- 事后验证 ----
  console.log('\n=== 事后验证 ===')
  const remainingTables = await listWorkspaceTables()
  let leftover = 0
  for (const t of remainingTables) {
    const n = await countDefault(t)
    if (n > 0) {
      console.error(`  ✗ ${t} 仍残留 ${n} 行 default 数据`)
      leftover += n
    }
  }
  const legacyGone = (await prisma.workspace.findUnique({ where: { id: LEGACY_WS } })) === null
  console.log(legacyGone ? '✓ default workspace 已删除' : '✗ default workspace 仍存在')
  console.log(leftover === 0 ? '✓ 全库无 default workspaceId 残留' : `✗ 残留 ${leftover} 行`)

  const adminSandboxRows = await prisma.workspaceMember.count({ where: { workspaceId: ADMIN_SANDBOX_WORKSPACE_ID } })
  const systemRows = await prisma.workspaceMember.count({ where: { workspaceId: SYSTEM_WORKSPACE_ID } })
  console.log(`✓ 成员分布：ws-admin ${adminSandboxRows} 人，ws-system ${systemRows} 人`)

  if (leftover > 0 || !legacyGone) process.exit(1)
}

main()
  .catch((e) => {
    console.error('迁移失败：', e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
