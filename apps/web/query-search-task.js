import pkg from '@prisma/client';
const { PrismaClient } = pkg;
const prisma = new PrismaClient();

async function main() {
  const task = await prisma.searchTask.findFirst({
    orderBy: { createdAt: 'desc' },
    select: {
      taskId: true,
      query: true,
      executionStatus: true,
      lastFailureReason: true,
      lastErrorMessage: true,
      attempts: true,
      createdAt: true,
      completedAt: true,
    },
  });
  console.log(JSON.stringify(task, null, 2));
  await prisma.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
