#!/usr/bin/env tsx
/**
 * 回填 Conversation.userId（v2 — 智能关联版）
 *
 * 背景：
 *   prisma/backfill-userId.ts 是 v1 简化版：将所有 userId=null 的 Conversation 一律设为 'system'。
 *   这导致历史对话在 recent-service.ts 按 userId 过滤后对所有用户不可见，
 *   表现为"昨天之前的对话全部消失"的现象（根因 A）。
 *
 * v2 策略：
 *   1. 扫描所有 userId IS NULL OR userId = 'system' 的 Conversation
 *   2. 优先从 AuditLog 反查 actor（action='conversation.create' & targetId=conversation.id）
 *      若 actor 是有效用户 ID，则关联到该用户
 *   3. 否则查询该 workspace 的 OWNER 角色成员，关联到 OWNER
 *   4. 若该 workspace 无 OWNER（极端异常），跳过并记录警告
 *   5. 每条回填均写入 AuditLog：action='conversation.userId.backfill', riskLevel='medium'
 *
 * 安全约束：
 *   - 仅 UPDATE userId 字段，不修改 title / messages / projectId 等其他字段
 *   - 严格 dry-run 模式（默认）：仅打印回填计划，不实际写入
 *   - 每批 100 条，避免长事务锁表
 *   - 写入 AuditLog 留痕，便于追溯
 *
 * 用法：
 *   pnpm tsx prisma/backfill-conversation-userId-v2.ts                # dry-run（默认）
 *   pnpm tsx prisma/backfill-conversation-userId-v2.ts --execute      # 实际执行回填
 *   pnpm tsx prisma/backfill-conversation-userId-v2.ts --include-system  # 同时处理 userId='system'（默认仅处理 null）
 *
 * 三域归属：Hermes 平台域（数据治理）
 *
 * 退出码：
 *   0 — 成功（含 dry-run）
 *   1 — 执行失败
 *   2 — 参数错误
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const BATCH_SIZE = 100;
const EXECUTE = process.argv.includes("--execute");
const INCLUDE_SYSTEM = process.argv.includes("--include-system");

interface BackfillStats {
  scanned: number;
  resolvedFromAuditLog: number;
  resolvedFromOwner: number;
  skippedNoOwner: number;
  backfilled: number;
  failed: number;
}

/**
 * 通过 AuditLog 反查对话创建者
 * —— 查询 action='conversation.create' & targetId=conversation.id 的最早一条记录
 * —— 返回 actor 字段（可能是 userId 或 email）
 */
async function findCreatorFromAuditLog(
  conversationId: string,
  workspaceId: string,
): Promise<string | null> {
  const log = await prisma.auditLog.findFirst({
    where: {
      workspaceId,
      action: "conversation.create",
      targetId: conversationId,
    },
    orderBy: { createdAt: "asc" },
    select: { actor: true },
  });
  return log?.actor ?? null;
}

/**
 * 判断 actor 字段是否是有效用户 ID（而非 email 或 'system'）
 * —— 简单规则：包含 '@' 视为 email；'system' 视为占位符
 */
function isValidUserId(actor: string): boolean {
  if (!actor || actor === "system") return false;
  if (actor.includes("@")) return false; // email，需进一步映射
  return true;
}

/**
 * 通过 email 反查用户 ID
 */
async function resolveUserIdFromEmail(
  email: string,
): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  return user?.id ?? null;
}

/**
 * 查询 workspace 的 OWNER 角色成员
 */
async function findWorkspaceOwner(
  workspaceId: string,
): Promise<string | null> {
  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId, role: "OWNER" },
    select: { userId: true },
  });
  return membership?.userId ?? null;
}

