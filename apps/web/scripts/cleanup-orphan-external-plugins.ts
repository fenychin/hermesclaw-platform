#!/usr/bin/env tsx
/**
 * 孤儿外部插件清理（2026-11-06 存量治理轮）
 *
 * 背景：
 *   v3.00.25.10 将 external-plugins.json 目录从 10 个插件收缩至 1 个（notion-mcp），
 *   旧目录时期的已安装 Skill（source=EXTERNAL, category=external:<pluginId>）留存为
 *   「目录外存量插件」：市场上可见但无法停用（目录依赖死锁，已于同轮修复为 Skill 真源卸载）、
 *   无人工核对的中文介绍、仅注入提示词无真实执行能力。
 *   按 Workspace ADMIN 2026-11-06 批准的处置方案执行清理：目录外存量一律软删除，
 *   白名单（--keep）与目录内插件保留。
 *
 * 策略（AGENTS.md §3.5 维护清理约定）：
 *   1. 清理对象：status=active 且 source=EXTERNAL 且 category=external:<id>，
 *      且 <id> 不在当前目录（seed JSON + CuratedPlugin active）中的 Skill；
 *      external:dev-* 前缀（本地 dev 市场）不受影响。
 *   2. 仅软删除（status=inactive），禁止物理删除（§3.5）。
 *   3. 仍被 SkillBinding（approvalStatus=approved）绑定的技能跳过并列出 ——
 *      与 deleteSkillRecord 守卫一致，需先人工解绑，脚本不 force。
 *   4. 每条清理二阶段审计（pending → success/failed），action 复用
 *      'plugin.external.uninstall'（与卸载路由同源可检索），contextSnapshot
 *      标记 executor/batchId 供批量溯源。
 *   5. 幂等：inactive 记录天然不再命中；重跑安全。
 *
 * 用法：
 *   pnpm -F web exec tsx scripts/cleanup-orphan-external-plugins.ts                # 报告（dry-run，默认）
 *   pnpm -F web exec tsx scripts/cleanup-orphan-external-plugins.ts --execute      # 实际清理
 *   pnpm -F web exec tsx scripts/cleanup-orphan-external-plugins.ts --keep=a,b     # 报告 + 保留白名单预演
 *   pnpm -F web exec tsx scripts/cleanup-orphan-external-plugins.ts --execute --keep=a,b
 *
 * 三域归属：Hermes 平台域（数据治理）
 *
 * 退出码：0 — 成功（含 dry-run）；1 — 执行失败
 */
import { PrismaClient } from "../src/generated/prisma-v3/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { config } from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import EXTERNAL_PLUGINS from "../src/data/external-plugins.json";

const EXECUTE = process.argv.includes("--execute");
const keepArg = process.argv.find((a) => a.startsWith("--keep="));
/** 保留白名单：--keep=id1,id2（逗号分隔 pluginId），这些目录外存量不清理 */
const KEEP = new Set(
  (keepArg ? keepArg.slice("--keep=".length) : "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);
const BATCH_ID = `orphan-cleanup-${new Date().toISOString().slice(0, 10)}-${Date.now().toString(36)}`;

// 脚本从仓库根/apps/web 的 .env 加载 DATABASE_URL（与 next dev 环境一致）
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
config({ path: path.join(repoRoot, ".env") });
config({ path: path.join(repoRoot, "apps", "web", ".env") });

function createClient(): PrismaClient {
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString, max: 5 });
  return new PrismaClient({ adapter: new PrismaPg(pool) });
}

const prisma = createClient();

/** 当前插件目录 = 静态 seed + CuratedPlugin（status=active 覆盖层），与 listExternalPlugins 同口径 */
async function loadCatalogIds(): Promise<Set<string>> {
  const catalog = new Set<string>(
    (EXTERNAL_PLUGINS as Array<{ id: string }>).map((p) => p.id)
  );
  const rows = await prisma.curatedPlugin.findMany({
    where: { status: "active" },
    select: { pluginId: true },
  });
  for (const r of rows) catalog.add(r.pluginId);
  return catalog;
}

interface CleanupCandidate {
  skillId: string;
  skillName: string;
  pluginId: string;
  workspaceId: string;
  workspaceName: string;
  description: string;
  createdAt: Date;
  agentBindings: number;
  projectBindings: number;
}

interface Stats {
  totalActive: number;
  inCatalog: number;
  devMarket: number;
  orphans: number;
  cleaned: number;
  skippedBound: number;
  failed: number;
}

function pluginIdOf(category: string): string {
  return category.replace(/^external:/, "");
}

