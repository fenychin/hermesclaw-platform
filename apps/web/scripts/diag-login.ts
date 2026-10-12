// diag-login.ts
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as bcrypt from 'bcryptjs';

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hermesclaw';
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

async function main() {
  const users = await prisma.user.findMany({
    orderBy: { createdAt: 'desc' },
    take: 10,
    select: { id: true, email: true, role: true, status: true, createdAt: true, name: true }
  });
  console.log('=== Users ===');
  console.log(JSON.stringify(users, null, 2));

  const admin = users.find((u: any) => u.email === 'admin@hermesclaw.ai');
  if (admin) {
    const full = await prisma.user.findUnique({ where: { id: admin.id } });
    console.log('=== Admin password ===');
    console.log('prefix:', (full?.password || '').slice(0, 30));
    console.log('length:', (full?.password || '').length);

    // Test passwords（仅测历史泄露凭据是否仍有效，确认轮换后即可删除）
    // 注：'hermesclaw2026' 已于 2026-06-15 泄露事件后强制轮换，不再作为候选
    const candidates = ['admin123456'];
    for (const c of candidates) {
      const ok = await bcrypt.compare(c, full?.password || '');
      console.log(`bcrypt("${c}") =`, ok);
    }
  } else {
    console.log('!!! admin@hermesclaw.ai not found in DB');
  }

  // Check recent login attempts for admin
  const attempts = await prisma.loginAttempt.findMany({
    where: { email: 'admin@hermesclaw.ai' },
    orderBy: { createdAt: 'desc' },
    take: 10
  });
  console.log('=== Recent login attempts (admin) ===');
  console.log(JSON.stringify(attempts, null, 2));

  // Check failed attempts within lockout window
  const windowStart = new Date(Date.now() - 15 * 60 * 1000);
  const recentFailed = await prisma.loginAttempt.findMany({
    where: { email: 'admin@hermesclaw.ai', success: false, createdAt: { gte: windowStart } },
    orderBy: { createdAt: 'desc' },
    take: 5
  });
  console.log('=== Failed attempts within 15min ===');
  console.log('count:', recentFailed.length, 'all-failed:', recentFailed.length >= 5 && recentFailed.every((a: any) => !a.success));

  await prisma.$disconnect();
  await pool.end();
}

main().catch((e) => { console.error('ERR:', e); process.exit(1); });