async function processBatch(stats: BackfillStats): Promise<boolean> {
  // 查询本批待回填的 Conversation
  const where: Record<string, unknown> = EXECUTE
    ? INCLUDE_SYSTEM
      ? { OR: [{ userId: null }, { userId: "system" }] }
      : { userId: null }
    : INCLUDE_SYSTEM
      ? { OR: [{ userId: null }, { userId: "system" }] }
      : { userId: null };

  const conversations = await prisma.conversation.findMany({
    where: where as any,
    take: BATCH_SIZE,
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      workspaceId: true,
      title: true,
      createdAt: true,
      userId: true,
    },
  });

  if (conversations.length === 0) return false;

  for (const conv of conversations) {
    stats.scanned++;

    let resolvedUserId: string | null = null;
    let resolutionPath: "audit_log" | "owner" | "skipped" = "skipped";

    // Step 1: 从 AuditLog 反查创建者
    const actor = await findCreatorFromAuditLog(conv.id, conv.workspaceId);
    if (actor) {
      if (isValidUserId(actor)) {
        resolvedUserId = actor;
        resolutionPath = "audit_log";
      } else if (actor.includes("@")) {
        // email → userId
        const uid = await resolveUserIdFromEmail(actor);
        if (uid) {
          resolvedUserId = uid;
          resolutionPath = "audit_log";
        }
      }
    }

    // Step 2: fallback 到 workspace OWNER
    if (!resolvedUserId) {
      const ownerId = await findWorkspaceOwner(conv.workspaceId);
      if (ownerId) {
        resolvedUserId = ownerId;
        resolutionPath = "owner";
      } else {
        // 极端情况：workspace 无 OWNER，跳过
        stats.skippedNoOwner++;
        console.warn(
          `⚠️  跳过 Conversation ${conv.id} — workspace ${conv.workspaceId} 无 OWNER 成员`,
        );
        continue;
      }
    }

    if (resolutionPath === "audit_log") stats.resolvedFromAuditLog++;
    if (resolutionPath === "owner") stats.resolvedFromOwner++;

    // 打印回填计划（dry-run 与 execute 都打印）
    console.log(
      `📝 ${EXECUTE ? "回填" : "[dry-run] 计划回填"}: ${conv.id}\n` +
        `   标题: ${conv.title.slice(0, 50)}${conv.title.length > 50 ? "..." : ""}\n` +
        `   workspace: ${conv.workspaceId}\n` +
        `   原 userId: ${conv.userId ?? "null"}\n` +
        `   新 userId: ${resolvedUserId} (来源: ${resolutionPath})`,
    );

    if (!EXECUTE) continue;

    // 实际执行回填
    try {
      await prisma.conversation.update({
        where: { id: conv.id },
        data: { userId: resolvedUserId },
      });

      // 写入 AuditLog 留痕
      await prisma.auditLog.create({
        data: {
          actor: "system-backfill",
          action: "conversation.userId.backfill",
          targetType: "conversation",
          targetId: conv.id,
          detail: `Backfill userId from ${conv.userId ?? "null"} to ${resolvedUserId} (path: ${resolutionPath})`,
          riskLevel: "medium",
          workspaceId: conv.workspaceId,
          status: "success",
          contextSnapshot: {
            conversationId: conv.id,
            previousUserId: conv.userId,
            newUserId: resolvedUserId,
            resolutionPath,
            backfillVersion: "v2",
            backfillTimestamp: new Date().toISOString(),
          },
        },
      });

      stats.backfilled++;
    } catch (err) {
      stats.failed++;
      console.error(`❌ 回填失败: ${conv.id} —`, err instanceof Error ? err.message : String(err));
    }
  }

  return true;
}

async function main() {
  console.log("============================================================");
  console.log("  Conversation.userId 回填脚本 v2");
  console.log("============================================================");
  console.log(`  模式: ${EXECUTE ? "🚀 EXECUTE（实际写入）" : "🔍 DRY-RUN（仅打印）"}`);
  console.log(`  范围: ${INCLUDE_SYSTEM ? "null + 'system'" : "仅 null"}`);
  console.log(`  批次: ${BATCH_SIZE} 条/批`);
  console.log("============================================================\n");

  if (!EXECUTE) {
    console.log("💡 提示：添加 --execute 参数以实际执行回填\n");
  }

  const stats: BackfillStats = {
    scanned: 0,
    resolvedFromAuditLog: 0,
    resolvedFromOwner: 0,
    skippedNoOwner: 0,
    backfilled: 0,
    failed: 0,
  };

  let hasMore = true;
  let batchNum = 0;
  while (hasMore) {
    batchNum++;
    console.log(`\n--- 批次 ${batchNum} ---`);
    hasMore = await processBatch(stats);
  }

  console.log("\n============================================================");
  console.log("  回填统计");
  console.log("============================================================");
  console.log(`  扫描总数:           ${stats.scanned}`);
  console.log(`  从 AuditLog 解析:   ${stats.resolvedFromAuditLog}`);
  console.log(`  从 OWNER 回退:      ${stats.resolvedFromOwner}`);
  console.log(`  跳过(无 OWNER):     ${stats.skippedNoOwner}`);
  if (EXECUTE) {
    console.log(`  实际回填:           ${stats.backfilled}`);
    console.log(`  失败:               ${stats.failed}`);
  } else {
    console.log(`  预计回填:           ${stats.resolvedFromAuditLog + stats.resolvedFromOwner}`);
  }
  console.log("============================================================");

  if (!EXECUTE) {
    console.log("\n💡 这是 dry-run 预演。添加 --execute 参数以实际执行：");
    console.log("   pnpm tsx prisma/backfill-conversation-userId-v2.ts --execute");
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch((e) => {
    console.error("❌ 脚本执行失败:", e);
    prisma.$disconnect();
    process.exit(1);
  });
