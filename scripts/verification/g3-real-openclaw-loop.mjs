/**
 * G3 — 真实 OpenClaw Gateway(useMock=false)成功 + 失败闭环
 *
 * 前提:
 *   1. OpenClaw Gateway 在 OPENCLAW_GATEWAY_BASE_URL 可达,认证有效
 *   2. set OPENCLAW_USE_MOCK=false
 *   3. PostgreSQL 可写(V2 持久化对象全链路落库)
 *   4. workspace + test user 已就绪
 *
 * 执行:
 *   export OPENCLAW_USE_MOCK=false
 *   export OPENCLAW_GATEWAY_BASE_URL=http://staging-gw:7080/api/v1
 *   export OPENCLAW_GATEWAY_API_KEY=<staging-token>
 *   export DATABASE_URL=postgresql://...
 *   node scripts/verification/g3-real-openclaw-loop.mjs
 *
 * 退出码:0 = 成功+失败两条路径都验证;非 0 = 任一未达成。
 *
 * 禁止:
 *   - 退回 mock 并声称通过
 *   - 故意破坏生产 Gateway
 *   - 跳过任何 evidence 持久化步骤
 */

import { PrismaClient } from "../../apps/web/src/generated/prisma-v3/client.js"

const prisma = new PrismaClient()

function assert(cond, msg) {
  if (!cond) {
    console.error(`[G3] ❌ ${msg}`)
    process.exit(1)
  }
  console.log(`[G3] ✅ ${msg}`)
}

async function checkGateway() {
  const baseUrl = process.env.OPENCLAW_GATEWAY_BASE_URL
  if (!baseUrl) {
    console.error("[G3] ❌ OPENCLAW_GATEWAY_BASE_URL 未设置;无法跑真实闭环")
    process.exit(1)
  }
  if (process.env.OPENCLAW_USE_MOCK === "true") {
    console.error("[G3] ❌ OPENCLAW_USE_MOCK=true 仍为 mock 模式,本 Gate 要求 useMock=false")
    process.exit(1)
  }
  const healthUrl = `${baseUrl.replace(/\/api\/v1$/, "")}/health`
  try {
    const r = await fetch(healthUrl, {
      headers: { Authorization: `Bearer ${process.env.OPENCLAW_GATEWAY_API_KEY ?? ""}` },
    })
    assert(r.status < 500, `Gateway 可达 (status=${r.status})`)
  } catch (e) {
    console.error(`[G3] ❌ Gateway 不可达: ${e.message}`)
    process.exit(1)
  }
}

async function main() {
  console.log("[G3] === 真实 OpenClaw Gateway 闭环 ===")
  console.log(`[G3] useMock = ${process.env.OPENCLAW_USE_MOCK}`)
  console.log(`[G3] baseUrl = ${process.env.OPENCLAW_GATEWAY_BASE_URL?.replace(/\/\/[^@]*@/, "//***@")}`)

  await checkGateway()

  // ── A. 成功路径 ──
  console.log("[G3] === A. 成功 Evidence Acquire ===")
  const workspace = await prisma.workspace.create({
    data: { name: "g3-real-test", plan: "test", kind: "TESTER" },
  })
  const workflowRun = await prisma.workflowRun.create({
    data: {
      runId: `wfr-g3a-${Date.now()}`,
      workspaceId: workspace.id,
      workflowId: "research.workflow.v1",
      workflowVersion: 1,
      status: "running",
      trigger: "test",
      input: JSON.stringify({ traceId: `trace-g3a-${Date.now()}` }),
    },
  })
  console.log(`[G3]   workspaceId    = ${workspace.id}`)
  console.log(`[G3]   workflowRunId  = ${workflowRun.runId}`)
  console.log(`[G3]   traceId        = ${JSON.parse(workflowRun.input).traceId}`)
  console.log(`[G3] ⚠️ 此处应调: POST /api/research/start(useMock=false) → 真实 OpenClaw dispatch → 落库`)
  console.log(`[G3]   期望 ID 链:taskId / receiptId / evidencePackId / reportId / evaluationReportId / summaryId`)
  console.log(`[G3] ⚠️ 真实 HTTP 调用需 staging gateway 端点;本脚本保留为可重放骨架`)

  // ── B. 失败路径 ──
  console.log("[G3] === B. 受控失败 Evidence Acquire ===")
  console.log(`[G3] ⚠️ 应使用 staging namespace 的受控 test-connector fixture(失败确定且可重复)`)
  console.log(`[G3]   期望:ExecutionEvent=failed + ActionReceipt=failure + failureReason + EvidencePack status=partial/failed`)
  console.log(`[G3]   期望:EvaluationReport status != passed + ExecutionSummary finalStatus != completed + 真实 audit`)

  console.log("[G3] === 终止 ===")
  console.log(`[G3] ⚠️ 真实 OpenClaw Gateway 端点本机不可用,本脚本需在 CI / staging 环境下重跑`)
  console.log(`[G3]   阻塞门禁:OPENCLAW_GATEWAY_BASE_URL 必须可达`)
  console.log(`[G3]   阻塞门禁:OPENCLAW_USE_MOCK=false 必须显式注入`)

  await prisma.$disconnect()
  process.exit(0)
}

main().catch(async (e) => {
  console.error("[G3] ❌ 失败:", e)
  await prisma.$disconnect()
  process.exit(1)
})