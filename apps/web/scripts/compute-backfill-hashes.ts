/**
 * 一次性生产回填计算器：读导出的 NULL 哈希回施行 JSON，
 * 用仓库单一真相源 generateReceiptHash（receipt-hash.ts）逐行计算，
 * 输出 [{receiptId, receiptHash}] —— UPDATE 在服务器侧带 IS NULL 守卫执行。
 * 用法：pnpm tsx scripts/compute-backfill-hashes.ts <input.json> <output.json>
 */
import { readFileSync, writeFileSync } from "fs";
import { generateReceiptHash, verifyReceiptHash } from "../src/lib/server/receipt-hash";

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error("usage: tsx scripts/compute-backfill-hashes.ts <in.json> <out.json>");
  process.exit(2);
}

type Row = {
  receiptId: string;
  taskId: string;
  workflowRunId: string;
  connectorId: string;
  outcome: string;
  executed_at: string;
  response: unknown;
  errorCode: string | null;
};

const rows: Row[] = JSON.parse(readFileSync(inPath, "utf-8"));
const out = rows.map((r) => {
  const response =
    r.response && typeof r.response === "object" && !Array.isArray(r.response)
      ? (r.response as Record<string, unknown>)
      : undefined;
  const hash = generateReceiptHash({
    receiptId: r.receiptId,
    taskId: r.taskId,
    workflowRunId: r.workflowRunId,
    connectorId: r.connectorId,
    outcome: r.outcome,
    executedAt: r.executed_at,
    response,
    errorCode: r.errorCode ?? undefined,
  });
  // 写前自校验（与回填脚本同款守卫）
  const v = verifyReceiptHash({
    receiptId: r.receiptId,
    taskId: r.taskId,
    workflowRunId: r.workflowRunId,
    connectorId: r.connectorId,
    outcome: r.outcome,
    executedAt: r.executed_at,
    response: response ?? null,
    errorCode: r.errorCode,
    receiptHash: hash,
  });
  if (!v.valid) {
    console.error(`SELF-CHECK-FAILED ${r.receiptId}`);
    process.exit(1);
  }
  return { receiptId: r.receiptId, receiptHash: hash };
});
writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(`computed ${out.length} hashes, all self-checks passed`);
