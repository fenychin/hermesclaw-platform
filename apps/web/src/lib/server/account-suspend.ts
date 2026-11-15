/**
 * 账户级暂停 / 恢复服务（B，docs/invite-governance-closure-hardening.md P2）
 *
 * 三域归属：Hermes / Governance
 *
 * suspend 语义（方案 §B，复用 revoke/route.ts 的禁用语义收敛为共享服务）：
 *   1. binding ACTIVE → REVOKED（条件 updateMany 防并发，@@unique([userId, campaignId])
 *      决定 resume 只能原地置回、不能新建）；
 *   2. User.status ACTIVE → DISABLED（auth 层 jwt callback 每次刷新查 DB，
 *      已有 session 立即失效、登录全链路拦截，无需清 session）
 *      —— 仅 disableUser=true（默认，治理端「暂停账户」）时执行；sweep 过期
 *      联动传 false：账户必须保留（2026-10-23），访问阻断由绑定守卫承担；
 *   3. 未兑换 token（ISSUED）→ REVOKED（单账户场景通常已 REDEEMED，幂等 no-op）；
 *   4. 该 TESTER ws 内启用的 UserSchedule 置停（enabled=false，cron runner 只取
 *      enabled=true，即停后续调度）；
 *   5. 事务内逐条审计 tester.account.suspend（含 schedule 置停与 token 撤销汇总）；
 *      事务提交后异步取消该 ws 进行中的 WorkflowRun（cancelWorkflowRun 自带审计
 *      与 ExecutionEvent，失败仅记录 warning 不回滚状态变更）。
 *
 * resume 语义（方案 §B）：
 *   global admin 前置（路由层）+ 目标账户 email 与 binding token email 一致 →
 *   User DISABLED → ACTIVE + binding REVOKED → ACTIVE + 调度恢复 + 审计
 *   tester.account.resume。
 *   2026-11-14 补充：binding 仍 ACTIVE 但 User 为 DISABLED（存量补刀等只改
 *   User 的治理路径产物）同样可恢复 —— 只恢复账户与调度，不重复拨 binding。
 *
 * 邮箱一致性：User.email 唯一索引是账户身份键；binding 经 tokenId 关联的
 * InviteToken.emailFingerprint = sha256(normalized email)（token-hash.ts）。
 * resume 校验 token 未被复用（fingerprint 未命中其他 token）即视为一致。
 *
 * RBAC 前置：路由层负责 resolveCampaignReadScope + requireGlobalAdmin（suspend）。
 */

import { prisma } from "@/lib/prisma";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { fingerprintEmail } from "@/lib/server/invite/token-hash";

export interface SuspendAccountInput {
  bindingId: string;
  campaignId: string;
  actor: string;
  reason?: string;
  /** 事务提交后是否取消该 ws 进行中的 WorkflowRun（默认 true） */
  cancelRuns?: boolean;
  /**
   * 是否联动禁用 User 账户（默认 true，与治理端「暂停账户」语义一致）。
   * 2026-11-05 治理修订「过期即禁登录」：sweep 过期联动同样传 true ——
   * 邀约过期 = 使用权终止，账户必须同步失去登录能力（登录闸门唯一信任源是
   * User.status，请求级守卫覆盖不了无 binding 账户与未包装路由）。
   * 账户数据完整保留；resume / campaign 重开（reopen-extend）可随时恢复。
   */
  disableUser?: boolean;
}

export interface ResumeAccountInput {
  bindingId: string;
  campaignId: string;
  actor: string;
  reason?: string;
}

export type SuspendAccountResult =
  | {
      kind: "success";
      bindingId: string;
      userId: string;
      workspaceId: string;
      revokedTokenCount: number;
      disabledScheduleCount: number;
      cancelledRunCount: number;
      /** 实际被置为 DISABLED 的用户数（disableUser=false 时恒为 0，账户保留） */
      disabledUserCount: number;
    }
  | { kind: "already-suspended"; bindingId: string }
  | { kind: "binding-not-in-campaign"; bindingId: string }
  | { kind: "not-found" };

export type ResumeAccountResult =
  | {
      kind: "success";
      bindingId: string;
      userId: string;
      workspaceId: string;
      restoredScheduleCount: number;
    }
  | { kind: "already-active"; bindingId: string }
  | { kind: "binding-not-in-campaign"; bindingId: string }
  | { kind: "email-mismatch"; bindingId: string }
  | { kind: "not-found" };

/** 活跃 run 状态集（与 cancelWorkflowRun 语义一致） */
const ACTIVE_RUN_STATUSES = ["pending", "running", "waiting"] as const;

/**
 * 暂停单个邀约账户（binding + User + token + 调度 + 进行中 run）。
 *
 * - 条件 updateMany（WHERE status='ACTIVE'）防并发双暂停；
 * - 状态变更与审计在同一事务内；run 取消在事务外 best-effort。
 */
