// diag-dispatch.ts — 诊断决策3 dispatch-next 500 错误
import { PrismaClient } from '../src/generated/prisma-v3/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/hermesclaw';
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new (PrismaClient as any)({ adapter });

async function main() {
  // 1. Workflow 注册状态（dispatchNextAfterApproval 依赖 foreign-trade + 内容工厂）
  const wf = await prisma.workflow.findFirst({
    where: { industryId: 'foreign-trade', name: { contains: '内容工厂' } },
    select: { id: true, name: true, status: true },
  });
  console.log('=== 内容工厂 workflow ===');
  console.log(JSON.stringify(wf));

  // 2. 最新 approve-next 检查点状态
  const cps = await prisma.approvalCheckpoint.findMany({
    where: { actionSummary: { contains: 'approve-next' } },
    select: { checkpointId: true, decision: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 3,
  });
  console.log('=== approve-next checkpoints ===');
  console.log(JSON.stringify(cps));

  // 3. dispatchEnvelope 相关 run（actionType CONTENT_FACTORY_RUN 或最近 run 错误）
  const runs = await prisma.workflowRun.findMany({
    select: { runId: true, status: true, error: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 3,
  });
  console.log('=== latest WorkflowRuns ===');
  console.log(JSON.stringify(runs));

  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
