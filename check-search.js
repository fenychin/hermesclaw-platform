import pkg from '@prisma/client';
const { PrismaClient } = pkg;
const prisma = new PrismaClient();

async function main() {
  const tasks = await prisma.searchTask.findMany({
    orderBy: { createdAt: 'desc' },
    take: 5,
    select: {
      taskId: true,
      query: true,
      executionStatus: true,
      lastFailureReason: true,
      lastErrorMessage: true,
      attempts: true,
      createdAt: true,
    },
  });
  console.log(JSON.stringify(tasks, null, 2));
  await prisma.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
