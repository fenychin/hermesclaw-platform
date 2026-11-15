#!/usr/bin/env node
/**
 * 外贸 10 环全链路 + 刁钻边界 —— 生产级端到端压测 CLI 入口
 * =====================================================================
 *
 * 用法（仓库根执行）：
 *   node scripts/verify-foreign-trade-prod.mjs            # 运行压测套件并输出报告
 *   node scripts/verify-foreign-trade-prod.mjs --watch    # 透传 watch 模式给 vitest
 *
 * 套件：apps/web/src/test/e2e/foreign-trade-fullchain-stress.test.ts
 * 配置：apps/web/vitest.stress.config.ts（无 PG 依赖，可在任意环境重复运行）
 *
 * 本脚本只做「环境预检 → vitest 运行 → 退出码透传」，不复制任何被测逻辑。
 */
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = join(REPO_ROOT, "apps", "web");
const SUITE = "src/test/e2e/foreign-trade-fullchain-stress.test.ts";
const CONFIG = "vitest.stress.config.ts";

const extraArgs = process.argv.slice(2).filter((a) => a !== "--watch");
const watch = process.argv.includes("--watch");

console.log("╔══════════════════════════════════════════════════════════════╗");
console.log("║  外贸 10 环全链路 + 刁钻边界 · 生产级端到端压测（verify-prod）  ║");
console.log("╚══════════════════════════════════════════════════════════════╝");
console.log(`[pre-check] 套件文件: apps/web/${SUITE}`);
if (!existsSync(join(WEB_DIR, SUITE))) {
  console.error("[pre-check] ❌ 压测套件文件缺失，请先实现 foreign-trade-fullchain-stress.test.ts");
  process.exit(2);
}
for (const required of [
  "src/lib/server/confidential-output-filter.ts",
  "src/lib/server/context-security/broker/context-broker.ts",
  "src/lib/server/connectors/email-connector.ts",
  "src/lib/server/orchestrator.ts",
  "src/lib/server/canary.ts",
  "src/lib/server/rollback.ts",
  "src/lib/server/proposal-engine.ts",
  "src/lib/server/scheduler/user-cron-runner.ts",
]) {
  if (!existsSync(join(WEB_DIR, required))) {
    console.error(`[pre-check] ❌ 被测模块缺失: ${required}`);
    process.exit(2);
  }
}
const skillsDir = join(REPO_ROOT, "industry-packs", "foreign-trade", "skills");
const skillsOk = existsSync(skillsDir) && statSync(skillsDir).isDirectory();
console.log(`[pre-check] 外贸行业包技能目录: ${skillsOk ? "✅" : "❌ 缺失"}`);
console.log(`[pre-check] PG 依赖: 无（内存 Prisma 代理，可在 CI 任意环境重复运行）`);
console.log("");

const bin = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const args = ["-C", "apps/web", "exec", "vitest", "run", "--config", CONFIG, "--reporter=verbose"];
if (!watch) args.push("--run");
args.push(...extraArgs);

console.log(`[run] ${bin} ${args.join(" ")}\n`);
const startedAt = Date.now();
const res = spawnSync(bin, args, { stdio: "inherit", cwd: REPO_ROOT, shell: process.platform === "win32" });
const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);

console.log("");
if (res.status === 0) {
  console.log(`✅ 压测套件全绿（耗时 ${elapsed}s）—— 外贸 10 环全链路六大闭环全部通过`);
} else {
  console.error(`❌ 压测套件存在失败用例（退出码 ${res.status}，耗时 ${elapsed}s）`);
  console.error("   修复要求：审计断言必须引用 AuditAction / ApprovalTriggerReason / ProposalTriggerReason");
  console.error("   枚举常量（AGENTS.md §3.5 / §6.2），禁止为凑绿而弱化断言。");
}
process.exit(res.status ?? 1);
