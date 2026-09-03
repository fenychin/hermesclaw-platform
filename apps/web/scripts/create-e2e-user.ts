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

  // default workspace 存在性兜底
  const ws = await prisma.workspace.upsert({
    where: { id: 'default' },
    update: {},
    create: { id: 'default', name: 'Default Workspace' },
  }).catch(() => null);

  if (ws) {
    await prisma.workspaceMember.upsert({
      where: { workspaceId_userId: { workspaceId: 'default', userId: user.id } },
      update: { role: 'OWNER' },
      create: { workspaceId: 'default', userId: user.id, role: 'OWNER' },
    });
  }

  console.log('created user:', user.email, user.role, 'membership: OWNER @ default');
  await prisma.$disconnect();
  await pool.end();
}

main().catch(async (e) => {
  console.error('FAILED:', e?.message ?? e);
  await prisma.$disconnect().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(1);
});
