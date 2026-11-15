#!/usr/bin/env tsx
/**
 * 回填 ProjectMember（2026-10-15 项目多用户协作上线迁移）
 *
 * 背景：
 *   项目隔离粒度从 workspace 级升级为项目级（ProjectMember 表）后，
 *   存量项目若不补录成员，普通成员将立即「看不见」自己原有权限内的全部项目。
 *   按已批准的迁移策略 A（保持存量可见性不变）执行补录：
 *
 * 策略（Workspace ADMIN 2026-10-15 批准，决策点 A）：
 *   1. 每个存量（未软删除）项目：
 *      a. Project.owner（邮箱）→ 匹配 User → 补录为 OWNER（群主）；
 *         匹配不到时回退为该 workspace 第一个 OWNER 角色的 WorkspaceMember。
 *      b. 该 workspace 全部 WorkspaceMember 补录为 MEMBER（保持升级前可见性）。
 *      c. Project.activeAgents（JSON 数组）内的智能体补录为 AGENT 型 MEMBER。
 *   2. 已存在的成员记录跳过（唯一键幂等），不覆盖既有角色。
 *   3. 每个项目的补录结果写入 AuditLog（action='project.member.backfill', riskLevel='medium'）。
 *
 * 安全约束：
 *   - 仅 INSERT ProjectMember，不修改 Project / User / Agent 任何字段
 *   - 默认 dry-run：仅打印补录计划；--execute 才实际写入
 *   - 分 workspace 逐批处理，避免长事务
 *
 * 用法：
 *   pnpm -F web exec tsx ../../prisma/backfill-project-members.ts            # dry-run（默认）
 *   pnpm -F web exec tsx ../../prisma/backfill-project-members.ts --execute  # 实际执行
 *
 * 三域归属：Hermes 平台域（数据治理）
 *
 * 退出码：0 — 成功（含 dry-run）；1 — 执行失败
 */
import { PrismaClient } from "../apps/web/src/generated/prisma-v3/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { config } from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import { AuditAction } from "../packages/agent-os/src/event-contracts/audit-action";

const EXECUTE = process.argv.includes("--execute");

// 脚本从仓库根/apps/web 的 .env 加载 DATABASE_URL（与 next dev 环境一致）
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
config({ path: path.join(repoRoot, ".env") });
config({ path: path.join(repoRoot, "apps", "web", ".env") });

function createClient(): PrismaClient {
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString, max: 5 });
  return new PrismaClient({ adapter: new PrismaPg(pool) });
}

const prisma = createClient();

interface BackfillStats {
  workspaces: number;
  projects: number;
  ownerBackfilled: number;
  ownerFallback: number;
  memberBackfilled: number;
  agentBackfilled: number;
  skippedExisting: number;
  failed: number;
}

function parseAgentIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

