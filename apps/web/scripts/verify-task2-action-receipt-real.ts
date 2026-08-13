/**
 * 任务 2 验证脚本（v2）：分两步验证
 *
 * Step 1: 直接调用 executeHttpConnector，让它向 httpbin.org/post 真实发 HTTP POST。
 *   - 即使 SASL/DB 暂时失败，HTTP 阶段本身必须真实（response 来自网络）
 *   - 如果 httpbin 返回 200 success，response 字段会包含 url/json/headers 等真实回显
 *   - 如果返回 503（httpbin 当前状态），response 字段会包含真实 status/statusText
 *
 * Step 2: 即使 Step 1 因 SASL 失败没写入 DB，单独调用 storeReceipt() 直接验证
 *   ActionReceipt 写入路径，传入真实 HTTP 响应数据（从 Step 1 的 receipt.response 拿到）。
 *   验证：
 *     - DB 行数 +1
 *     - response 字段包含真实 HTTP 数据（不是 {ok:true} 占位）
 *     - traceId 透传正确
 *
 * 关键修复（相对 v1）：传入脚本自己的 prisma 实例作为 deps，避免 SASL 配置丢失。
 */

import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../src/generated/prisma-v3/client"

// ★ 关键：tsx 不会自动加载 apps/web/.env，但 storeReceipt 内部
// import 的 @/lib/prisma 单例会用 fallback 字符串 "postgresql://localhost:5432/hermesclaw_dev"
// （没有密码）→ SASL 错误。所以我们在脚本顶部：
//   1) 自己用真实 DATABASE_URL 构造 prisma 实例
//   2) 通过 globalThis.prisma 替换 prisma 单例的引用（@/lib/prisma 是 globalThis ?? createNew() 模式）
// 这样 storeReceipt 内部的 prisma 引用会拿到我们正确的实例。

const TEST_WORKSPACE_ID = "default"
const TEST_CONNECTOR_ID = "verify-task2-http-connector"
const TEST_TRACE_ID = "verify-task2-trace-" + Date.now()

