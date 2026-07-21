#!/usr/bin/env tsx
/**
 * 清理 AuditLog 中污染【最近】面板的治理型记录（v1 — 一次性清理）
 *
 * 背景：
 *   recent-service.ts v0.2 及之前使用黑名单 notIn: ["conversation.create", "conversation.message"]
 *   查询 AuditLog，导致所有其他 conversation.* 前缀的治理型 action 被错误展示在【最近】面板。
 *   表现为"blocks=answer"、"attempted read projection for conversation=..."等奇怪信息反复出现。
 *
 *   v0.3 已将黑名单改为白名单（RECENT_VISIBLE_ACTIONS），阻止新的污染产生。
 *   本脚本清理历史已写入的脏数据，避免遗留记录继续展示。
 *
 * 清理范围（7 类治理型 action）：
 *   - conversation.projection.read                    (detail="blocks=answer,...")
 *   - conversation.projection.cross_workspace_denied  (detail="attempted read projection for conversation=...")
 *   - conversation.projection.fallback_used
 *   - conversation.projection.invalid_block
 *   - conversation.render.fallback_used
 *   - conversation.update                             (detail="更新对话: xxx")
 *   - conversation.userId.backfill                    (回填补丁)
 *
 * 安全约束：
 *   - 仅删除 AuditLog 中上述 7 类治理型 action 的记录
 *   - 不触碰 Conversation / ConversationMessage / 其他表
 *   - 严格 dry-run 模式（默认）：仅打印清理计划，不实际删除
 *   - 每批 500 条，避免长事务锁表
 *   - 删除前打印统计，删除后写入一条 conversation.cleanup.audit_log 留痕
 *
 * 用法：
 *   pnpm tsx prisma/cleanup-recent-pollution.ts                # dry-run（默认）
 *   pnpm tsx prisma/cleanup-recent-pollution.ts --execute      # 实际执行清理
 *
 * 三域归属：Hermes 平台域（数据治理）
 *
 * 退出码：
 *   0 — 成功（含 dry-run）
 *   1 — 执行失败
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const BATCH_SIZE = 500;
const EXECUTE = process.argv.includes("--execute");

/** 治理型 action 黑名单（这些 action 的 AuditLog 记录不应展示在【最近】面板） */
const POLLUTING_ACTIONS = [
  "conversation.projection.read",
  "conversation.projection.cross_workspace_denied",
  "conversation.projection.fallback_used",
  "conversation.projection.invalid_block",
  "conversation.render.fallback_used",
  "conversation.update",
  "conversation.userId.backfill",
] as const;

interface CleanupStats {
  scanned: number;
  deleted: number;
  byAction: Record<string, number>;
  failed: number;
}

async function cleanupBatch(stats: CleanupStats): Promise<boolean> {
  // 先查询本批待删除的记录（按 action 分组统计）
  const records = await prisma.auditLog.findMany({
    where: {
      action: { in: POLLUTING_ACTIONS as readonly string[] },
    },
    take: BATCH_SIZE,
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      action: true,
      detail: true,
      workspaceId: true,
      createdAt: true,
    },
  });

  if (records.length === 0) return false;

  stats.scanned += records.length;

  // 按 action 统计
  for (const r of records) {
    stats.byAction[r.action] = (stats.byAction[r.action] || 0) + 1;
  }

  // 打印本批清理计划
  const sample = records.slice(0, 3).map((r) => ({
    id: r.id,
    action: r.action,
    detail: r.detail?.slice(0, 60) ?? null,
    workspaceId: r.workspaceId,
  }));
  console.log(
    `📝 ${EXECUTE ? "清理" : "[dry-run] 计划清理"} ${records.length} 条:`,
    JSON.stringify(sample, null, 2),
  );

  if (!EXECUTE) return true;

  // 实际执行删除
  try {
    const ids = records.map((r) => r.id);
    const result = await prisma.auditLog.deleteMany({
      where: { id: { in: ids } },
    });
    stats.deleted += result.count;
  } catch (err) {
    stats.failed += records.length;
    console.error(`❌ �除失败:`, err instanceof Error ? err.message : String(err));
  }

  return true;
}

async function writeCleanupAuditLog(stats: CleanupStats): Promise<void> {
  if (!EXECUTE) return;
  if (stats.deleted === 0) return;

  // 写入一条清理留痕（用 system actor，action 标记为 cleanup）
  // 注：这条记录本身不在 RECENT_VISIBLE_ACTIONS 白名单中，不会污染【最近】面板
  for (const [workspaceId] of Object.entries(
    // 按 workspace 分组写留痕（简化：所有 workspace 共一条）
    { "_global": 1 },
  )) {
    try {
      await prisma.auditLog.create({
        data: {
          actor: "system",
          action: "conversation.cleanup.audit_log",
          targetType: "conversation",
          targetId: "_global",
          workspaceId: workspaceId === "_global" ? "_global" : workspaceId,
          detail: `清理【最近】面板污染数据：删除 ${stats.deleted} 条治理型 AuditLog`,
          riskLevel: "low",
          status: "success",
          contextSnapshot: {
            deletedCount: stats.deleted,
            byAction: stats.byAction,
            cleanupAt: new Date().toISOString(),
          },
        },
      });
    } catch (err) {
      console.warn(
        `⚠️  写入清理留痕失败（不影响主流程）:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

async function main() {
  console.log("=".repeat(60));
  console.log(`🧹 AuditLog 污染数据清理（mode: ${EXECUTE ? "EXECUTE" : "DRY-RUN"}）`);
  console.log("=".repeat(60));
  console.log(`治理型 action 黑名单（${POLLUTING_ACTIONS.length} 类）:`);
  POLLUTING_ACTIONS.forEach((a) => console.log(`  - ${a}`));
  console.log();

  const stats: CleanupStats = {
    scanned: 0,
    deleted: 0,
    byAction: {},
    failed: 0,
  };

  // 先统计总量
  const total = await prisma.auditLog.count({
    where: { action: { in: POLLUTING_ACTIONS as readonly string[] } },
  });
  console.log(`📊 待清理记录总数: ${total}`);
  console.log();

  if (total === 0) {
    console.log("✅ 无需清理，AuditLog 中无治理型污染数据");
    return;
  }

  // 分批处理
  let batchNum = 0;
  while (true) {
    batchNum++;
    console.log(`--- 批次 ${batchNum} ---`);
    const hasMore = await cleanupBatch(stats);
    if (!hasMore) break;
  }

  console.log();
  console.log("=".repeat(60));
  console.log("📋 清理统计:");
  console.log(`  扫描: ${stats.scanned}`);
  console.log(`  ${EXECUTE ? "删除" : "计划删除"}: ${EXECUTE ? stats.deleted : stats.scanned}`);
  console.log(`  失败: ${stats.failed}`);
  console.log("  按 action 分布:");
  for (const [action, count] of Object.entries(stats.byAction)) {
    console.log(`    ${action}: ${count}`);
  }
  console.log("=".repeat(60));

  // 写入清理留痕
  await writeCleanupAuditLog(stats);

  if (EXECUTE && stats.deleted > 0) {
    console.log(`\n✅ 清理完成，已删除 ${stats.deleted} 条治理型 AuditLog 记录`);
    console.log("📝 已写入 conversation.cleanup.audit_log 留痕记录");
  } else if (!EXECUTE) {
    console.log(`\n💡 这是 dry-run 模式，未实际删除。执行 --execute 参数进行实际清理:`);
    console.log(`   pnpm tsx prisma/cleanup-recent-pollution.ts --execute`);
  }
}

main()
  .catch((err) => {
    console.error("❌ 清理失败:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
