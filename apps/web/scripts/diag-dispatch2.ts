// diag-dispatch2.ts — 复现 dispatchNextAfterApproval 500，拿完整堆栈
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hermesclaw';
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

async function main() {
  // 找 default workspace 已批准的 approve-next checkpoint
  const cp = await prisma.approvalCheckpoint.findFirst({
    where: { actionSummary: { contains: 'approve-next' }, decision: 'approved' },
    orderBy: { createdAt: 'desc' },
    select: { checkpointId: true, workspaceId: true },
  });
  console.log('checkpoint:', JSON.stringify(cp));
  if (!cp) { await pool.end(); return; }

  // 直接调 feedback-service（走 apps/web 的模块解析：tsx 需要别名，改用相对导入链会引 @/ 别名失败）
  // 因此用动态 import + tsconfig paths 由 tsx 支持
  const mod = await import('../src/lib/server/growth/feedback-service');
  try {
    const result = await (mod as any).dispatchNextAfterApproval(cp.workspaceId, 'diag', cp.checkpointId, {
      suggestion: 'diag-test',
      priorRunId: 'run-diag',
    });
    console.log('SUCCESS:', JSON.stringify(result));
  } catch (err: any) {
    console.error('FAILED:', err?.stack || err?.message || String(err));
  }
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