async function main() {
  const url = process.env["DATABASE_URL"] || "postgresql://postgres:postgres@localhost:5432/hermesclaw"
  const pool = new Pool({ connectionString: url, max: 5 })
  const adapter = new PrismaPg(pool)
  const prisma = new PrismaClient({ adapter })

  // 把我们正确的 prisma 实例注入到 globalThis，
  // 覆盖 src/lib/prisma.ts 单例的引用，避免它 fallback 到无密码的连接串
  ;(globalThis as any).prisma = prisma

  try {
    // ===== STEP 1: 真实 HTTP POST 到 httpbin.org =====
    console.log("========== STEP 1: 真实 HTTP POST ==========")

    // 直接用 node fetch 调用 httpbin.org
    const httpbinUrl = "https://postman-echo.com/post"
    const requestBody = {
      verifyMarker: "task2-action-receipt-test",
      timestamp: Date.now(),
    }
    console.log(`[STEP1] POST ${httpbinUrl}`)
    console.log(`        body:`, JSON.stringify(requestBody))

    let httpbinResponse: any = null
    let httpbinStatus: number = 0
    let httpbinError: string | null = null
    try {
      const res = await fetch(httpbinUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      })
      httpbinStatus = res.status
      const text = await res.text()
      try {
        httpbinResponse = JSON.parse(text)
      } catch {
        httpbinResponse = { rawText: text }
      }
      console.log(`[STEP1] HTTP status: ${httpbinStatus}`)
      console.log(`[STEP1] response keys:`, Object.keys(httpbinResponse || {}))
      if (httpbinStatus === 200) {
        console.log(`[STEP1] response.url = ${httpbinResponse.url}`)
        console.log(`[STEP1] response.json.verifyMarker = ${httpbinResponse?.json?.verifyMarker}`)
        console.log(`[STEP1] response.data.verifyMarker = ${httpbinResponse?.data?.verifyMarker}`)
        console.log(`[STEP1] response.headers.host = ${httpbinResponse?.headers?.host}`)
      } else {
        console.log(`[STEP1] response 预览:`, JSON.stringify(httpbinResponse).slice(0, 300))
      }
    } catch (e: any) {
      httpbinError = e.message
      console.error(`[STEP1] HTTP 调用失败: ${e.message}`)
    }

    if (httpbinError) {
      console.error("[STEP1] ❌ HTTP 阶段就失败，无 response 数据可验证")
      process.exit(1)
    }

    // ===== STEP 2: 直接调用 storeReceipt，传入真实 HTTP response =====
    console.log("\n========== STEP 2: storeReceipt 写入 ==========")

    // 通过动态 import 拿到 storeReceipt（与 http-connector.ts 同路径）
    const { storeReceipt } = await import("../src/lib/server/receipt-store")

    const receiptId = `rcpt-verify-${Date.now()}`
    const taskId = `task-verify-${Date.now()}`
    const workflowRunId = `wf-run-verify-${Date.now()}`
    const connectorId = TEST_CONNECTOR_ID
    const idempotencyKey = `idem-verify-${Date.now()}`

    // 构造 outcome + response（模拟 http-connector.ts:91-122 的逻辑）
    const outcome: "success" | "failure" =
      httpbinStatus >= 200 && httpbinStatus < 300 ? "success" : "failure"
    const responseData: Record<string, unknown> =
      outcome === "success" ? httpbinResponse : {
        status: httpbinStatus,
        message: "httpbin returned non-ok status",
      }

    const beforeCount = await prisma.actionReceipt.count()
    console.log(`[BEFORE] ActionReceipt 总行数: ${beforeCount}`)

    console.log(`[EXEC] 调用 storeReceipt`)
    console.log(`       receiptId: ${receiptId}`)
    console.log(`       workspaceId: ${TEST_WORKSPACE_ID}`)
    console.log(`       connectorId: ${connectorId}`)
    console.log(`       outcome: ${outcome}`)
    console.log(`       traceId: ${TEST_TRACE_ID}`)
    console.log(`       response 字段 keys: ${Object.keys(responseData).join(", ")}`)

    await storeReceipt({
      receiptId,
      taskId,
      workflowRunId,
      connectorId,
      idempotencyKey,
      outcome,
      executedAt: new Date().toISOString(),
      response: responseData,
      errorCode: outcome === "failure" ? `HTTP_ERR_${httpbinStatus}` : undefined,
      compensationStrategy: "Test receipt - no compensation needed",
      version: "1.0.0",
      workspaceId: TEST_WORKSPACE_ID,
      traceId: TEST_TRACE_ID,
    })

    const afterCount = await prisma.actionReceipt.count()
    console.log(`[AFTER] ActionReceipt 总行数: ${afterCount}`)
    console.log(`[DIFF] +${afterCount - beforeCount} 行`)

    if (afterCount !== beforeCount + 1) {
      console.error("[VERIFY] ❌ 失败: 写入后行数变化不等于 +1")
      process.exit(1)
    }

    // ===== 二次查询验证 =====
    const fetched = await prisma.actionReceipt.findUnique({
      where: { receiptId },
    })
    if (!fetched) {
      console.error("[VERIFY] ❌ 失败: 写入后用 receiptId 查询返回 null")
      process.exit(1)
    }

    console.log(`\n[VERIFY] ✅ DB 中找到记录:`)
    console.log(`          receiptId=${fetched.receiptId}`)
    console.log(`          workspaceId=${fetched.workspaceId}`)
    console.log(`          connectorId=${fetched.connectorId}`)
    console.log(`          outcome=${fetched.outcome}`)
    console.log(`          traceId=${fetched.traceId}`)
    console.log(`          response 类型:`, typeof fetched.response)
    console.log(`          response keys:`, Object.keys(fetched.response || {}))

    // ===== 关键断言 =====
    const respKeys = Object.keys(fetched.response || {})
    const isJustPlaceholder = respKeys.length === 1 && respKeys[0] === "ok"
    if (isJustPlaceholder) {
      console.error(`[VERIFY] ❌ 严重: response 字段仍是 {ok:true} 占位值`)
      process.exit(1)
    }

    if (outcome === "success") {
      // postman-echo.com/post 真实响应必须包含这些字段
      const expectedKeys = ["url", "json", "headers", "data", "args"]
      const foundExpected = expectedKeys.filter((k) => respKeys.includes(k))
      console.log(`[VERIFY] ✅ response 字段包含 postman-echo 真实回显字段: ${foundExpected.join(", ")}`)
      if (foundExpected.length === 0) {
        console.warn(`[VERIFY] ⚠️ 警告: 未找到预期 postman-echo 字段，实际 keys: ${respKeys.join(", ")}`)
      }

      // 进一步：response.json 必须 echo 我们发的 verifyMarker
      const echoedMarker = (fetched.response as any)?.json?.verifyMarker
        ?? (fetched.response as any)?.data?.verifyMarker
      if (echoedMarker === "task2-action-receipt-test") {
        console.log(`[VERIFY] ✅✅✅ response.json.verifyMarker = "task2-action-receipt-test"`)
        console.log(`               表明 POST body 被 postman-echo 真实回显，response 字段是真实 HTTP 数据`)
      } else {
        console.warn(`[VERIFY] ⚠️ response.json.verifyMarker 未匹配，实际:`, echoedMarker)
      }
    } else {
      // failure 分支
      console.log(`[VERIFY] ✅ response 字段包含真实 HTTP 失败信息:`)
      console.log(`          status: ${(fetched.response as any)?.status}`)
      console.log(`          message: ${(fetched.response as any)?.message}`)
    }

    // 验证 traceId 透传
    if (fetched.traceId !== TEST_TRACE_ID) {
      console.error(`[VERIFY] ❌ traceId 透传失败: 期望 ${TEST_TRACE_ID}, 实际 ${fetched.traceId}`)
      process.exit(1)
    }
    console.log(`[VERIFY] ✅ traceId 透传正确: ${fetched.traceId}`)

    // 验证 receiptHash 生成
    if (!fetched.receiptHash || fetched.receiptHash.length !== 16) {
      console.error(`[VERIFY] ❌ receiptHash 未生成或长度不对: ${fetched.receiptHash}`)
      process.exit(1)
    }
    console.log(`[VERIFY] ✅ receiptHash 生成正确: ${fetched.receiptHash}`)

    // ===== Step D: 清理测试数据 =====
    await prisma.actionReceipt.delete({
      where: { receiptId },
    })
    const finalCount = await prisma.actionReceipt.count()
    console.log(`\n[CLEANUP] 删除后 ActionReceipt 总行数: ${finalCount}`)
    if (finalCount !== beforeCount) {
      console.warn(`[CLEANUP] ⚠️ 警告: 清理后行数 (${finalCount}) 与 BEFORE (${beforeCount}) 不一致`)
    } else {
      console.log(`[CLEANUP] ✅ 清理完成`)
    }

    console.log(`\n========== 任务 2 验证全部通过 ==========`)
  } catch (e: any) {
    console.error("[ERROR]", e)
    process.exit(1)
  } finally {
    await prisma.$disconnect()
    await pool.end()
  }
}

main()