async function backfillProject(projectId: string, workspaceId: string, stats: BackfillStats): Promise<void> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true, owner: true, activeAgents: true } });
  if (!project) return;

  const existing = await prisma.projectMember.findMany({
    where: { projectId },
    select: { memberType: true, userId: true, agentId: true },
  });
  const existingUserIds = new Set(existing.filter((m) => m.memberType === "USER" && m.userId).map((m) => m.userId!));
  const existingAgentIds = new Set(existing.filter((m) => m.memberType === "AGENT" && m.agentId).map((m) => m.agentId!));

  const creates: Array<{ memberType: "USER" | "AGENT"; userId?: string; agentId?: string; role: string; addedBy: string }> = [];

  // a. 群主：owner 邮箱 → User；匹配不到回退 workspace 第一个 OWNER 角色
  let ownerUser = project.owner ? await prisma.user.findUnique({ where: { email: project.owner }, select: { id: true } }) : null;
  if (!ownerUser) {
    const wsOwner = await prisma.workspaceMember.findFirst({
      where: { workspaceId, role: "OWNER" },
      select: { userId: true },
      orderBy: { createdAt: "asc" },
    });
    if (wsOwner) {
      ownerUser = { id: wsOwner.userId };
      stats.ownerFallback++;
    }
  }
  if (ownerUser && !existingUserIds.has(ownerUser.id)) {
    creates.push({ memberType: "USER", userId: ownerUser.id, role: "OWNER", addedBy: "system" });
    stats.ownerBackfilled++;
  }

  // b. workspace 全员补录 MEMBER（策略 A：保持存量可见性）
  const wsMembers = await prisma.workspaceMember.findMany({
    where: { workspaceId, ...(ownerUser ? { userId: { not: ownerUser.id } } : {}) },
    select: { userId: true },
  });
  for (const wm of wsMembers) {
    if (existingUserIds.has(wm.userId)) { stats.skippedExisting++; continue; }
    creates.push({ memberType: "USER", userId: wm.userId, role: "MEMBER", addedBy: "system" });
    stats.memberBackfilled++;
  }

  // c. activeAgents → AGENT 型 MEMBER（仅补录本 workspace 内真实存在的智能体）
  const agentIds = parseAgentIds(project.activeAgents);
  if (agentIds.length > 0) {
    const agents = await prisma.agent.findMany({ where: { id: { in: agentIds }, workspaceId }, select: { id: true } });
    for (const a of agents) {
      if (existingAgentIds.has(a.id)) { stats.skippedExisting++; continue; }
      creates.push({ memberType: "AGENT", agentId: a.id, role: "MEMBER", addedBy: "system" });
      stats.agentBackfilled++;
    }
  }

  if (creates.length === 0) return;

  if (EXECUTE) {
    await prisma.projectMember.createMany({ data: creates.map((c) => ({ projectId, workspaceId, ...c })) });
    await prisma.auditLog.create({
      data: {
        workspaceId,
        actor: "system",
        action: AuditAction.PROJECT_MEMBER_BACKFILL,
        targetType: "project",
        targetId: projectId,
        detail: `项目成员存量补录: 群主+${creates.filter((c) => c.role === "OWNER").length}，成员+${creates.filter((c) => c.role === "MEMBER" && c.memberType === "USER").length}，智能体+${creates.filter((c) => c.memberType === "AGENT").length}`,
        riskLevel: "medium",
        triggeredBy: "system",
        contextSnapshot: { strategy: "A", created: creates.length },
      },
    });
  }
  console.log(`  [${EXECUTE ? "写入" : "计划"}] 项目 ${project.name} (${projectId}): +${creates.length} 成员`);
}

async function main() {
  const stats: BackfillStats = { workspaces: 0, projects: 0, ownerBackfilled: 0, ownerFallback: 0, memberBackfilled: 0, agentBackfilled: 0, skippedExisting: 0, failed: 0 };
  console.log(`=== ProjectMember 存量回填（策略 A：全员补录保持可见性）=== 模式: ${EXECUTE ? "EXECUTE" : "DRY-RUN"}`);

  try {
    const workspaces = await prisma.workspace.findMany({ where: { status: "active" }, select: { id: true, name: true } });
    stats.workspaces = workspaces.length;
    for (const ws of workspaces) {
      const projects = await prisma.project.findMany({ where: { workspaceId: ws.id, deletedAt: null }, select: { id: true } });
      console.log(`workspace ${ws.name} (${ws.id}): ${projects.length} 个项目`);
      for (const p of projects) {
        stats.projects++;
        try {
          await backfillProject(p.id, ws.id, stats);
        } catch (err) {
          stats.failed++;
          console.error(`  [失败] 项目 ${p.id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  console.log("=== 回填统计 ===");
  console.log(JSON.stringify(stats, null, 2));
  if (!EXECUTE) console.log("（dry-run 未写入；加 --execute 实际执行）");
  if (stats.failed > 0) process.exit(1);
}

main().catch((e) => { console.error("回填失败:", e); process.exit(1); });
