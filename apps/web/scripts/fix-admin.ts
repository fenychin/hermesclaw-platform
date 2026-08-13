// fix-admin.ts — recreate admin user from .env.local ADMIN_PASSWORD
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import * as bcrypt from 'bcryptjs';
import * as dotenv from 'dotenv';
import * as path from 'node:path';

dotenv.config({ path: path.resolve(__dirname, '../.env.local') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const connectionString =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hermesclaw';
const adminEmail = process.env.ADMIN_EMAIL || 'admin@hermesclaw.ai';
const adminPassword = process.env.ADMIN_PASSWORD || 'admin123456';

const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

async function main() {
  console.log('Using DATABASE_URL:', connectionString.replace(/:[^:@]+@/, ':***@'));
  console.log('Target email:', adminEmail);

  const hashed = await bcrypt.hash(adminPassword, 12);
  console.log('Generated hash, length:', hashed.length);

  // Upsert admin user
  const user = await prisma.user.upsert({
    where: { email: adminEmail },
    update: { password: hashed, role: 'admin', status: 'ACTIVE' },
    create: {
      email: adminEmail,
      name: '管理员',
      password: hashed,
      role: 'admin',
    },
  });
  console.log('Upserted user:', { id: user.id, email: user.email, role: user.role, status: user.status });

  // Verify password
  const verify = await bcrypt.compare(adminPassword, hashed);
  console.log('Self-verify bcrypt:', verify);

  // Ensure workspace exists
  let ws = await prisma.workspace.findUnique({ where: { id: 'default' } });
  if (!ws) {
    ws = await prisma.workspace.create({ data: { id: 'default', name: 'Default Workspace' } });
    console.log('Created default workspace');
  } else {
    console.log('Default workspace exists');
  }

  // Ensure WorkspaceMember binding (OWNER)
  const member = await prisma.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: 'default', userId: user.id } },
    update: { role: 'OWNER' },
    create: { workspaceId: 'default', userId: user.id, role: 'OWNER' },
  });
  console.log('WorkspaceMember:', { workspaceId: member.workspaceId, userId: member.userId, role: member.role });

  // Clear stale failed attempts for this email so we don't trip lockout
  const deleted = await prisma.loginAttempt.deleteMany({ where: { email: adminEmail } });
  console.log('Cleared stale LoginAttempt rows for admin:', deleted.count);

  // Final check
  const reloaded = await prisma.user.findUnique({ where: { email: adminEmail } });
  const recheck = await bcrypt.compare(adminPassword, reloaded?.password || '');
  console.log('=== After-fix check ===');
  console.log('email exists:', !!reloaded, '| password matches:', recheck);

  await prisma.$disconnect();
  await pool.end();
}

main().catch((e) => {
  console.error('ERR:', e);
  process.exit(1);
});
