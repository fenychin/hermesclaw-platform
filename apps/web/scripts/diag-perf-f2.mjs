/**
 * 一次性诊断脚本（批次 1 F2 准备）
 * 用途：确认 dev DB 可连通、Workspace 存在、AuditLog 表非空
 * 不修改任何业务数据（仅 SELECT）
 * 保留此文件以备批次 6 强审批清单参考（标记为可清理候选）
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
    const ws = await prisma.workspace.findFirst({
      select: { id: true, name: true, createdAt: true },
    })
    console.log("first workspace:", JSON.stringify(ws))
    const wsCount = await prisma.workspace.count()
    console.log("workspace count:", wsCount)
    const cnt = await prisma.auditLog.count()
    console.log("audit count:", cnt)
    const recent = await prisma.auditLog.findFirst({
      orderBy: { createdAt: "desc" },
      select: { id: true, action: true, actor: true, createdAt: true },
    })
    console.log("most recent audit:", JSON.stringify(recent))
  } catch (e) {
    console.error("DIAG_FAIL:", e instanceof Error ? e.message : String(e))
    process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
})()