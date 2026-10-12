/**
 * [e2e 探针] 登录沙箱隔离验证（配合 P0 修复 2026-09-03）
 * 流程: 创建零-membership 临时用户 → 调用真实登录 API → 验证自动创建个人 ws-user-* 沙箱 → 清理
 */
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import bcrypt from 'bcryptjs';

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hermesclaw';
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

const EMAIL = 'e2e-isolation-probe@test.local';
const PASSWORD = 'Probe#12345';
const BASE = process.env.PROBE_BASE_URL || 'http://localhost:3000';

async function cleanup() {
  const user = await prisma.user.findUnique({ where: { email: EMAIL } });
  if (!user) return;
  const memberships = await prisma.workspaceMember.findMany({ where: { userId: user.id } });
  const wsIds = memberships.map((m: any) => m.workspaceId);
  await prisma.workspaceMember.deleteMany({ where: { userId: user.id } });
  for (const wsId of wsIds) {
    await prisma.workspace.deleteMany({ where: { id: wsId, name: { contains: 'e2e-isolation-probe' } } });
  }
  await prisma.user.delete({ where: { id: user.id } });
}

async function main() {
  await cleanup();

  const user = await prisma.user.create({
    data: {
      email: EMAIL,
      password: await bcrypt.hash(PASSWORD, 10),
      role: 'member',
      status: 'ACTIVE',
    },
  });
  console.log(`[1] 临时用户已创建（零 membership）: ${user.id}`);

  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const json: any = await res.json().catch(() => ({}));
  console.log(`[2] 登录响应: status=${res.status} workspaceId=${json.workspaceId ?? '(无)'} note=${json.note ?? json.error ?? ''}`);

  let pass = true;
  if (res.status !== 200) {
    console.log('  🔴 登录失败，无法继续验证');
    pass = false;
  } else {
    if (!String(json.workspaceId ?? '').startsWith('ws-user-')) {
      console.log('  🔴 返回的 workspaceId 不是个人沙箱 ws-user-*');
      pass = false;
    }
    const memberships = await prisma.workspaceMember.findMany({ where: { userId: user.id } });
    const wsRows = await prisma.workspace.findMany({ where: { id: { in: memberships.map((m: any) => m.workspaceId) } } });
    console.log(`[3] DB 校验: memberships=${memberships.length}, workspaces=${wsRows.map((w: any) => w.id).join(',')}`);
    const hasDefault = memberships.some((m: any) => m.workspaceId === 'default');
    const ownerWs = memberships.find((m: any) => m.workspaceId === json.workspaceId);
    if (hasDefault) {
      console.log('  🔴 用户被绑入共享 default workspace（混居未修复）');
      pass = false;
    }
    if (!ownerWs || ownerWs.role !== 'OWNER') {
      console.log('  🔴 个人沙箱 membership 缺失或角色非 OWNER');
      pass = false;
    }
    if (wsRows.length !== 1) {
      console.log('  🔴 沙箱 workspace 数量异常（期望恰好 1 个）');
      pass = false;
    }
  }

  console.log(pass ? '\n✅ E2E 通过：零-membership 用户登录后获得独立 ws-user-* 沙箱（OWNER），未混入 default' : '\n🔴 E2E 失败');
  if (!pass) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error('探针执行失败:', e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup().catch(() => {});
    await pool.end();
  });
