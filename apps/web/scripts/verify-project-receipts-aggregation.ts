/**
 * 任务2 重构验证脚本：项目级 ActionReceipt 聚合查询
 *
 * 覆盖两个真实场景：
 *  场景A：单 run 多 connector receipt 聚合
 *         1 个 project → 1 个 workflowRun → 2 个不同 connector 的 receipt
 *         预期：getProjectWorkflowRunIds 返回 1 个 runId
 *              聚合查询返回 2 条 receipt（不同 connectorId）
 *
 *  场景B：project 无任何 workflowRun
 *         1 个 project → 0 个 workflowRun
 *         预期：getProjectWorkflowRunIds 返回空数组
 *              聚合查询返回空数组（前端展示"暂无执行回执记录"）
 *
 * 运行：npx tsx scripts/verify-project-receipts-aggregation.ts
 */
import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "@/generated/prisma-v2/client"
import { getProjectWorkflowRunIds } from "@/lib/server/project-service"
import { getReceiptsByWorkflowRun, storeReceipt } from "@/lib/server/receipt-store"

async function main() {
  const url = process.env["DATABASE_URL"] || "postgresql://postgres:postgres@localhost:5432/hermesclaw"
  const pool = new Pool({ connectionString: url, max: 5 })
  const adapter = new PrismaPg(pool)
  const prisma = new PrismaClient({ adapter })

  const wsId = "verify-proj-rcpt-" + Date.now()
  const otherWsId = "verify-other-ws-" + Date.now() // 提前声明，确保 finally 中可访问
  const projectId = "verify-proj-" + Date.now()
  const emptyProjectId = "verify-empty-proj-" + Date.now()
  const workflowId = "verify-wf-" + Date.now()
  const runId = "verify-run-" + Date.now()
  const taskId1 = "verify-task-1-" + Date.now()
  const taskId2 = "verify-task-2-" + Date.now()
  const connectorA = "verify-conn-A-" + Date.now()
  const connectorB = "verify-conn-B-" + Date.now()

  try {
    // === 准备：workspace + project + workflow + connector ===
    await prisma.workspace.create({
      data: { id: wsId, name: "verify-receipts", plan: "free", automationLevel: "L2", status: "active" },
    })
    await prisma.project.create({
      data: {
        id: projectId, workspaceId: wsId, name: "验证项目-聚合",
        type: "customer", status: "active", owner: "verifier",
        activeAgents: "[]", riskPoints: "[]", nextActions: "[]", tags: "[]",
      },
    })
    await prisma.project.create({
      data: {
        id: emptyProjectId, workspaceId: wsId, name: "验证项目-空",
        type: "customer", status: "active", owner: "verifier",
        activeAgents: "[]", riskPoints: "[]", nextActions: "[]", tags: "[]",
      },
    })
    // workflow 记录（WorkflowRun 外键约束）
    await prisma.workflow.create({
      data: {
        id: workflowId, workspaceId: wsId, name: "verify-workflow",
        nodes: "[]", edges: "[]", status: "active",
      },
    })
    // connector 记录（外键约束，对齐 Connector schema 真实字段）
    for (const [idx, cid] of [connectorA, connectorB].entries()) {
      await prisma.connector.create({
        data: {
          id: cid, workspaceId: wsId, name: `verify-${cid}`,
          iconEmoji: "📧", description: `verify connector ${idx}`,
          status: "active", category: "email",
          permissions: "[]", usedByAgents: "[]",
          config: {} as any,
        },
      })
    }

    // ============================================================
    // 场景A：单 run 多 connector receipt 聚合
    // ============================================================
    console.log("\n=== 场景A：单 run 多 connector receipt 聚合 ===")

    // 1 个 workflowRun，inputContext 中带 projectId（project-service 的匹配逻辑）
    await prisma.workflowRun.create({
      data: {
        id: runId, workspaceId: wsId, runId: runId,
        workflowId, status: "completed", mode: "sequential",
        triggeredBy: "verifier", triggerType: "manual",
        inputContext: JSON.stringify({ projectId }),
      },
    })

    // 2 个不同 connector 的 receipt（共享同一 workflowRunId）
    await storeReceipt({
      receiptId: "rcpt-A-" + Date.now(),
      taskId: taskId1, workflowRunId: runId, connectorId: connectorA,
      idempotencyKey: "idem-A-" + Date.now(),
      outcome: "success",
      executedAt: new Date().toISOString(),
      durationMs: 234,
      workspaceId: wsId,
      response: { messageId: "msg-A" },
    })
    await storeReceipt({
      receiptId: "rcpt-B-" + Date.now(),
      taskId: taskId2, workflowRunId: runId, connectorId: connectorB,
      idempotencyKey: "idem-B-" + Date.now(),
      outcome: "failure",
      executedAt: new Date().toISOString(),
      failureReason: "SMTP 503 服务不可用",
      retryable: true,
      durationMs: 5678,
      workspaceId: wsId,
      response: { errorCode: "SMTP_503" },
    })

    // 验证 1：getProjectWorkflowRunIds 正确返回 runId
    const resultA = await getProjectWorkflowRunIds(wsId, projectId)
    if (!resultA.ok) {
      throw new Error(`场景A 失败：getProjectWorkflowRunIds 返回 ${resultA.reason}`)
    }
    if (resultA.workflowRunIds.length !== 1 || resultA.workflowRunIds[0] !== runId) {
      throw new Error(`场景A 失败：期望 1 个 runId=${runId}，实际 ${JSON.stringify(resultA.workflowRunIds)}`)
    }
    console.log(`✓ 步骤1：getProjectWorkflowRunIds 返回 ${resultA.workflowRunIds.length} 个 runId`)

    // 验证 2：聚合查询返回 2 条 receipt（不同 connectorId）
    const aggregatedReceipts = await getReceiptsByWorkflowRun(wsId, runId)
    if (aggregatedReceipts.length !== 2) {
      throw new Error(`场景A 失败：期望 2 条 receipt，实际 ${aggregatedReceipts.length}`)
    }
    const connectorIds = new Set(aggregatedReceipts.map((r) => r.connectorId))
    if (connectorIds.size !== 2 || !connectorIds.has(connectorA) || !connectorIds.has(connectorB)) {
      throw new Error(`场景A 失败：期望聚合 2 个不同 connectorId，实际 ${JSON.stringify([...connectorIds])}`)
    }
    console.log(`✓ 步骤2：聚合查询返回 ${aggregatedReceipts.length} 条 receipt，跨 ${connectorIds.size} 个 connector`)

    // 验证 3：成功与失败两种 outcome 都存在
    const outcomes = aggregatedReceipts.map((r) => r.outcome).sort()
    if (outcomes.join(",") !== "failure,success") {
      throw new Error(`场景A 失败：期望 outcome=[failure,success]，实际 ${JSON.stringify(outcomes)}`)
    }
    console.log(`✓ 步骤3：成功/失败 outcome 均正确聚合`)

    // 验证 4：失败 receipt 的 failureReason / retryable 字段保留
    const failedReceipt = aggregatedReceipts.find((r) => r.outcome === "failure")
    if (!failedReceipt || failedReceipt.failureReason !== "SMTP 503 服务不可用" || !failedReceipt.retryable) {
      throw new Error(`场景A 失败：失败 receipt 字段缺失，实际 ${JSON.stringify(failedReceipt)}`)
    }
    console.log(`✓ 步骤4：失败 receipt 的 failureReason / retryable 字段完整`)

    console.log("场景A 通过 ✓")

    // ============================================================
    // 场景B：project 无任何 workflowRun
    // ============================================================
    console.log("\n=== 场景B：project 无任何 workflowRun ===")

    const resultB = await getProjectWorkflowRunIds(wsId, emptyProjectId)
    if (!resultB.ok) {
      throw new Error(`场景B 失败：getProjectWorkflowRunIds 返回 ${resultB.reason}`)
    }
    if (resultB.workflowRunIds.length !== 0) {
      throw new Error(`场景B 失败：期望 0 个 runId，实际 ${resultB.workflowRunIds.length}`)
    }
    console.log(`✓ 步骤1：getProjectWorkflowRunIds 返回空数组`)

    // 聚合层空数组的短路逻辑（API 路由中已实现：length === 0 直接返回）
    // 这里直接验证：空 runIds 数组下，循环不执行，allReceipts 保持为空
    const emptyAggregated: typeof aggregatedReceipts = []
    for (const rid of resultB.workflowRunIds) {
      emptyAggregated.push(...(await getReceiptsByWorkflowRun(wsId, rid)))
    }
    if (emptyAggregated.length !== 0) {
      throw new Error(`场景B 失败：空 runIds 下仍返回 ${emptyAggregated.length} 条 receipt`)
    }
    console.log(`✓ 步骤2：聚合查询返回空数组 → 前端将显示"暂无执行回执记录"`)

    console.log("场景B 通过 ✓")

    // ============================================================
    // 场景C（附加）：跨 workspace 越权防护
    // ============================================================
    console.log("\n=== 场景C（附加）：跨 workspace 越权防护 ===")
    await prisma.workspace.create({
      data: { id: otherWsId, name: "other-ws", plan: "free", automationLevel: "L2", status: "active" },
    })

    // 用 workspace B 调用 workspace A 的 project → 应返回 forbidden
    const crossResult = await getProjectWorkflowRunIds(otherWsId, projectId)
    if (crossResult.ok) {
      throw new Error(`场景C 失败：跨 workspace 查询应该 forbidden，但返回 ok`)
    }
    if (crossResult.reason !== "forbidden") {
      throw new Error(`场景C 失败：期望 forbidden，实际 ${crossResult.reason}`)
    }
    console.log(`✓ 跨 workspace 查询正确返回 forbidden（403）`)

    // 不存在的 project → 返回 not_found
    const notFoundResult = await getProjectWorkflowRunIds(wsId, "nonexistent-project-id")
    if (notFoundResult.ok) {
      throw new Error(`场景C 失败：查询不存在的 project 应返回 not_found，但返回 ok`)
    }
    if (notFoundResult.reason !== "not_found") {
      throw new Error(`场景C 失败：期望 not_found，实际 ${notFoundResult.reason}`)
    }
    console.log(`✓ 不存在的 project 正确返回 not_found（404）`)

    console.log("场景C 通过 ✓")

    console.log("\n========================================")
    console.log("✅ 所有验证场景通过")
    console.log("========================================")
  } catch (err) {
    console.error("\n❌ 验证失败：", err instanceof Error ? err.message : err)
    process.exitCode = 1
  } finally {
    // 清理：删除测试数据（保留 AuditLog 等审计数据，仅清理业务表）
    try {
      await prisma.actionReceipt.deleteMany({ where: { workspaceId: wsId } })
      await prisma.workflowRun.deleteMany({ where: { workspaceId: wsId } })
      await prisma.project.deleteMany({ where: { workspaceId: wsId } })
      await prisma.connector.deleteMany({ where: { workspaceId: wsId } })
      await prisma.workflow.deleteMany({ where: { workspaceId: wsId } })
      await prisma.workspace.deleteMany({ where: { id: { in: [wsId, otherWsId] } } })
      console.log("\n🧹 测试数据已清理")
    } catch (e) {
      console.warn("清理失败（可手动处理）：", e)
    }
    await pool.end()
  }
}

main()