async function main() {
  console.log(
    `=== 孤儿外部插件清理 === 模式: ${EXECUTE ? "EXECUTE（实际写入）" : "DRY-RUN（仅报告）"} | 保留白名单: ${KEEP.size ? [...KEEP].join(", ") : "（无）"} | batchId: ${BATCH_ID}`
  );

  const stats: Stats = { totalActive: 0, inCatalog: 0, devMarket: 0, orphans: 0, cleaned: 0, skippedBound: 0, failed: 0 };
  const catalog = await loadCatalogIds();
  console.log(`当前目录插件数（seed + Curated active）: ${catalog.size} → ${[...catalog].join(", ")}`);

  const workspaces = await prisma.workspace.findMany({ select: { id: true, name: true } });
  const wsName = new Map(workspaces.map((w) => [w.id, w.name]));

  const skills = await prisma.skill.findMany({
    where: { source: "EXTERNAL", category: { startsWith: "external:" }, status: "active" },
    select: { id: true, name: true, category: true, description: true, workspaceId: true, createdAt: true },
    orderBy: [{ workspaceId: "asc" }, { createdAt: "desc" }],
  });
  stats.totalActive = skills.length;

  const candidates: CleanupCandidate[] = [];
  for (const s of skills) {
    const pluginId = pluginIdOf(s.category);
    if (catalog.has(pluginId)) {
      stats.inCatalog++;
      continue; // 目录内（当前为 notion-mcp）→ 保留
    }
    if (pluginId.startsWith("dev-")) {
      stats.devMarket++;
      continue; // 本地 dev 市场插件（external:dev-*）→ 由 dev 市场管理，不在本脚本范围
    }
    // 绑定计数：SkillBinding（approved，删除守卫真源）+ ProjectSkillBinding（不阻断但需可见）
    const [agentBindings, projectBindings] = await Promise.all([
      prisma.skillBinding.count({ where: { skillId: s.id, approvalStatus: "approved" } }),
      prisma.projectSkillBinding.count({ where: { skillId: s.id } }),
    ]);
    candidates.push({
      skillId: s.id,
      skillName: s.name,
      pluginId,
      workspaceId: s.workspaceId,
      workspaceName: wsName.get(s.workspaceId) ?? s.workspaceId,
      description: s.description,
      createdAt: s.createdAt,
      agentBindings,
      projectBindings,
    });
  }

  const toClean = candidates.filter((c) => !KEEP.has(c.pluginId));
  const kept = candidates.filter((c) => KEEP.has(c.pluginId));
  stats.orphans = candidates.length;

  // ---- 报告 ----
  console.log(`\n盘点：active 外部插件共 ${stats.totalActive} 条 = 目录内 ${stats.inCatalog} + dev 市场 ${stats.devMarket} + 目录外存量 ${stats.orphans}`);
  if (candidates.length > 0) {
    console.log("\n—— 目录外存量（孤儿）清单 ——");
    for (const c of candidates) {
      const action = KEEP.has(c.pluginId)
        ? "保留（白名单）"
        : c.agentBindings > 0
          ? `跳过（${c.agentBindings} 个智能体绑定，需先解绑）`
          : "软删除";
      console.log(
        `  [${action}] ${c.pluginId} | ws=${c.workspaceName} | 安装于 ${c.createdAt.toISOString().slice(0, 10)} | Agent绑定 ${c.agentBindings} / 项目引用 ${c.projectBindings} | ${c.description.slice(0, 40)}`
      );
    }
  }
  if (kept.length > 0) console.log(`\n白名单保留 ${kept.length} 条，本轮不动。`);
  console.log(`\n计划软删除 ${toClean.filter((c) => c.agentBindings === 0).length} 条；跳过（有绑定）${toClean.filter((c) => c.agentBindings > 0).length} 条。`);

  // ---- 执行 ----
  if (!EXECUTE) {
    console.log("\nDRY-RUN 结束：未写入任何数据。确认后加 --execute 执行。");
    await prisma.$disconnect();
    return;
  }

  for (const c of toClean) {
    if (c.agentBindings > 0) {
      stats.skippedBound++;
      continue; // 与 deleteSkillRecord 守卫一致，不 force
    }
    // §3.5 二阶段审计：pending 预记录 → 软删 → 回填 success/failed
    let auditId: string | null = null;
    try {
      const entry = await prisma.auditLog.create({
        data: {
          workspaceId: c.workspaceId,
          actor: "system",
          action: "plugin.external.uninstall",
          targetType: "skill",
          targetId: c.skillId,
          detail: `[${BATCH_ID}] 孤儿外部插件清理（pending）: ${c.skillName}（目录外存量，pluginId=${c.pluginId}）`,
          riskLevel: "low",
          triggeredBy: "system",
          workflowRunId: null,
          contextSnapshot: {
            phase: "pending",
            executor: "cleanup-orphan-external-plugins",
            batchId: BATCH_ID,
            pluginId: c.pluginId,
            reason: "orphan-catalog-removed",
          },
        },
      });
      auditId = entry.id;
      await prisma.skill.update({ where: { id: c.skillId }, data: { status: "inactive" } });
      await prisma.auditLog.update({
        where: { id: auditId },
        data: {
          status: "success",
          detail: `[${BATCH_ID}] 孤儿外部插件已软删除: ${c.skillName}（pluginId=${c.pluginId}，status=inactive，可重装复活）`,
          contextSnapshot: {
            phase: "success",
            executor: "cleanup-orphan-external-plugins",
            batchId: BATCH_ID,
            pluginId: c.pluginId,
            reason: "orphan-catalog-removed",
          },
        },
      });
      stats.cleaned++;
      console.log(`  [已清理] ${c.pluginId} @ ${c.workspaceName}（skill ${c.skillId}）`);
    } catch (err) {
      stats.failed++;
      console.error(`  [失败] ${c.pluginId} @ ${c.workspaceId}: ${err instanceof Error ? err.message : String(err)}`);
      if (auditId) {
        await prisma.auditLog
          .update({
            where: { id: auditId },
            data: {
              status: "failed",
              detail: `[${BATCH_ID}] 孤儿外部插件清理失败: ${c.skillName}（pluginId=${c.pluginId}）: ${err instanceof Error ? err.message : String(err)}`,
              contextSnapshot: {
                phase: "failed",
                executor: "cleanup-orphan-external-plugins",
                batchId: BATCH_ID,
                pluginId: c.pluginId,
                reason: "orphan-catalog-removed",
              },
            },
          })
          .catch(() => {});
      }
    }
  }

  // ---- 汇总审计（maintenance.* 命名规范，§3.5）----
  await prisma.auditLog.create({
    data: {
      workspaceId: workspaces[0]?.id ?? "default",
      actor: "system",
      action: "maintenance.orphan-external-plugin-cleanup.completed",
      targetType: "skill",
      targetId: BATCH_ID,
      detail: `孤儿外部插件清理完成: 盘点 ${stats.totalActive}（目录内 ${stats.inCatalog} / dev ${stats.devMarket} / 孤儿 ${stats.orphans}），软删 ${stats.cleaned}，跳过绑定 ${stats.skippedBound}，失败 ${stats.failed}，白名单保留 ${kept.length}`,
      riskLevel: "low",
      triggeredBy: "system",
      status: "success",
      workflowRunId: null,
      contextSnapshot: { executor: "cleanup-orphan-external-plugins", batchId: BATCH_ID, ...stats, kept: [...KEEP] },
    },
  });

  console.log(`\n完成：软删 ${stats.cleaned} / 跳过绑定 ${stats.skippedBound} / 失败 ${stats.failed}。汇总审计已写入（maintenance.orphan-external-plugin-cleanup.completed）。`);
  await prisma.$disconnect();
  if (stats.failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error("脚本执行失败:", err instanceof Error ? err.message : String(err));
  // §3.5：维护脚本失败结果也必须落审计（maintenance.<task>.failed）
  try {
    const { PrismaClient: PC } = await import("../src/generated/prisma-v3/client");
    const { PrismaPg: PP } = await import("@prisma/adapter-pg");
    const pool2 = new Pool({ connectionString: process.env["DATABASE_URL"], max: 2 });
    const p2 = new PC({ adapter: new PP(pool2) });
    await p2.auditLog.create({
      data: {
        workspaceId: "ws-system",
        actor: "system",
        action: "maintenance.orphan-external-plugin-cleanup.failed",
        targetType: "skill",
        targetId: BATCH_ID,
        detail: `孤儿外部插件清理脚本失败: ${err instanceof Error ? err.message : String(err)}`,
        riskLevel: "medium",
        triggeredBy: "system",
        status: "failed",
        workflowRunId: null,
        contextSnapshot: { executor: "cleanup-orphan-external-plugins", batchId: BATCH_ID, keep: [...KEEP] },
      },
    });
    await p2.$disconnect();
    await pool2.end();
  } catch {
    // 审计兜底失败（如连接不可用）：仅保留控制台错误
  }
  process.exit(1);
});
