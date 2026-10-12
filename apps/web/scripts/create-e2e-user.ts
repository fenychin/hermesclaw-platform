// create-e2e-user.ts — 一次性测试脚本：创建本地 E2E 测试账号（仅新增，不改现有用户）
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as bcrypt from 'bcryptjs';

const connectionString = process.env.DATABASE_URL || 'postgresql://feng@localhost:5432/hermesclaw_dev';
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

const EMAIL = 'e2e-admin@orrix.test';
const PASSWORD = 'E2eTest#2026';

async function main() {
  const existing = await prisma.user.findUnique({ where: { email: EMAIL } });
  if (existing) {
    console.log('already exists:', existing.id, existing.role);
    await prisma.$disconnect();
    await pool.end();
    return;
  }

  const hash = await bcrypt.hash(PASSWORD, 10);
  const user = await prisma.user.create({
    data: {
      email: EMAIL,
      name: 'E2E 测试管理员',
      role: 'admin',
      status: 'ACTIVE',
      password: hash,
    },
  });

  // 每账户独立沙箱（与 auth/login 派生逻辑一致）：default 共享工作区已退役
  const personalWorkspaceId = `ws-user-${crypto.randomUUID()}`;
  await prisma.workspace.create({
    data: { id: personalWorkspaceId, name: `${EMAIL} 的个人工作区` },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: personalWorkspaceId, userId: user.id, role: 'OWNER' },
  });

  console.log('created user:', user.email, user.role, `membership: OWNER @ ${personalWorkspaceId}`);
  await prisma.$disconnect();
  await pool.end();
}

main().catch(async (e) => {
  console.error('FAILED:', e?.message ?? e);
  await prisma.$disconnect().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(1);
});
