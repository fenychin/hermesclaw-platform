#!/usr/bin/env tsx
/**
 * 存量补刀：禁用「无有效邀约使用资格」的遗留 TESTER 账户（2026-11-05 治理修订）
 *
 * 背景：
 *   「过期即禁登录」治理修订（2026-11-05）生效后，sweep-expiry 只对未来
 *   ACTIVE→EXPIRED 的 campaign 联动禁用账户，且明确不做存量自愈
 *   （sweep-expiry.ts「不做存量自愈」约束）。生产中存在三类历史遗留账户，
 *   User.status 仍为 ACTIVE 但已无任何有效邀约使用资格：
 *
 *     A. 治理闭环（v3.00.23）前兑换建号、无 TesterWorkspaceBinding 行的账户
 *        （2026-08~10 生产兑换潮，见 users-overview.ts 历史兼容注释）；
 *     B. waitlist 审批创建、campaign 已过期且从未补建 binding 的账户；
 *     C. binding 已 REVOKED / 其 campaign 已终态（EXPIRED/CLOSED/REJECTED）
 *        或已过有效期，但 sweep 上线前错过联动的账户。
 *
 *   这类账户（含「手机号即账号」的旧简化邀约时代账户，User.email=手机号）
 *   仍可通过短信/密码登录旧工作区，对已过期邀约用户造成严重误解。
 *
 * 判定口径（与 tester-binding-guard fail-closed 修订一致）：
 *   候选账户 = status=ACTIVE 且 role≠admin 且 **全部** workspace 成员关系的
 *   workspace.kind 均为 TESTER（任一 STANDARD 成员关系 → 非邀约账户，跳过）。
 *   对候选账户逐 workspace 判定「使用资格存活」：
 *     - 有 binding：binding=ACTIVE 且其 campaign=ACTIVE 且未过 expiresAt；
 *     - 无 binding（waitlist 形态）：存在 campaign.workspaceId=该 ws 且
 *       status=ACTIVE 且未过 expiresAt。
 *   任一 workspace 存活 → 保留账户；全部死亡 → User.status=DISABLED。
 *
 * 安全约束：
 *   - 仅修改 User.status（ACTIVE→DISABLED）+ 置停对应 TESTER ws 内启用的
 *     UserSchedule；不删除任何数据，resume / campaign 重开可随时恢复；
 *   - 逐账户写 AuditLog（action=tester.account.suspend, riskLevel=high,
 *     reason=legacy_backfill_no_active_invite）；
 *   - 汇总写 maintenance.tester-account-backfill.completed 审计；
 *   - 默认 dry-run：仅打印处置计划；--execute 才实际写入；
 *   - 幂等：重复执行时已 DISABLED 的账户不再命中候选集。
 *
 * 用法：
 *   pnpm -F web exec tsx ../../prisma/backfill-disable-stale-tester-accounts.ts            # dry-run（默认）
 *   pnpm -F web exec tsx ../../prisma/backfill-disable-stale-tester-accounts.ts --execute  # 实际执行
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

const SYSTEM_WORKSPACE_ID = "ws-system";
const BACKFILL_REASON = "legacy_backfill_no_active_invite";

interface CandidateUser {
  id: string;
  email: string;
  testerWorkspaces: { workspaceId: string }[];
}

interface BackfillStats {
  usersScanned: number;
  testerCandidates: number;
  usersToDisable: number;
  usersSkippedAlive: number;
  schedulesDisabled: number;
}

async function isUsageRightAlive(userId: string, workspaceId: string, now: Date): Promise<boolean> {
  const binding = await prisma.testerWorkspaceBinding.findFirst({
    where: { userId, workspaceId },
    select: { bindingId: true, status: true, campaignId: true },
  });
  if (binding) {
    if (binding.status !== "ACTIVE") return false;
    const campaign = await prisma.inviteCampaign.findUnique({
      where: { campaignId: binding.campaignId },
      select: { status: true, expiresAt: true },
    });
    return !!campaign && campaign.status === "ACTIVE" && campaign.expiresAt > now;
  }
  // waitlist 形态：campaign 直接建在受邀人 TESTER ws 上（无 binding 行）
  const directCampaign = await prisma.inviteCampaign.findFirst({
    where: {
      workspaceId,
      status: "ACTIVE",
      expiresAt: { gt: now },
    },
    select: { campaignId: true },
  });
  return !!directCampaign;
}

async function main(): Promise<void> {
  const now = new Date();
  const stats: BackfillStats = {
    usersScanned: 0,
    testerCandidates: 0,
    usersToDisable: 0,
    usersSkippedAlive: 0,
    schedulesDisabled: 0,
  };
  const toDisable: CandidateUser[] = [];

  const users = await prisma.user.findMany({
    where: { status: "ACTIVE" },
    select: {
      id: true,
      email: true,
      role: true,
      workspaceMemberships: {
        select: {
          workspaceId: true,
          workspace: { select: { id: true, kind: true } },
        },
      },
    },
  });
  stats.usersScanned = users.length;

  for (const user of users) {
    // 全局管理员不纳入补刀（其权限不来自邀约体系）
    if (user.role === "admin") continue;
    if (user.workspaceMemberships.length === 0) continue;
    // 任一 STANDARD 成员关系 → 真实客户/内部账户，不属于邀约补刀范围
    const allTester = user.workspaceMemberships.every((m) => m.workspace.kind === "TESTER");
    if (!allTester) continue;

    stats.testerCandidates++;
    const wsIds = user.workspaceMemberships.map((m) => m.workspace.id);

    let anyAlive = false;
    for (const wsId of wsIds) {
      if (await isUsageRightAlive(user.id, wsId, now)) {
        anyAlive = true;
        break;
      }
    }
    if (anyAlive) {
      stats.usersSkippedAlive++;
      continue;
    }
    toDisable.push({ id: user.id, email: user.email, testerWorkspaces: wsIds.map((workspaceId) => ({ workspaceId })) });
  }

  stats.usersToDisable = toDisable.length;

  console.log("=== 无有效邀约使用资格的遗留 TESTER 账户清扫 ===");
  console.log(`模式: ${EXECUTE ? "EXECUTE（实际写入）" : "DRY-RUN（仅计划）"}`);
  console.log(`扫描 ACTIVE 用户: ${stats.usersScanned}`);
  console.log(`纯 TESTER 候选账户: ${stats.testerCandidates}`);
  console.log(`命中待禁用: ${stats.usersToDisable}`);
  console.log(`仍有存活使用资格跳过: ${stats.usersSkippedAlive}`);
  if (toDisable.length > 0) {
    console.log("--- 待禁用账户清单 ---");
    for (const u of toDisable) {
      console.log(`  ${u.email} (userId=${u.id}, testerWs=${u.testerWorkspaces.map((w) => w.workspaceId).join(",")})`);
    }
  }

  if (!EXECUTE) {
    console.log("DRY-RUN 结束：未写入任何数据。确认无误后加 --execute 执行。");
    return;
  }

  for (const user of toDisable) {
    const disabled = await prisma.user.updateMany({
      where: { id: user.id, status: "ACTIVE" },
      data: { status: "DISABLED" },
    });
    if (disabled.count === 0) continue; // 并发窗口内已被其他路径处置，幂等跳过

    const wsIds = user.testerWorkspaces.map((w) => w.workspaceId);
    const scheduleResult = await prisma.userSchedule.updateMany({
      where: { workspaceId: { in: wsIds }, enabled: true },
      data: { enabled: false },
    });
    stats.schedulesDisabled += scheduleResult.count;

    await prisma.auditLog.create({
      data: {
        workspaceId: wsIds[0],
        actor: "system:backfill",
        action: AuditAction.TESTER_ACCOUNT_SUSPEND,
        targetType: "User",
        targetId: user.id,
        detail:
          `存量补刀禁用遗留 TESTER 账户: emailFingerprint 匹配 userId=${user.id}, ` +
          `reason=${BACKFILL_REASON}, testerWorkspaces=${wsIds.join(",")}`,
        riskLevel: "high",
        status: "success",
        contextSnapshot: {
          reason: BACKFILL_REASON,
          disabledUserCount: 1,
          disabledScheduleCount: scheduleResult.count,
          testerWorkspaces: wsIds,
          policyRevision: "2026-11-05-expiry-disables-login",
        },
      },
    });
  }

  await prisma.auditLog.create({
    data: {
      workspaceId: SYSTEM_WORKSPACE_ID,
      actor: "system:backfill",
      action: "maintenance.tester-account-backfill.completed",
      targetType: "system",
      targetId: "backfill-disable-stale-tester-accounts",
      detail:
        `存量补刀完成: usersScanned=${stats.usersScanned}, testerCandidates=${stats.testerCandidates}, ` +
        `disabledUsers=${stats.usersToDisable}, skippedAlive=${stats.usersSkippedAlive}, ` +
        `schedulesDisabled=${stats.schedulesDisabled}`,
      riskLevel: "medium",
      status: "success",
      contextSnapshot: { ...stats, policyRevision: "2026-11-05-expiry-disables-login" },
    },
  });

  console.log(
    `EXECUTE 完成: 禁用账户 ${stats.usersToDisable} 个, 置停调度 ${stats.schedulesDisabled} 个, 审计已写入。`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("backfill failed:", error);
    process.exit(1);
  });
