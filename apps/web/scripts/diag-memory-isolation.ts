/**
 * [只读诊断] Memory 租户隔离审计脚本
 * 检查: 用户→workspace 分布、共享 workspace 混居、无 membership 回退风险、记忆数据分布
 */
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hermesclaw';
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

async function main() {
  const users = await prisma.user.findMany({
    select: { id: true, email: true, role: true, status: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const workspaces = await prisma.workspace.findMany({
    select: { id: true, name: true, kind: true, status: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const memberships = await prisma.workspaceMember.findMany({
    select: { workspaceId: true, userId: true, role: true, createdAt: true },
  });
  const memoryCounts = await prisma.memory.groupBy({
    by: ['workspaceId', 'status'],
    _count: { _all: true },
  });

  const userEmailById = new Map(users.map((u: any) => [u.id, `${u.email}(${u.role})`]));
  const wsNameById = new Map(workspaces.map((w: any) => [w.id, w]));

  const memCountByWs = new Map<string, { active: number; archived: number }>();
  for (const m of memoryCounts) {
    const cur = memCountByWs.get(m.workspaceId) ?? { active: 0, archived: 0 };
    if (m.status === 'archived') cur.archived += m._count._all;
    else cur.active += m._count._all;
    memCountByWs.set(m.workspaceId, cur);
  }

  console.log('========== 1. 用户清单 ==========');
  for (const u of users) {
    console.log(`  ${u.email.padEnd(35)} role=${u.role.padEnd(8)} status=${u.status}`);
  }

  console.log('\n========== 2. Workspace 清单与记忆数据分布 ==========');
  for (const w of workspaces) {
    const mc = memCountByWs.get(w.id) ?? { active: 0, archived: 0 };
    console.log(`  [${w.id}] kind=${w.kind} status=${w.status} memories: active=${mc.active} archived=${mc.archived}`);
  }

  console.log('\n========== 3. Workspace 成员分布（共享检测） ==========');
  const membersByWs = new Map<string, any[]>();
  for (const m of memberships) {
    const arr = membersByWs.get(m.workspaceId) ?? [];
    arr.push(m);
    membersByWs.set(m.workspaceId, arr);
  }
  for (const [wsId, members] of membersByWs) {
    const w = wsNameById.get(wsId);
    const memberStr = members
      .map((m) => `${userEmailById.get(m.userId) ?? m.userId}:${m.role}`)
      .join(', ');
    const shared = members.length > 1 ? '  ⚠️ 共享workspace' : '';
    console.log(`  [${wsId}] (${w?.kind ?? '?'} | ${w?.name ?? '未知名称'}) 成员数=${members.length}${shared}`);
    console.log(`     ${memberStr}`);
  }

  console.log('\n========== 4. 无 membership 用户（运行时回退 default/VIEWER 风险） ==========');
  const memberUserIds = new Set(memberships.map((m: any) => m.userId));
  const noMembership = users.filter((u: any) => !memberUserIds.has(u.id));
  if (noMembership.length === 0) {
    console.log('  ✅ 无 — 所有用户都有明确 workspace membership');
  } else {
    for (const u of noMembership) {
      const defaultCount = memCountByWs.get('default')?.active ?? 0;
      console.log(`  ⚠️ ${u.email} (role=${u.role}) 无任何 membership → 运行时回退到 "default"(VIEWER)，可读取 default 的 ${defaultCount} 条 active 记忆!`);
    }
  }

  console.log('\n========== 5. 高风险结论 ==========');
  const risks: string[] = [];
  const defaultMembers = membersByWs.get('default') ?? [];
  if (defaultMembers.length > 0) {
    const nonOwners = defaultMembers.filter((m: any) => m.role !== 'OWNER');
    if (nonOwners.length > 0) {
      risks.push(`共享 workspace "default" 含 ${defaultMembers.length} 个成员（含 admin），任一成员创建的记忆其他成员均可读写 → 跨账户数据可见`);
    }
  }
  const orphanDefaultMem = (memCountByWs.get('default')?.active ?? 0) > 0;
  if (orphanDefaultMem) {
    risks.push(`"default" workspace 存在 ${memCountByWs.get('default')!.active} 条 active 记忆 —— 任何回退用户（VIEWER）都可读`);
  }
  const testerShared = workspaces.filter((w: any) => w.kind === 'TESTER');
  for (const w of testerShared) {
    const cnt = (membersByWs.get(w.id) ?? []).length;
    if (cnt > 1) risks.push(`TESTER workspace [${w.id}] 含 ${cnt} 个成员 → 多用户混居`);
  }
  if (risks.length === 0) {
    console.log('  ✅ 未发现共享 workspace 混居或回退暴露风险');
  } else {
    for (const r of risks) console.log(`  🔴 ${r}`);
  }
}

main()
  .catch((e) => {
    console.error('诊断失败:', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
