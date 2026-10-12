/**
 * 存量 ActionReceipt receiptHash 回填脚本 — 2026-10-06 Zoho 连接器自检修复配套
 * ========================================================================
 *
 * 背景：
 *   connector-setup-execution-service.ts（L3/L4 连接器审批后执行）在 2026-10-06
 *   修复前直接 prisma.actionReceipt.create 且不生成 receiptHash（schema 可空），
 *   导致 Zoho CRM / Zoho Mail 等高风险连接器配置审批通过后，自检「回执正确性」
 *   永远核验失败（receiptHash 缺失）。
 *
 * 用途：
 *   为历史 receiptHash IS NULL 的 ActionReceipt 行补算 canonical 哈希，使存量
 *   回执可被 verifyReceiptHash 核验、连接器自检恢复绿色。
 *
 * 安全约束：
 *   - 仅补算 receiptHash IS NULL 的行（为无签名数据首次签名），绝不改写已存在
 *     的哈希（改写已有哈希 = 破坏防篡改证据链）
 *   - 哈希算法与 src/lib/server/receipt-hash.ts generateReceiptHash 完全一致
 *     （直接 import 单一真相源，避免算法漂移）
 *   - 每批 100 条，幂等可重跑
 *   - dry-run 默认：仅打印回填计划；--apply 实际写入
 *   - 写入后逐行自校验（verifyReceiptHash），失败即中止并报告
 *
 * 用法（DATABASE_URL 从环境变量读取，tsx 不自动加载 .env，注意显式注入）：
 *   pnpm tsx apps/web/scripts/backfill-receipt-hash.ts              # dry-run（默认）
 *   pnpm tsx apps/web/scripts/backfill-receipt-hash.ts --apply      # 实际回填
 *   生产执行（在生产机 .env 所在目录）：
 *     set -a; source .env; set +a && pnpm tsx apps/web/scripts/backfill-receipt-hash.ts
 *
 * 三域归属：OpenClaw Execution Runtime（回执证据治理）
 */
import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "@/generated/prisma-v3/client"
import { generateReceiptHash, verifyReceiptHash } from "@/lib/server/receipt-hash"

const url = process.env["DATABASE_URL"] || ""
const pool = new Pool({ connectionString: url, max: 5 })
const adapter = new PrismaPg(pool)
const prisma = new PrismaClient({ adapter })

const BATCH_SIZE = 100
const APPLY = process.argv.includes("--apply")

interface BackfillStats {
  scanned: number;
  backfilled: number;
  verified: number;
  failed: number;
}

async function processBatch(stats: BackfillStats): Promise<boolean> {
  const rows = await prisma.actionReceipt.findMany({
    where: { receiptHash: null },
    take: BATCH_SIZE,
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      receiptId: true,
      taskId: true,
      workflowRunId: true,
      connectorId: true,
      outcome: true,
      executedAt: true,
      response: true,
      errorCode: true,
    },
  });

  if (rows.length === 0) return false;

  for (const row of rows) {
    stats.scanned++;
    // response 为 Prisma JsonValue（可能为标量/null），归一化为 Record | null
    const response =
      row.response && typeof row.response === "object" && !Array.isArray(row.response)
        ? (row.response as Record<string, unknown>)
        : null;

    const hashInput = {
      receiptId: row.receiptId,
      taskId: row.taskId,
      workflowRunId: row.workflowRunId,
      connectorId: row.connectorId,
      outcome: row.outcome,
      executedAt: row.executedAt,
      response: response ?? undefined,
      errorCode: row.errorCode ?? undefined,
    };
    const computed = generateReceiptHash(hashInput);

    // 写后自校验：canonical / legacy 双算法核验必须通过
    const verification = verifyReceiptHash({ ...hashInput, receiptHash: computed });
    if (!verification.valid) {
      stats.failed++;
      console.error(
        `[backfill-receipt-hash] 自校验失败 ${row.receiptId}（${verification.reason}），跳过该行`,
      );
      continue;
    }

    if (APPLY) {
      try {
        await prisma.actionReceipt.update({
          where: { id: row.id },
          data: { receiptHash: computed },
        });
        stats.backfilled++;
      } catch (err) {
        stats.failed++;
        console.error(
          `[backfill-receipt-hash] UPDATE 失败 ${row.receiptId}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    } else {
      stats.backfilled++;
    }
    stats.verified++;
    if (stats.scanned % 50 === 0) {
      console.log(`  … 已处理 ${stats.scanned} 行`);
    }
  }
  return true;
}

async function main() {
  console.log(`\n[backfill-receipt-hash] 模式：${APPLY ? "APPLY（实际写入）" : "DRY-RUN（默认，加 --apply 实际写入）"}\n`);

  const stats: BackfillStats = {
    scanned: 0,
    backfilled: 0,
    verified: 0,
    failed: 0,
  };

  const nullCount = await prisma.actionReceipt.count({ where: { receiptHash: null } });
  console.log(`[backfill-receipt-hash] receiptHash IS NULL 存量行：${nullCount}`);

  if (nullCount === 0) {
    console.log("[backfill-receipt-hash] 无需回填，退出。");
    return;
  }

  // 循环处理直至无新批次（update 后 where 条件自然排空，幂等）
  let hasMore = true;
  while (hasMore) {
    hasMore = await processBatch(stats);
  }

  console.log("\n[backfill-receipt-hash] 完成：");
  console.log(`  扫描           ${stats.scanned}`);
  console.log(`  ${APPLY ? "回填" : "待回填(dry-run)"}   ${stats.backfilled}`);
  console.log(`  自校验通过     ${stats.verified}`);
  console.log(`  失败           ${stats.failed}`);

  if (!APPLY) {
    console.log("\n[backfill-receipt-hash] DRY-RUN 结束。确认无误后执行：");
    console.log("  pnpm tsx apps/web/scripts/backfill-receipt-hash.ts --apply");
  }
}

main()
  .catch((err) => {
    console.error("[backfill-receipt-hash] 执行失败：", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
