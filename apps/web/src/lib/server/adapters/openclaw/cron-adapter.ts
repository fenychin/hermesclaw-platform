/**
 * OpenClaw Cron 适配器 — 将上游 OpenClaw Cron HTTP API 接入 HermesClaw 调度系统
 *
 * 三域归属：OpenClaw Execution Runtime（执行面）
 * 契约：OpenClaw Cron API v0.2.1+
 *
 * 职责：
 * - 封装 OpenClaw Cron HTTP 调用（cronCreate / cronList / cronDelete / cronTrigger）
 * - 失败时降级到本地 Prisma（保持数据闭环）
 * - 不承担策略决策（属 Hermes Control Kernel）
 */

import { OpenClawHttpClient } from "@hermesclaw/openclaw-adapter";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

/** 获取 OpenClaw Cron 客户端（单例） */
let _cronClient: OpenClawHttpClient | null = null;

function getCronClient(): OpenClawHttpClient | null {
  const baseUrl = process.env.OPENCLAW_GATEWAY_BASE_URL;
  const apiKey = process.env.OPENCLAW_API_KEY || "";

  if (!baseUrl || baseUrl.includes("mock") || baseUrl.includes("localhost")) {
    return null; // 开发/mock 模式，降级到本地 Prisma
  }

  if (!_cronClient) {
    _cronClient = new OpenClawHttpClient({ baseUrl, apiKey });
  }
  return _cronClient;
}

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
 * 创建定时任务 — 优先走 OpenClaw Cron，失败降级到本地 Prisma
 */
export async function createScheduleViaOpenClaw(
  input: CronScheduleInput,
): Promise<CronScheduleResult> {
  const client = getCronClient();

  if (client) {
    try {
      const result = await client.cronCreate({
        name: input.name,
        cronExpression: input.cronExpression,
        description: input.description,
        workflowId: input.workflowId,
        agentId: input.agentId,
        metadata: { workspaceId: input.workspaceId, source: "hermesclaw-chat" },
      });

      // 同步写入本地 DB（用于列表查询 + 离线可用）
      const { parseCronSchedule } = await import("@/lib/server/scheduler/cron-utils");
      const local = await prisma.userSchedule.create({
        data: {
          workspaceId: input.workspaceId,
          name: input.name,
          description: input.description || null,
          cronExpression: input.cronExpression,
          timezone: "UTC",
          enabled: input.enabled ?? true,
          nextRunAt: parseCronSchedule({ cronExpression: input.cronExpression, timezone: "UTC" }),
          templateId: input.enabled === false ? "__ai_generated__" : null,
        },
        select: { id: true, name: true, cronExpression: true },
      });

      logger.info("[OpenClaw Cron] 任务创建成功", {
        openclawJobId: result.job.id,
        localScheduleId: local.id,
        name: input.name,
      });

      return {
        id: local.id,
        name: input.name,
        cronExpression: input.cronExpression,
        description: input.description,
        enabled: input.enabled ?? true,
        source: "openclaw",
        openclawJobId: result.job.id,
      };
    } catch (err) {
      logger.warn("[OpenClaw Cron] 上游创建失败，降级到本地 Prisma", {
        error: err instanceof Error ? err.message : "未知",
        name: input.name,
      });
      // 降级到本地创建
      return createLocalSchedule(input);
    }
  }

  // 无 OpenClaw 客户端 → 本地创建
  return createLocalSchedule(input);
}

/** 本地 Prisma 创建（降级路径） */
async function createLocalSchedule(input: CronScheduleInput): Promise<CronScheduleResult> {
  const { parseCronSchedule } = await import("@/lib/server/scheduler/cron-utils");
  const schedule = await prisma.userSchedule.create({
    data: {
      workspaceId: input.workspaceId,
      name: input.name,
      description: input.description || null,
      cronExpression: input.cronExpression,
      timezone: "UTC",
      enabled: input.enabled ?? true,
      nextRunAt: parseCronSchedule({ cronExpression: input.cronExpression, timezone: "UTC" }),
      templateId: input.enabled === false ? "__ai_generated__" : null,
    },
    select: { id: true, name: true, cronExpression: true },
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
 * 列出所有 Cron 任务 — 优先从 OpenClaw 拉取，失败降级到本地
 */
export async function listSchedulesViaOpenClaw(
  workspaceId: string,
): Promise<CronScheduleResult[]> {
  const client = getCronClient();

  if (client) {
    try {
      const result = await client.cronList({ limit: 100 });
      return result.jobs.map((j) => ({
        id: j.id ?? "",
        name: j.name,
        cronExpression: j.cronExpression,
        description: j.description,
        enabled: j.enabled ?? true,
        source: "openclaw" as const,
        openclawJobId: j.id,
      }));
    } catch (err) {
      logger.warn("[OpenClaw Cron] 列表查询失败，降级到本地", {
        error: err instanceof Error ? err.message : "未知",
      });
    }
  }

  // 降级：从本地 Prisma 查询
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
 * 删除 Cron 任务 — 优先从 OpenClaw 删除，同时删除本地记录
 */
export async function deleteScheduleViaOpenClaw(
  id: string,
  workspaceId: string,
): Promise<{ deleted: boolean }> {
  const client = getCronClient();

  if (client) {
    try {
      await client.cronDelete(id);
    } catch (err) {
      logger.warn("[OpenClaw Cron] 上游删除失败", {
        id,
        error: err instanceof Error ? err.message : "未知",
      });
    }
  }

  // 同时删除本地记录
  await prisma.userSchedule.deleteMany({
    where: { id, workspaceId },
  });

  return { deleted: true };
}