export async function suspendCampaignAccount(
  input: SuspendAccountInput,
): Promise<SuspendAccountResult> {
  const { bindingId, campaignId, actor, reason, cancelRuns = true, disableUser = true } = input;

  const binding = await prisma.testerWorkspaceBinding.findUnique({
    where: { bindingId },
    select: {
      bindingId: true,
      userId: true,
      workspaceId: true,
      campaignId: true,
      tokenId: true,
      status: true,
    },
  });

  if (!binding) return { kind: "not-found" };
  // 必须属于该 campaign：防止借治理通道误操作其他 campaign 的 binding
  if (binding.campaignId !== campaignId) {
    return { kind: "binding-not-in-campaign", bindingId };
  }
  if (binding.status === "REVOKED") {
    return { kind: "already-suspended", bindingId };
  }

  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    // 1. 条件 UPDATE: ACTIVE → REVOKED（防并发；失败则幂等短路）
    const update = await tx.testerWorkspaceBinding.updateMany({
      where: { bindingId, status: "ACTIVE" },
      data: {
        status: "REVOKED",
        revokedAt: now,
        revokedBy: actor,
      },
    });

    if (update.count === 0) {
      return { shortCircuited: true as const };
    }

    // 2. 禁用账户（auth 层登录拦截 + JWT 刷新立即失效）
    //    disableUser=false 时跳过（仅限显式声明「只停权不禁户」的调用方；
    //    过期联动自 2026-11-05 起同样禁用，见「过期即禁登录」治理修订）
    let disabledUserCount = 0;
    if (disableUser) {
      const disabledUsers = await tx.user.updateMany({
        where: { id: binding.userId, status: "ACTIVE" },
        data: { status: "DISABLED" },
      });
      disabledUserCount = disabledUsers.count;
    }

    // 3. 未兑换 token → REVOKED（幂等：已 REDEEMED/REVOKED 不受影响）
    let revokedTokenCount = 0;
    if (binding.tokenId) {
      const revokedTokens = await tx.inviteToken.updateMany({
        where: { tokenId: binding.tokenId, status: "ISSUED" },
        data: {
          status: "REVOKED",
          revokedAt: now,
          revokedReason: `account_suspended:${bindingId}`,
        },
      });
      revokedTokenCount = revokedTokens.count;
    }

    // 4. 该 TESTER ws 内启用的调度置停（cron runner 只取 enabled=true）
    const disabledSchedules = await tx.userSchedule.updateMany({
      where: { workspaceId: binding.workspaceId, enabled: true },
      data: { enabled: false },
    });

    // 5. 事务内审计（contextSnapshot 不含明文 email，PII 最小化）
    await tx.auditLog.create({
      data: {
        workspaceId: binding.workspaceId,
        actor,
        action: AuditAction.TESTER_ACCOUNT_SUSPEND,
        targetType: "TesterWorkspaceBinding",
        targetId: bindingId,
        detail:
          `暂停邀约账户: bindingId=${bindingId}, userId=${binding.userId}` +
          (reason ? `, reason=${reason}` : ""),
        riskLevel: "high",
        status: "success",
        contextSnapshot: {
          campaignId,
          bindingId,
          userId: binding.userId,
          workspaceId: binding.workspaceId,
          tokenId: binding.tokenId,
          previousStatus: "ACTIVE",
          newStatus: "REVOKED",
          accountStatus: disableUser ? "DISABLED" : "ACTIVE",
          disabledUserCount,
          revokedTokenCount,
          disabledScheduleCount: disabledSchedules.count,
          reason: reason ?? null,
          suspendedBy: actor,
        },
      },
    });

    return {
      shortCircuited: false as const,
      revokedTokenCount,
      disabledScheduleCount: disabledSchedules.count,
      disabledUserCount,
    };
  });

  if (result.shortCircuited) {
    return { kind: "already-suspended", bindingId };
  }

  // 6. 事务外 best-effort：取消该 ws 进行中的 WorkflowRun
  //    （cancelWorkflowRun 自带审计 + ExecutionEvent，不宜塞进同一事务；失败不回滚）
  let cancelledRunCount = 0;
  if (cancelRuns) {
    try {
      const activeRuns = await prisma.workflowRun.findMany({
        where: {
          workspaceId: binding.workspaceId,
          status: { in: [...ACTIVE_RUN_STATUSES] },
        },
        select: { runId: true },
      });
      const { cancelWorkflowRun } = await import(
        "@/lib/server/workflow/runtime-engine"
      );
      for (const run of activeRuns) {
        try {
          await cancelWorkflowRun(run.runId, binding.workspaceId, actor);
          cancelledRunCount += 1;
        } catch (runError) {
          console.warn(
            `[suspendCampaignAccount] 取消 run 失败（不阻塞暂停）: ${run.runId}`,
            runError,
          );
        }
      }
    } catch (error) {
      console.warn(
        `[suspendCampaignAccount] 查询/取消活跃 run 失败（不阻塞暂停）`,
        error,
      );
    }
  }

  return {
    kind: "success",
    bindingId,
    userId: binding.userId,
    workspaceId: binding.workspaceId,
    revokedTokenCount: result.revokedTokenCount,
    disabledScheduleCount: result.disabledScheduleCount,
    cancelledRunCount,
    disabledUserCount: result.disabledUserCount,
  };
}

