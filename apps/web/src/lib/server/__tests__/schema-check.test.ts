import { describe, it, expect } from "vitest"
import { prisma } from "@/lib/prisma"

describe("Schema Check", () => {
  it("should have WorkflowRun.stepLogs column", async () => {
    const cols = await prisma.$queryRaw`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'WorkflowRun'
      ORDER BY ordinal_position
    ` as Array<{ column_name: string }>
    console.log("WorkflowRun columns:", cols.map(c => c.column_name))
    expect(cols.some(c => c.column_name === "stepLogs")).toBe(true)
  })

  it("should have ActionReceipt.traceId column", async () => {
    const cols = await prisma.$queryRaw`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'ActionReceipt'
      ORDER BY ordinal_position
    ` as Array<{ column_name: string }>
    console.log("ActionReceipt columns:", cols.map(c => c.column_name))
    expect(cols.some(c => c.column_name === "traceId")).toBe(true)
  })

  it("should insert WorkflowRun with stepLogs", async () => {
    const testId = `test-schema-${Date.now()}`
    try {
      // 先创建 workspace 满足 FK
      await prisma.$executeRawUnsafe(
        `INSERT INTO "Workspace" ("id", "name", "plan", "automationLevel", "status", "createdAt", "kind") VALUES ($1, $2, 'free', 'L2', 'active', NOW(), 'STANDARD') ON CONFLICT ("id") DO NOTHING`,
        testId, `Schema Test WS`
      )
      // 创建 workflow
      const wfId = `wf-test-${Date.now()}`
      await prisma.workflow.create({
        data: { id: wfId, workspaceId: testId, name: "Test WF", status: "active", nodes: "[]", edges: "[]" },
      }).catch(() => {})
      // 创建 workflowRun
      const runId = `run-test-${Date.now()}`
      const result = await prisma.workflowRun.create({
        data: {
          runId,
          workspaceId: testId,
          workflowId: wfId,
          status: "running",
          mode: "sequential",
          triggeredBy: "test",
          triggerType: "manual",
        },
      })
      console.log("WorkflowRun created successfully, stepLogs:", result.stepLogs)
      // 清理
      await prisma.workflowRun.delete({ where: { runId } }).catch(() => {})
      await prisma.workflow.delete({ where: { id: wfId } }).catch(() => {})
      await prisma.$executeRawUnsafe(`DELETE FROM "Workspace" WHERE "id" = $1`, testId).catch(() => {})
    } catch (err) {
      console.error("WorkflowRun creation failed:", err)
      throw err
    }
  })
})
