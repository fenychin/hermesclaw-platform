/**
 * Cron 调度适配器 — 纯本地 Prisma 实现
 *
 * 三域归属：HermesClaw 调度系统（本地数据闭环）
 *
 * 历史：曾优先走 OpenClaw Cron HTTP API（A 套），失败降级到本地 Prisma。
 * 2026-09 拆除 A 套 HTTP 传输层（真实 Gateway 无 REST API，恒 404），
 * 本地 Prisma 路径从"降级"提升为唯一主路径，函数签名保持不变。
 *
 * 职责：
 * - 定时任务的本地创建 / 列表 / 删除（prisma.userSchedule）
 * - 不承担策略决策（属 Hermes Control Kernel）
 */

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

export interface CronScheduleInput {
  name: string;
  cronExpression: string;
  description?: string;
  workspaceId: string;
  workflowId?: string;
  agentId?: string;
  /** 是否立即启用 */
  enabled?: boolean;
}

export interface CronScheduleResult {
  id: string;
  name: string;
  cronExpression: string;
  description?: string;
  enabled: boolean;
  source: "openclaw" | "local";
  openclawJobId?: string;
}

/**
 * 创建定时任务 — 写入本地 Prisma（userSchedule）
 */
export async function createScheduleViaOpenClaw(
  input: CronScheduleInput,
): Promise<CronScheduleResult> {
  const { computeNextRunAt } = await import("@/lib/server/scheduler/cron-utils");
  const schedule = await prisma.userSchedule.create({
    data: {
      workspaceId: input.workspaceId,
      name: input.name,
      description: input.description || null,
      cronExpression: input.cronExpression,
      enabled: input.enabled ?? true,
      nextRunAt: computeNextRunAt(input.cronExpression),
      templateId: input.enabled === false ? "__ai_generated__" : null,
    },
    select: { id: true, name: true, cronExpression: true },
  });

  logger.info("[Cron] 本地定时任务创建成功", {
    scheduleId: schedule.id,
    name: input.name,
    cronExpression: input.cronExpression,
  });

  return {
    id: schedule.id,
    name: schedule.name,
    cronExpression: schedule.cronExpression,
    description: input.description,
    enabled: input.enabled ?? true,
    source: "local",
  };
}

/**
 * 列出定时任务 — 从本地 Prisma 查询
 */
export async function listSchedulesViaOpenClaw(
  workspaceId: string,
): Promise<CronScheduleResult[]> {
  const local = await prisma.userSchedule.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, description: true, cronExpression: true, enabled: true },
  });

  return local.map((s) => ({
    id: s.id,
    name: s.name,
    cronExpression: s.cronExpression,
    description: s.description ?? undefined,
    enabled: s.enabled,
    source: "local" as const,
  }));
}

/**
 * 删除定时任务 — 删除本地 Prisma 记录
 */
export async function deleteScheduleViaOpenClaw(
  id: string,
  workspaceId: string,
): Promise<{ deleted: boolean }> {
  const result = await prisma.userSchedule.deleteMany({
    where: { id, workspaceId },
  });

  return { deleted: result.count > 0 };
}