/**
 * 恢复单个邀约账户。
 *
 * 前置：路由层已确保调用方为 global admin（方案 §B：resume 仅 global admin）。
 * 邮箱一致性：binding.token.emailFingerprint 必须仍等于 fingerprintEmail(目标账户 email)
 * —— 即该 token 仍归属此邮箱，未被改绑/复用。
 */
export async function resumeCampaignAccount(
  input: ResumeAccountInput,
): Promise<ResumeAccountResult> {
  const { bindingId, campaignId, actor, reason } = input;

  const binding = await prisma.testerWorkspaceBinding.findUnique({
    where: { bindingId },
    select: {
      bindingId: true,
      userId: true,
      workspaceId: true,
      campaignId: true,
      tokenId: true,
      status: true,
      token: { select: { emailFingerprint: true, status: true } },
    },
  });

  if (!binding) return { kind: "not-found" };
  if (binding.campaignId !== campaignId) {
    return { kind: "binding-not-in-campaign", bindingId };
  }

  // 2026-10-23 保留账户要求：resume 不因 campaign 终态（EXPIRED/CLOSED）被阻断
  // —— 过期联动只撤绑定不禁账户（disableUser=false），管理员可随时恢复已审批
  // 账户的使用权；且已移除 sweep 自愈扫描，不存在「恢复后被自动再撤销」的抖动。

  // 邮箱一致性校验：token 仍归属该账户邮箱（fingerprint 相等）。
  // TesterWorkspaceBinding 无 user 关系（schema 仅 userId 标量），单独查询。
  const targetUser = await prisma.user.findUnique({
    where: { id: binding.userId },
    select: { id: true, email: true, status: true },
  });

  // 2026-11-14 修复：binding 仍为 ACTIVE、但账户已被治理路径置为 DISABLED
  // （存量补刀只改 User.status 不动 binding）时，同样必须走恢复通道 ——
  // 原实现直接返回 already-active，导致这类账户既不会被重开/延期联动恢复，
  // 也无法通过治理端「恢复使用」找回（binding 无 REVOKED 可拨回）。
  const accountOnlyRestore =
    binding.status === "ACTIVE" && targetUser?.status === "DISABLED";
  if (binding.status === "ACTIVE" && !accountOnlyRestore) {
    return { kind: "already-active", bindingId };
  }

  const targetEmail = targetUser?.email ?? null;
  const tokenFingerprint = binding.token?.emailFingerprint ?? null;
  if (
    !targetEmail ||
    !tokenFingerprint ||
    tokenFingerprint !== fingerprintEmail(targetEmail)
  ) {
    return { kind: "email-mismatch", bindingId };
  }

  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    // 1. 条件 UPDATE: REVOKED → ACTIVE（防并发；@@unique([userId, campaignId]) 原地恢复）
    //    accountOnlyRestore（binding 本就 ACTIVE）跳过本步，仅恢复账户可用性
    if (!accountOnlyRestore) {
      const update = await tx.testerWorkspaceBinding.updateMany({
        where: { bindingId, status: "REVOKED" },
        data: {
          status: "ACTIVE",
          revokedAt: null,
          revokedBy: null,
        },
      });

      if (update.count === 0) {
        return { shortCircuited: true as const };
      }
    }

    // 2. 账户 DISABLED → ACTIVE（仅当仍处 DISABLED，避免误改其他状态来源）
    await tx.user.updateMany({
      where: { id: binding.userId, status: "DISABLED" },
      data: { status: "ACTIVE" },
    });

    // 3. 调度恢复（suspend 时被置停的全部恢复）
    const restoredSchedules = await tx.userSchedule.updateMany({
      where: { workspaceId: binding.workspaceId, enabled: false },
      data: { enabled: true },
    });

    // 4. 事务内审计
    await tx.auditLog.create({
      data: {
        workspaceId: binding.workspaceId,
        actor,
        action: AuditAction.TESTER_ACCOUNT_RESUME,
        targetType: "TesterWorkspaceBinding",
        targetId: bindingId,
        detail:
          `恢复邀约账户: bindingId=${bindingId}, userId=${binding.userId}` +
          (accountOnlyRestore ? "（binding 仍 ACTIVE，仅恢复已禁用账户）" : "") +
          (reason ? `, reason=${reason}` : ""),
        riskLevel: "medium",
        status: "success",
        contextSnapshot: {
          campaignId,
          bindingId,
          userId: binding.userId,
          workspaceId: binding.workspaceId,
          previousStatus: binding.status,
          newStatus: "ACTIVE",
          accountStatus: "ACTIVE",
          accountOnlyRestore,
          restoredScheduleCount: restoredSchedules.count,
          reason: reason ?? null,
          resumedBy: actor,
          resumedAt: now.toISOString(),
        },
      },
    });

    return { shortCircuited: false as const, restoredScheduleCount: restoredSchedules.count };
  });

  if (result.shortCircuited) {
    return { kind: "already-active", bindingId };
  }

  return {
    kind: "success",
    bindingId,
    userId: binding.userId,
    workspaceId: binding.workspaceId,
    restoredScheduleCount: result.restoredScheduleCount,
  };
}
