/**
 * 一次性诊断脚本（F2 验证）
 * 用途：查询最近 5 条 PERF_OPTIMIZATION_START 审计，确认 F2 写入成功
 * 仅 SELECT，不修改数据
 */
import { PrismaClient } from "../src/generated/prisma-v3/client.ts"
import { PrismaPg } from "@prisma/adapter-pg"

;(async () => {
  const adapter = new PrismaPg({
    connectionString:
      process.env.DATABASE_URL ||
      "postgresql://postgres:postgres@localhost:5432/hermesclaw",
  })
  const prisma = new PrismaClient({ adapter })
  try {
    const recs = await prisma.auditLog.findMany({
      where: { action: "performance.optimization.start" },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        actor: true,
        action: true,
        targetType: true,
        targetId: true,
        riskLevel: true,
        automationLevel: true,
        triggeredBy: true,
        status: true,
        workflowRunId: true,
        traceId: true,
        createdAt: true,
      },
    })
    console.log(`PERF_OPTIMIZATION_START count: ${recs.length}`)
    for (const r of recs) {
      console.log(JSON.stringify(r, null, 2))
    }
  } catch (e) {
    console.error("FAIL:", e instanceof Error ? e.message : String(e))
    process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
})()