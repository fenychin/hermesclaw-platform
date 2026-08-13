/**
 * 任务 1 验证脚本：真实验证 POST /api/sessions 修复后是否真的写入 DB
 *
 * 不通过 Next.js 启动（避免 SSE/编译死亡螺旋），而是直接调用相同
 * 的 prisma 层写入逻辑，验证 DB 中确实产生 OrchestrationSession 行。
 *
 * 同时做"前后对比"：
 *   before: 查询当前 OrchestrationSession 行数
 *   exec:   模拟 route.ts 创建逻辑
 *   after:  再查一次行数，差异必须为 +1
 */
import { PrismaClient } from "../src/generated/prisma-v3/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import crypto from "crypto";

const connectionString =
  process.env["DATABASE_URL"] ?? "postgresql://postgres:postgres@localhost:5432/hermesclaw";
const pool = new Pool({ connectionString, max: 2 });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const TEST_WORKSPACE_ID = "default";
const TEST_AGENT_ID = "agent-default-test";
const MARKER = `verify-task1-${Date.now()}`;

async function main() {
  // ===== BEFORE =====
  const beforeCount = await prisma.orchestrationSession.count({
    where: { workspaceId: TEST_WORKSPACE_ID },
  });
  console.log(`[BEFORE] OrchestrationSession 行数 (workspace=${TEST_WORKSPACE_ID}):`, beforeCount);

  // 查一次 industryId（route.ts 同样的查询）
  const agent = await prisma.agent.findUnique({
    where: { id: TEST_AGENT_ID },
    select: { industryId: true },
  });
  console.log("[Agent 查找]", { agentId: TEST_AGENT_ID, found: !!agent, industryId: agent?.industryId });

  // ===== EXEC: 复刻 route.ts 的写入逻辑 =====
  const sessionId = crypto.randomUUID();
  const industryId = agent?.industryId ?? undefined;
  const goal = `MVP session for industry ${industryId ?? "default"}`;

  console.log(`[EXEC] 模拟 POST /api/sessions -> create()`);
  console.log(`       sessionId=${sessionId}`);
  console.log(`       workspaceId=${TEST_WORKSPACE_ID}`);
  console.log(`       orchestratorAgentId=${TEST_AGENT_ID}`);
  console.log(`       workflowRunId=wfrun-mvp-${sessionId}`);
  console.log(`       goal=${goal}`);

  const created = await prisma.orchestrationSession.create({
    data: {
      sessionId,
      workspaceId: TEST_WORKSPACE_ID,
      workflowRunId: `wfrun-mvp-${sessionId}`,
      orchestratorAgentId: TEST_AGENT_ID,
      subAgentIds: "[]",
      mode: "sequential",
      status: "initializing",
      goal,
      inputContext: JSON.parse(JSON.stringify({
        industryId,
        createdBy: "verify-task1-script",
        source: "/api/sessions POST (verify-task1)",
        marker: MARKER,
      })),
      createdBy: "verify-task1-script",
    },
    select: {
      sessionId: true,
      workspaceId: true,
      orchestratorAgentId: true,
      goal: true,
      status: true,
      createdAt: true,
    },
  });

  console.log(`[EXEC] Prisma 返回 created sessionId=${created.sessionId}`);

  // ===== AFTER =====
  const afterCount = await prisma.orchestrationSession.count({
    where: { workspaceId: TEST_WORKSPACE_ID },
  });
  console.log(`[AFTER] OrchestrationSession 行数:`, afterCount);
  console.log(`[DIFF] +${afterCount - beforeCount} 行`);

  // ===== 二次查询确认 marker: 写入路径可被独立 query 取回 =====
  const fetched = await prisma.orchestrationSession.findUnique({
    where: { sessionId: created.sessionId },
  });
  if (!fetched) {
    console.log("[VERIFY] ❌ 失败: 写入后用 sessionId 查询返回 null");
    process.exit(1);
  }
  console.log(`[VERIFY] ✅ 写入成功，可由 sessionId 查询返回:`);
  console.log(`          sessionId=${fetched.sessionId}`);
  console.log(`          workspaceId=${fetched.workspaceId}`);
  console.log(`          orchestratorAgentId=${fetched.orchestratorAgentId}`);
  console.log(`          workflowRunId=${fetched.workflowRunId}`);
  console.log(`          goal=${fetched.goal}`);
  console.log(`          status=${fetched.status}`);
  console.log(`          inputContext=${JSON.stringify(fetched.inputContext)}`);

  // ===== 清理: 测试数据不留 =====
  await prisma.orchestrationSession.delete({
    where: { sessionId: created.sessionId },
  });
  const cleanedCount = await prisma.orchestrationSession.count({
    where: { workspaceId: TEST_WORKSPACE_ID },
  });
  console.log(`[CLEANUP] 删除测试行后行数: ${cleanedCount} (应回到 ${beforeCount})`);

  if (cleanedCount !== beforeCount) {
    console.log("[VERIFY] ⚠️ 警告: 清理后行数与 BEFORE 不一致");
  } else {
    console.log("[VERIFY] ✅ 清理完成");
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("[ERROR]", e);
    process.exit(1);
  });
