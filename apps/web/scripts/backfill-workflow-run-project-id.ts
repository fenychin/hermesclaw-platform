/**
 * R-02 历史数据回填脚本 — 扫描 WorkflowRun.inputContext.projectId 并 UPDATE 显式 projectId 字段
 *
 * 背景：
 *   R-02 在 WorkflowRun 表新增了显式 `projectId String?` 外键字段，新创建的 run 由
 *   runtime-engine.ts:startWorkflowRun 同步写入。但历史 run 的 projectId 字段为 null，
 *   4 个 /api/projects/[id]/* 路由仍需通过 inputContext JSON 路径兜底匹配，存在性能开销。
 *
 * 用途：
 *   一次性回填历史 run 的 projectId 字段，消除兜底查询路径的性能开销。
 *
 * 安全约束：
 *   - 仅 UPDATE projectId 字段，不修改 inputContext / input / envelopeSnapshot 等其他字段
 *   - 跳过已存在 projectId 的 run（幂等）
 *   - 跳过 inputContext.projectId 与 Project.id 不匹配的 run（避免外键冲突）
 *   - 每批 100 条，避免长事务锁表
 *   - 严格 dry-run 模式（默认）：仅打印回填计划，不实际写入
 *
 * 用法：
 *   pnpm tsx apps/web/scripts/backfill-workflow-run-project-id.ts              # dry-run（默认）
 *   pnpm tsx apps/web/scripts/backfill-workflow-run-project-id.ts --apply      # 实际回填
 *
 * 三域归属：OpenClaw Execution Runtime（数据治理）
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const BATCH_SIZE = 100;
const APPLY = process.argv.includes("--apply");

interface BackfillStats {
  scanned: number;
  alreadyHasProjectId: number;
  noInputContext: number;
  noProjectIdInContext: number;
  projectNotFound: number;
  backfilled: number;
  failed: number;
}

async function backfillBatch(stats: BackfillStats): Promise<void> {
  // 查询本批待处理的 run（projectId 为 null 且尚未回填）
  const runs = await prisma.workflowRun.findMany({
    where: { projectId: null },
    take: BATCH_SIZE,
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      runId: true,
      workspaceId: true,
      input: true,
      inputContext: true,
    },
  });

  if (runs.length === 0) return;

  for (const run of runs) {
    stats.scanned++;

    // 1. 从 inputContext 提取 projectId
    let extractedProjectId: string | null = null;

    if (run.inputContext && typeof run.inputContext === "object") {
      const ctx = run.inputContext as Record<string, unknown>;
      if (typeof ctx.projectId === "string" && ctx.projectId.trim()) {
        extractedProjectId = ctx.projectId.trim();
      }
    }

    // 2. 兜底：从 input 文本中尝试 JSON.parse 并提取
    if (!extractedProjectId && run.input) {
      try {
        const parsed = JSON.parse(run.input);
        if (parsed?.inputContext?.projectId && typeof parsed.inputContext.projectId === "string") {
          extractedProjectId = parsed.inputContext.projectId.trim();
        } else if (parsed?.projectId && typeof parsed.projectId === "string") {
          extractedProjectId = parsed.projectId.trim();
        }
      } catch {
        // input 不是 JSON，跳过
      }
    }

    if (!extractedProjectId) {
      stats.noProjectIdInContext++;
      continue;
    }

    // 3. 校验 projectId 在 Project 表中存在（避免外键冲突）
    const project = await prisma.project.findUnique({
      where: { id: extractedProjectId },
      select: { id: true, workspaceId: true },
    });

    if (!project) {
      stats.projectNotFound++;
      continue;
    }

    // 4. workspace 归属校验（防止跨 workspace 误关联）
    if (project.workspaceId !== run.workspaceId) {
      stats.failed++;
      console.warn(
        `[SKIP] run ${run.runId} workspaceId(${run.workspaceId}) !== project workspaceId(${project.workspaceId})`,
      );
      continue;
    }

    // 5. 实际回填（仅 --apply 模式）
    if (APPLY) {
      try {
        await prisma.workflowRun.update({
          where: { id: run.id },
          data: { projectId: extractedProjectId },
        });
        stats.backfilled++;
      } catch (err) {
        stats.failed++;
        console.error(`[FAIL] run ${run.runId} 回填失败:`, err instanceof Error ? err.message : String(err));
      }
    } else {
      stats.backfilled++;
      console.log(`[DRY-RUN] would backfill run ${run.runId} → projectId=${extractedProjectId}`);
    }
  }
}

async function main(): Promise<void> {
  console.log(`[backfill-workflow-run-project-id] 模式: ${APPLY ? "APPLY（实际回填）" : "DRY-RUN（仅打印）"}`);
  console.log(`[backfill-workflow-run-project-id] 批大小: ${BATCH_SIZE}`);
  console.log("");

  const stats: BackfillStats = {
    scanned: 0,
    alreadyHasProjectId: 0,
    noInputContext: 0,
    noProjectIdInContext: 0,
    projectNotFound: 0,
    backfilled: 0,
    failed: 0,
  };

  // 总数预检
  const totalNull = await prisma.workflowRun.count({ where: { projectId: null } });
  const totalAll = await prisma.workflowRun.count();
  console.log(`[预检] WorkflowRun 总数: ${totalAll}`);
  console.log(`[预检] projectId 为 null 的 run: ${totalNull}`);
  console.log("");

  // 分批回填
  let iteration = 0;
  while (true) {
    iteration++;
    const before = stats.scanned;
    await backfillBatch(stats);
    const after = stats.scanned;

    // 本批未扫描到任何 run（projectId=null 的 run 已全部处理）
    if (after === before) {
      console.log(`[iteration ${iteration}] 无更多待处理 run，退出`);
      break;
    }

    console.log(`[iteration ${iteration}] 已扫描 ${after} 条`);
  }

  console.log("");
  console.log("=== 回填统计 ===");
  console.log(`  扫描总数:           ${stats.scanned}`);
  console.log(`  无 inputContext:    ${stats.noInputContext}`);
  console.log(`  无 projectId 字段:  ${stats.noProjectIdInContext}`);
  console.log(`  Project 不存在:     ${stats.projectNotFound}`);
  console.log(`  ${APPLY ? "实际回填" : "计划回填（dry-run）"}: ${stats.backfilled}`);
  console.log(`  失败/跳过:          ${stats.failed}`);

  if (!APPLY && stats.backfilled > 0) {
    console.log("");
    console.log(`[提示] 这是 DRY-RUN。如需实际回填，请运行：`);
    console.log(`  pnpm tsx apps/web/scripts/backfill-workflow-run-project-id.ts --apply`);
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (err) => {
    console.error("[FATAL]", err);
    await prisma.$disconnect();
    process.exit(1);
  });
