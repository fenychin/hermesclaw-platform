// check-invite-flow.ts — 检查邀约闭环相关的数据库状态
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as dotenv from 'dotenv';
import * as path from 'node:path';

dotenv.config({ path: path.resolve(__dirname, '../.env.local') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const connectionString =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hermesclaw';
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

async function main() {
  const action = process.argv[2] || 'list';

  if (action === 'list') {
    const admins = await prisma.user.findMany({
      where: { role: 'admin' },
      select: { id: true, email: true, name: true, role: true, status: true },
      take: 5,
    });
    console.log('=== Admins ===');
    console.log(JSON.stringify(admins, null, 2));

    const pending = await prisma.waitlistEntry.findMany({
      where: { status: 'PENDING' },
      select: { id: true, email: true, status: true, appliedAt: true },
      take: 5,
    });
    console.log('=== PENDING waitlist entries ===');
    console.log(JSON.stringify(pending, null, 2));

    const approved = await prisma.waitlistEntry.findMany({
      where: { status: 'APPROVED' },
      select: { id: true, email: true, status: true, approvedCampaignId: true },
      take: 5,
    });
    console.log('=== APPROVED waitlist entries ===');
    console.log(JSON.stringify(approved, null, 2));
  } else if (action === 'create-waitlist') {
    // 创建一个测试 waitlist entry
    const email = process.argv[3] || `e2e-test-${Date.now()}@test.com`;
    const crypto = await import('node:crypto');
    const fp = crypto.createHash('sha256').update(email.toLowerCase()).digest('hex');
    const entry = await prisma.waitlistEntry.create({
      data: {
        email,
        emailFingerprint: fp,
        company: 'E2E Test',
        useCase: '验证邀约闭环',
        status: 'PENDING',
        source: 'admin-manual',
      },
    });
    console.log('Created waitlist entry:', JSON.stringify(entry, null, 2));
  } else if (action === 'approve-entry') {
    // 直接通过 DB 模拟审批流程，验证业务逻辑（绕过 RBAC）
    const entryId = process.argv[3];
    if (!entryId) {
      console.error('Usage: approve-entry <entryId>');
      process.exit(1);
    }
    const entry = await prisma.waitlistEntry.findUnique({ where: { id: entryId } });
    if (!entry) {
      console.error('Entry not found:', entryId);
      process.exit(1);
    }
    console.log('Found entry:', JSON.stringify(entry, null, 2));
  } else if (action === 'check-user') {
    const email = process.argv[3];
    if (!email) {
      console.error('Usage: check-user <email>');
      process.exit(1);
    }
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, name: true, role: true, status: true, password: true, mustChangePassword: true },
    });
    console.log('User:', JSON.stringify(user, null, 2));
  }

  await prisma.$disconnect();
  await pool.end();
}

main().catch((e) => {
  console.error('ERR:', e);
  process.exit(1);
});
