/**
 * 用户级定时任务调度执行器（M11.3 Phase 2 v3.43.00-dev）
 *
 * 三域归属：OpenClaw Execution Runtime
 * —— 本模块负责「按 cron 表达式触发用户级定时任务」，
 *    属于执行面，不承担策略决策（属 Hermes Control Kernel）。
 *
 * 治理依据：
 *   - AGENTS.md §3.6 v3.43.00-dev：Serverless 超时统一委托给 Cron 巡检补偿器
 *   - AGENTS.md §3.5.1 v3.28.00-dev：workflowRunId 必须为顶层字段
 *   - AGENTS.md §6.2：schedule.execution.* 审计动作
 *
 * 调用入口：
 *   - 系统级 Cron：/api/cron/user-cron-tick（每分钟由 Vercel/阿里云 Cron 触发）
 *   - 手动触发：/api/schedules/[id]/trigger（需 RBAC MEMBER + 二次确认）
 *
 * 执行流程（每 tick）：
 *   1. SELECT 全部 enabled && (nextRunAt <= now || nextRunAt is null) 的 UserSchedule
 *   2. 对每条：
 *      a. INSERT ScheduleExecution(status=pending, triggerType=cron)
 *      b. 标记 status=running + 更新 schedule.lastRunAt
 *      c. 调用 workflow runtime（若有 targetWorkflowTemplateId）或仅记录
 *      d. 成功 → status=success + 更新 schedule.nextRunAt（下次 cron 触发时间）
 *      e. 失败 → status=failed + errorMessage
 *      f. 审计：schedule.execution.started / completed / failed
 *
 * 安全约束：
 *   - 单 tick 最大执行数限制（MAX_TASKS_PER_TICK=50），防雪崩
 *   - 单任务执行超时 30s（Serverless 友好）
 *   - cron 表达式解析失败 → 标记 skipped，不阻塞其他任务
 */

import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@hermesclaw/event-contracts";
import { logger } from "@/lib/logger";
import { callDeepSeekText } from "@/lib/server/llm-provider";
import { findTemplate } from "@/lib/server/scheduler/automation-templates";
import { searchWeb, isTavilyAvailable } from "@hermesclaw/openclaw-adapter";
import { multiSearch, formatMultiSearchResult } from "@/lib/server/search/multi-search-engine";
import { searchDuckDuckGo } from "@/lib/server/connectors/github-connector";
import { sendMail } from "@/lib/server/mail-service";
import { env } from "@/lib/env";

/** 单 tick 最多处理的任务数（防雪崩） */
const MAX_TASKS_PER_TICK = 50;

/**
 * Phase R 决议落地（最高指令 — 复用上游能力）：
 * 自动化任务复用会话框【深度研究】同款 Python research-service（planner + execution agents + aggregator 三阶段）。
 * 与会话框 /api/search/deep-research 路由保持同链路,避免双轨维护。
 *
 * 上游服务地址:env.researchServiceUrl (默认 http://localhost:8100)
 * 上游超时:330s（与 deep-research/route.ts 对齐）
 */
const RESEARCH_SERVICE_TIMEOUT_MS = 330_000;

interface ResearchServiceResponse {
  topic: string;
  synthesis: string;
  source_urls: string[];
  costs: Record<string, unknown>;
  total_duration_ms: number;
  mode: string;
  degraded: boolean;
  error: string | null;
}

/**
 * 调用上游 Python research-service 执行深度研究。
 *
 * 与 /api/search/deep-research/route.ts 保持完全一致的契约：
 *   POST {researchServiceUrl}/research
 *   body: { query, report_type?, language? }
 *
 * 失败时返回 null,由调用方降级到 multiSearch + LLM 摘要路径。
 */
async function callResearchService(query: string): Promise<ResearchServiceResponse | null> {
  const serviceUrl = env.researchServiceUrl;
  try {
    const res = await fetch(`${serviceUrl}/research`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        // 自动化场景默认生成研究报告,与会话框默认值对齐
        report_type: "research_report",
        // 跟随查询内容语言,空值让 Python 服务自判
        language: "zh-CN",
      }),
      signal: AbortSignal.timeout(RESEARCH_SERVICE_TIMEOUT_MS),
    });

    if (!res.ok) {
      logger.warn("[user-cron-runner] research-service 返回非 OK", {
        status: res.status,
        statusText: res.statusText,
        serviceUrl,
      });
      return null;
    }

    return (await res.json()) as ResearchServiceResponse;
  } catch (err: any) {
    // Python 服务不可达是常见情况(本地未启动),降级到 multiSearch
    logger.warn("[user-cron-runner] research-service 不可达,降级到 multiSearch 路径", {
      serviceUrl,
      error: err?.message ?? "未知错误",
    });
    return null;
  }
}

/**
 * 获取 workspace 中 OWNER 用户的邮箱（任务结果通知首选渠道）。
 *
 * 数据链:UserSchedule.workspaceId → WorkspaceMember(role=OWNER) → User.email
 * 一个 workspace 可能有多个 OWNER,全部发送。
 * 无 OWNER 时返回空数组,调用方跳过邮件发送(不阻塞主流程)。
 */
export async function getWorkspaceOwnerEmails(workspaceId: string): Promise<string[]> {
  try {
    const owners = await prisma.workspaceMember.findMany({
      where: {
        workspaceId,
        role: "OWNER",
      },
      select: {
        user: {
          select: { email: true },
        },
      },
    });
    return owners
      .map((o) => o.user?.email)
      .filter((email): email is string => typeof email === "string" && email.length > 0);
  } catch (err: any) {
    logger.warn("[user-cron-runner] 获取 workspace owner 邮箱失败", {
      workspaceId,
      error: err?.message ?? "未知错误",
    });
    return [];
  }
}

/**
 * 发送任务执行结果通知(支持多通道分发)。
 *
 * v3.00.18.04-beta:从原 notifyTaskResultViaEmail 升级为多通道分发,
 * 复用 webhook-alarm-dispatcher 的 dispatchToChannels 能力。
 *
 * 通道列表来自 UserSchedule.notifyChannels(JSON 数组):
 *   - null/undefined → 默认 ["email"](向后兼容第一步行为)
 *   - ["email", "webhook", "feishu", "wecom"] → 多通道并行分发
 *   - [] → 不发送任何通知(用户显式禁用)
 *
 * 复用的上游能力:
 *   - mail-service.sendMail (email 通道)
 *   - WorkspaceSettings.webhookUrl (webhook 通道)
 *   - WorkspaceSettings.feishuWebhookUrl (feishu 通道,未来字段)
 *   - WorkspaceSettings.wecomWebhookUrl (wecom 通道,未来字段)
 *
 * 失败不阻塞主流程,只记日志 + 审计。
 */
async function notifyTaskResult(params: {
  workspaceId: string;
  taskName: string;
  taskDescription?: string | null;
  status: "success" | "failed";
  output?: string | null;
  errorMessage?: string;
  scheduleId: string;
  executionId: string;
  notifyChannels?: unknown; // UserSchedule.notifyChannels JSON 字段(未解析)
}): Promise<void> {
  const { workspaceId, taskName, taskDescription, status, output, errorMessage, scheduleId, executionId, notifyChannels } = params;

  // 解析通道配置(null/undefined 默认 email)
  const { parseNotifyChannels, createWebhookAlarmDispatcher } = await import("@/lib/server/webhook-alarm-dispatcher");
  const channels = parseNotifyChannels(notifyChannels);
  if (channels.length === 0) {
    logger.info("[user-cron-runner] 用户显式禁用通知(notifyChannels=[])", { workspaceId, scheduleId });
    return;
  }

  const statusLabel = status === "success" ? "执行成功" : "执行失败";
  const subject = `[HermesClaw 自动化任务 ${statusLabel}] ${taskName}`;

  // 通知正文(纯文本版,用于 webhook/feishu/wecom)
  const reportBody = status === "success"
    ? (output ?? "(无输出内容)")
    : `错误信息:\n${errorMessage ?? "未知错误"}\n\n任务描述:\n${taskDescription ?? "(无描述)"}`;

  // 邮件 HTML 正文(email 通道专用)
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 720px; margin: 0 auto; padding: 24px;">
      <h2 style="color: ${status === "success" ? "#10b981" : "#ef4444"}; border-bottom: 2px solid ${status === "success" ? "#10b981" : "#ef4444"}; padding-bottom: 8px;">
        自动化任务 ${statusLabel}
      </h2>
      <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
        <tr><td style="padding: 8px 12px; background: #f3f4f6; font-weight: bold; width: 120px;">任务名称</td><td style="padding: 8px 12px;">${taskName}</td></tr>
        ${taskDescription ? `<tr><td style="padding: 8px 12px; background: #f3f4f6; font-weight: bold;">任务描述</td><td style="padding: 8px 12px;">${taskDescription}</td></tr>` : ""}
        <tr><td style="padding: 8px 12px; background: #f3f4f6; font-weight: bold;">执行时间</td><td style="padding: 8px 12px;">${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</td></tr>
        <tr><td style="padding: 8px 12px; background: #f3f4f6; font-weight: bold;">执行 ID</td><td style="padding: 8px 12px; font-family: monospace; font-size: 12px;">${executionId}</td></tr>
      </table>
      <h3 style="color: #374151; margin-top: 24px;">执行结果</h3>
      <pre style="background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 6px; padding: 16px; white-space: pre-wrap; word-wrap: break-word; font-size: 13px; line-height: 1.6; max-height: 600px; overflow-y: auto;">${reportBody.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>
      <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
      <p style="color: #6b7280; font-size: 12px;">
        本邮件由 HermesClaw 自动化任务调度器自动发送,请勿直接回复。<br/>
        登录 <a href="${process.env.NEXTAUTH_URL ?? "http://localhost:3000"}/workspace/automations" style="color: #6d5ef9;">HermesClaw 控制台</a> 查看完整执行历史。
      </p>
    </div>
  `;

  // 多通道并行分发
  const dispatcher = createWebhookAlarmDispatcher();
  const results = await dispatcher.dispatchToChannels(
    {
      workspaceId,
      severity: status === "success" ? "low" : "medium",
      title: subject,
      body: reportBody,
      incidentId: `schedule-${scheduleId}-${executionId}`,
      html,
    },
    channels,
  );

  const successCount = results.filter((r) => r.delivered).length;
  const failedChannels = results.filter((r) => !r.delivered).map((r) => `${r.channel}:${r.error}`).join(", ");

  logger.info("[user-cron-runner] 任务结果多通道通知完成", {
    scheduleId,
    status,
    channels,
    successCount,
    failedChannels: failedChannels || null,
  });
}

/**
 * 从模板 description/title 中提炼搜索关键词。
 *
 * 当 inputTemplate 中无 topic/searchQuery/keywords 字段时，
 * 从 description 中提取核心搜索词（去除"自动/定期/生成/输出"等动作动词），
 * 避免用整句描述作为搜索词导致搜索引擎无结果。
 */
function extractSearchQueryFromDescription(description: string, title: string): string {
  // 优先用 title（通常更简短、更聚焦）
  const base = title || description;

  // 去除常见动作动词和模板化后缀
  const cleaned = base
    .replace(/自动|定期|定时|生成|输出|汇总|搜集|追踪|监控|扫描|分析|发现|补充|发送|通知|邮件|简报|周报|日报|报告|摘要/g, "")
    .replace(/并.*$/g, "") // 去除"并发送邮件通知"等后缀
    .replace(/[，。、；：]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // 如果清理后太短，回退到原始 title
  if (cleaned.length < 3) return title || description;
  return cleaned;
}

/** cron 表达式解析（5 段 unix cron，无秒字段） */
function parseCronExpression(expr: string): { next: (from: Date) => Date } | null {
  try {
    const parts = expr.trim().split(/\s+/);
    if (parts.length !== 5) return null;
    // 简化实现：解析为 minute/hour/dayOfMonth/month/dayOfWeek
    // 生产建议替换为 cron-parser npm 包
    const [minute, hour, dom, month, dow] = parts;
    return {
      next: (from: Date): Date => {
        return computeNextCron(from, { minute, hour, dom, month, dow });
      },
    };
  } catch {
    return null;
  }
}

interface CronFields {
  minute: string;
  hour: string;
  dom: string;
  month: string;
  dow: string;
}

/** 计算下次执行时间（简化版，支持常见模式） */
function computeNextCron(from: Date, fields: CronFields): Date {
  const next = new Date(from.getTime() + 60 * 1000); // 至少下一分钟
  next.setSeconds(0, 0);

  // 最多向前探测 366 天（防死循环）
  for (let i = 0; i < 366 * 24 * 60; i++) {
    if (matchesCron(next, fields)) {
      return next;
    }
    next.setMinutes(next.getMinutes() + 1);
  }

  // fallback: 1 小时后
  return new Date(from.getTime() + 3600 * 1000);
}

/** 检查给定时间是否匹配 cron 字段 */
function matchesCron(date: Date, fields: CronFields): boolean {
  const m = date.getMinutes();
  const h = date.getHours();
  const dom = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay(); // 0=Sunday

  return (
    matchField(fields.minute, m, 0, 59) &&
    matchField(fields.hour, h, 0, 23) &&
    matchField(fields.dom, dom, 1, 31) &&
    matchField(fields.month, month, 1, 12) &&
    matchField(fields.dow, dow === 0 ? 7 : dow, 0, 7)
  );
}

/** 匹配单个字段（支持 * / 数字 / 逗号 / 范围 / 步进） */
function matchField(field: string, value: number, min: number, max: number): boolean {
  if (field === "*") return true;

  // 步进：*/N 或 A-B/N
  if (field.includes("/")) {
    const [range, stepStr] = field.split("/");
    const step = parseInt(stepStr, 10);
    if (isNaN(step) || step <= 0) return false;
    const [start, end] = range === "*"
      ? [min, max]
      : range.includes("-")
        ? range.split("-").map((n) => parseInt(n, 10))
        : [parseInt(range, 10), max];
    if (isNaN(start) || isNaN(end)) return false;
    for (let v = start; v <= end; v += step) {
      if (v === value) return true;
    }
    return false;
  }

  // 范围：A-B
  if (field.includes("-")) {
    const [start, end] = field.split("-").map((n) => parseInt(n, 10));
    if (isNaN(start) || isNaN(end)) return false;
    return value >= start && value <= end;
  }

  // 逗号列表
  if (field.includes(",")) {
    return field.split(",").some((f) => {
      const n = parseInt(f.trim(), 10);
      return !isNaN(n) && n === value;
    });
  }

  // 单值
  const n = parseInt(field, 10);
  return !isNaN(n) && n === value;
}

export interface TickResult {
  scanned: number;
  triggered: number;
  succeeded: number;
  failed: number;
  skipped: number;
}

/**
 * 执行一次 cron tick —— 由 /api/cron/user-cron-tick 调用
 *
 * 注意：本函数不抛出异常，所有错误被捕获并记入审计。
 * 返回 TickResult 供调用方写 maintenance.* 审计。
 */
export async function tickUserCronSchedules(now: Date = new Date()): Promise<TickResult> {
  const result: TickResult = {
    scanned: 0,
    triggered: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
  };

  try {
    // 查找所有需要触发的任务
    const dueTasks = await prisma.userSchedule.findMany({
      where: {
        enabled: true,
        OR: [
          { nextRunAt: { lte: now } },
          { nextRunAt: null },
        ],
      },
      take: MAX_TASKS_PER_TICK,
      orderBy: { nextRunAt: "asc" },
      select: {
        id: true,
        workspaceId: true,
        name: true,
        description: true,
        cronExpression: true,
        targetWorkflowTemplateId: true,
        templateId: true,
        // v3.00.18.04-beta: 新增字段,用于多通道通知与品牌关键词
        notifyChannels: true,
        brandKeywords: true,
      },
    });

    result.scanned = dueTasks.length;

    // v3.00.18.04-beta: 僵尸执行检测
    // 查找所有 status=running 且 lastHeartbeatAt 过期的 ScheduleExecution,标记为 failed
    // 场景:Vercel Cron 强杀超 300s 的 tick,execution 永远停留 running
    try {
      const zombieTimeoutMs = 600_000; // 10 分钟无心跳视为僵尸
      const zombieThreshold = new Date(now.getTime() - zombieTimeoutMs);
      const zombies = await prisma.scheduleExecution.findMany({
        where: {
          status: "running",
          lastHeartbeatAt: { lt: zombieThreshold },
        },
        take: 20, // 单 tick 最多回收 20 个僵尸,防雪崩
        select: { id: true, scheduleId: true, workspaceId: true, triggeredAt: true },
      });

      for (const zombie of zombies) {
        try {
          await prisma.scheduleExecution.update({
            where: { id: zombie.id },
            data: {
              status: "failed",
              finishedAt: now,
              lastHeartbeatAt: now,
              errorMessage: `心跳超时:超过 ${zombieTimeoutMs / 1000}s 未更新心跳,被 tick 回收`,
            },
          });

          void writeAuditLog({
            actor: "system",
            action: AuditAction.SCHEDULE_EXECUTION_FAILED,
            targetType: "userSchedule",
            targetId: zombie.scheduleId,
            detail: `定时任务执行被标记为僵尸(心跳超 ${zombieTimeoutMs / 1000}s),已自动回收`,
            riskLevel: "medium",
            workspaceId: zombie.workspaceId,
            contextSnapshot: {
              executionId: zombie.id,
              triggeredAt: zombie.triggeredAt.toISOString(),
              recoveredAt: now.toISOString(),
            },
          });

          logger.warn("[user-cron-runner] 回收僵尸执行", {
            executionId: zombie.id,
            scheduleId: zombie.scheduleId,
            triggeredAt: zombie.triggeredAt,
          });
        } catch (recoverErr: any) {
          logger.warn("[user-cron-runner] 僵尸回收失败", {
            executionId: zombie.id,
            error: recoverErr?.message ?? "未知错误",
          });
        }
      }

      if (zombies.length > 0) {
        logger.info("[user-cron-runner] 僵尸执行检测完成", { recovered: zombies.length });
      }
    } catch (zombieScanErr: any) {
      // 僵尸检测失败不影响主 tick 流程
      logger.warn("[user-cron-runner] 僵尸检测扫描失败", {
        error: zombieScanErr?.message ?? "未知错误",
      });
    }

    for (const task of dueTasks) {
      // execution 声明在 try 外,使 catch 块也能访问(用于失败邮件通知的 executionId)
      let execution: { id: string } | null = null;
      try {
        // 创建执行记录
        // v3.00.18.04-beta: 初始化 lastHeartbeatAt,用于 tick 超时检测僵尸执行
        execution = await prisma.scheduleExecution.create({
          data: {
            scheduleId: task.id,
            workspaceId: task.workspaceId,
            status: "running",
            triggerType: "cron",
            lastHeartbeatAt: new Date(),
          },
        });

        result.triggered++;

        // 审计：开始执行
        void writeAuditLog({
          actor: "system",
          action: AuditAction.SCHEDULE_EXECUTION_STARTED,
          targetType: "userSchedule",
          targetId: task.id,
          detail: `定时任务 "${task.name}" 被 cron 触发`,
          riskLevel: "low",
          workspaceId: task.workspaceId,
          contextSnapshot: {
            executionId: execution.id,
            cronExpression: task.cronExpression,
          },
        });

        // 更新 schedule.lastRunAt
        await prisma.userSchedule.update({
          where: { id: task.id },
          data: { lastRunAt: now },
        });

        // 计算下次执行时间
        const cronParser = parseCronExpression(task.cronExpression);
        if (!cronParser) {
          // cron 表达式解析失败 → 标记 skipped
          await prisma.scheduleExecution.update({
            where: { id: execution.id },
            data: {
              status: "skipped",
              finishedAt: new Date(),
              errorMessage: `Invalid cron expression: ${task.cronExpression}`,
            },
          });
          result.skipped++;

          void writeAuditLog({
            actor: "system",
            action: AuditAction.SCHEDULE_EXECUTION_SKIPPED,
            targetType: "userSchedule",
            targetId: task.id,
            detail: `定时任务 "${task.name}" 被跳过：cron 表达式无效`,
            riskLevel: "low",
            workspaceId: task.workspaceId,
            contextSnapshot: {
              executionId: execution.id,
              cronExpression: task.cronExpression,
            },
          });
          continue;
        }

        const nextRunAt = cronParser.next(now);
        await prisma.userSchedule.update({
          where: { id: task.id },
          data: { nextRunAt },
        });

        // Phase 3：始终创建 WorkflowRun + 执行业务逻辑
        let workflowRunId: string | null = null;
        let executionOutput: string | null = null;

        const resolvedWfId = task.targetWorkflowTemplateId || "auto-schedule-default";
        try {
          const { startWorkflowRun } = await import("@/lib/server/workflow/runtime-engine");
          const run = await startWorkflowRun({
            workflowId: resolvedWfId,
            workspaceId: task.workspaceId,
            triggeredBy: "system",
            triggerType: "scheduled",
            inputContext: {
              scheduleId: task.id,
              scheduleName: task.name,
              templateId: task.templateId,
              description: task.description,
            },
          });
          workflowRunId = run?.runId ?? null;
          await prisma.scheduleExecution.update({
            where: { id: execution.id },
            data: { workflowRunId },
          }).catch(() => {});
        } catch (wfErr: any) {
          logger.warn("[user-cron-runner] WorkflowRun 启动失败，降级为记录模式", {
            scheduleId: task.id,
            error: wfErr?.message,
          });
        }

        if (task.templateId) {
          // Phase R 决议落地（最高指令 — 复用上游能力）：
          // 自动化任务与会话框【深度研究】同链路 → 优先调用 Python research-service
          // (planner + execution agents + aggregator 三阶段,生成 2000-4000 字研究报告)
          //
          // 失败降级链路（保持原有兜底）:
          //   research-service 不可达 → multiSearch 10 引擎聚合 + LLM 摘要
          //   multiSearch 全失败 → Tavily → DuckDuckGo
          const tpl = findTemplate(task.templateId);
          if (tpl) {
            try {
              // 从 inputTemplate 提取搜索关键词
              // v3.00.18.04-beta 优先级升级:task.brandKeywords > topic > searchQuery > keywords > description 提炼
              //   解决失败案例根因 #1:tpl-brand-sentiment 模板未配置具体品牌名称
              //   用户现在可以在 UserSchedule.brandKeywords 配置具体品牌(如 "Nike"/"华为")
              const input = tpl.inputTemplate as Record<string, unknown>;
              const searchQuery = (task.brandKeywords && task.brandKeywords.trim().length > 0
                    ? task.brandKeywords.trim()
                    : null)
                ?? (input?.topic as string)
                ?? (input?.searchQuery as string)
                ?? (input?.keywords as string)
                ?? extractSearchQueryFromDescription(tpl.description ?? "", tpl.title ?? "");

              // Step 1 (优先): 调用上游 Python research-service,与会话框深度研究同链路
              const researchResult = await callResearchService(searchQuery);
              if (researchResult && researchResult.synthesis) {
                // 上游已生成完整 Markdown 报告,直接作为执行输出
                const sourceList = (researchResult.source_urls ?? [])
                  .slice(0, 30)
                  .map((url, i) => `${i + 1}. ${url}`)
                  .join("\n");
                executionOutput = [
                  `# ${tpl.title ?? task.name}\n`,
                  `> **执行模式**:深度研究(research-service)`,
                  `> **耗时**:${Math.round(researchResult.total_duration_ms / 1000)}s`,
                  `> **参考来源**:${researchResult.source_urls?.length ?? 0} 个\n`,
                  researchResult.synthesis,
                  sourceList ? `\n\n## 参考来源\n${sourceList}` : "",
                ].join("\n");
                logger.info("[user-cron-runner] research-service 执行成功", {
                  scheduleId: task.id,
                  durationMs: researchResult.total_duration_ms,
                  sourceCount: researchResult.source_urls?.length ?? 0,
                  degraded: researchResult.degraded,
                });
              } else {
                // Step 2 (降级): research-service 不可达,走 multiSearch + LLM 摘要
                // 注意:这里把 maxEngines 从 3 提升到 10,与会话框普通搜索保持一致
                // (修复审查报告根因 #3:自动化与会话框流程不同步)
                logger.info("[user-cron-runner] 降级到 multiSearch 路径", { scheduleId: task.id });

                let searchContext = "";
                let searchMode = "";

                try {
                  const multiResult = await multiSearch(searchQuery, 10, false);
                  searchMode = `multiSearch(${multiResult.enginesUsed.join("+")})`;
                  searchContext = formatMultiSearchResult(multiResult, searchQuery);
                } catch (multiErr: any) {
                  // multiSearch 全部引擎失败 → 降级到 Tavily → DuckDuckGo
                  logger.warn("[user-cron-runner] multiSearch 全部引擎失败，降级到 Tavily/DDG", {
                    scheduleId: task.id,
                    error: multiErr?.message,
                  });

                  if (isTavilyAvailable()) {
                    try {
                      const tavilyResult = await searchWeb({
                        query: searchQuery,
                        topic: "news",
                        days: 1,
                        maxResults: 8,
                        searchDepth: "basic",
                        includeAnswer: true,
                        timeoutMs: 15000,
                      });
                      searchMode = "Tavily";
                      const items = tavilyResult.results.map((r, i) =>
                        `${i + 1}. [${r.title}](${r.url})\n   ${r.content?.slice(0, 200) ?? ""}`
                      ).join("\n\n");
                      searchContext = `## 搜索结果（${tavilyResult.results.length} 条，来源：${searchMode}）\n\n${items}`;
                      if (tavilyResult.answer) {
                        searchContext = `## AI 摘要\n${tavilyResult.answer}\n\n${searchContext}`;
                      }
                    } catch (tavilyErr: any) {
                      logger.warn("[user-cron-runner] Tavily 也失败，最终降级到 DuckDuckGo", {
                        scheduleId: task.id,
                        error: tavilyErr?.message,
                      });
                      const ddgRaw = await searchDuckDuckGo(searchQuery);
                      searchMode = "DuckDuckGo";
                      searchContext = `## 搜索结果（来源：${searchMode}）\n\n${ddgRaw}`;
                    }
                  } else {
                    // Tavily 未配置 → 直接用 DuckDuckGo
                    const ddgRaw = await searchDuckDuckGo(searchQuery);
                    searchMode = "DuckDuckGo";
                    searchContext = `## 搜索结果（来源：${searchMode}）\n\n${ddgRaw}`;
                  }
                }

                // LLM 基于真实搜索结果生成摘要
                const systemPrompt = `你是一个自动化任务执行引擎。基于提供的真实搜索结果，生成简洁的中文摘要（不超过 300 字）。
要求：
- 只基于提供的搜索结果撰写，不编造不存在的信息
- 每条新闻注明来源和链接
- 如果搜索结果为空或不可用，明确标注"搜索不可用"并说明原因`;
                const userPrompt = `执行定时任务「${task.name}」\n\n任务描述：${task.description ?? tpl.description}\n\n${searchContext}`;
                executionOutput = await callDeepSeekText({
                  systemPrompt,
                  userPrompt,
                  maxTokens: 800,
                });
              }
              // 不截断输出，保留完整内容供弹窗查看
            } catch (llmErr: any) {
              logger.warn("[user-cron-runner] LLM 调用失败，降级为模板描述", {
                scheduleId: task.id,
                error: llmErr?.message,
              });
              executionOutput = `任务已触发：${tpl.description}`;
            }
          }
        } else {
          // 无 Workflow 也无模板：使用任务描述直接调用 LLM 生成执行结果（手动新建兜底路径）
          try {
            const systemPrompt = `你是一个自动化任务执行引擎。用户创建了一个定时任务，请基于任务名称和描述，生成一段简洁的执行结果摘要（不超过 200 字）。
如果任务描述不够具体，请给出合理的执行建议。不要编造虚假数据。`;
            const userPrompt = `执行定时任务「${task.name}」\n\n任务描述：${task.description ?? "（无描述）"}\n\n请生成本次执行的结果摘要。`;
            executionOutput = await callDeepSeekText({
              systemPrompt,
              userPrompt,
              maxTokens: 400,
            });
          } catch (llmErr: any) {
            logger.warn("[user-cron-runner] 手动任务 LLM 调用失败", {
              scheduleId: task.id,
              error: llmErr?.message,
            });
            executionOutput = `定时任务「${task.name}」已触发。${task.description ? `任务描述：${task.description}` : "建议关联任务模板以获得更丰富的执行结果。"}`;
          }
        }

        // 标记成功
        // v3.00.18.04-beta: 同时更新 lastHeartbeatAt,标记执行结束时间
        await prisma.scheduleExecution.update({
          where: { id: execution.id },
          data: {
            status: "success",
            finishedAt: new Date(),
            lastHeartbeatAt: new Date(),
            ...(workflowRunId ? { workflowRunId } : {}),
            ...(executionOutput ? { output: executionOutput } : {}),
          },
        });
        result.succeeded++;

        void writeAuditLog({
          actor: "system",
          action: AuditAction.SCHEDULE_EXECUTION_COMPLETED,
          targetType: "userSchedule",
          targetId: task.id,
          detail: `定时任务 "${task.name}" 执行完成${workflowRunId ? `（WorkflowRun: ${workflowRunId}）` : ""}`,
          riskLevel: "low",
          workspaceId: task.workspaceId,
          contextSnapshot: {
            executionId: execution.id,
            nextRunAt: nextRunAt.toISOString(),
          },
          ...(workflowRunId ? { workflowRunId } : {}),
        });

        // 任务结果多通道通知(v3.00.18.04-beta:复用 webhook-alarm-dispatcher.dispatchToChannels)
        // 通道来自 UserSchedule.notifyChannels,默认 ["email"]
        // fire-and-forget,失败不阻塞主流程(内部已有 try/catch + 日志)
        void notifyTaskResult({
          workspaceId: task.workspaceId,
          taskName: task.name,
          taskDescription: task.description,
          status: "success",
          output: executionOutput,
          scheduleId: task.id,
          executionId: execution.id,
          notifyChannels: task.notifyChannels,
        }).catch((err: any) => {
          logger.warn("[user-cron-runner] 多通道通知失败(成功路径)", {
            scheduleId: task.id,
            error: err?.message ?? "未知错误",
          });
        });
      } catch (err: any) {
        result.failed++;
        logger.error("[user-cron-runner] 任务执行失败", {
          scheduleId: task.id,
          error: err?.message ?? "未知错误",
        });

        // v3.00.18.04-beta: 失败时更新 ScheduleExecution 状态为 failed
        // 原代码只写 AuditLog,execution 表会永远停留 running 状态(僵尸执行)
        if (execution) {
          try {
            await prisma.scheduleExecution.update({
              where: { id: execution.id },
              data: {
                status: "failed",
                finishedAt: new Date(),
                lastHeartbeatAt: new Date(),
                errorMessage: err?.message ?? "未知错误",
              },
            });
          } catch (updateErr: any) {
            logger.warn("[user-cron-runner] 失败状态更新失败,可能已被超时检测标记", {
              scheduleId: task.id,
              executionId: execution.id,
              error: updateErr?.message ?? "未知错误",
            });
          }
        }

        void writeAuditLog({
          actor: "system",
          action: AuditAction.SCHEDULE_EXECUTION_FAILED,
          targetType: "userSchedule",
          targetId: task.id,
          detail: `定时任务 "${task.name}" 执行失败：${err?.message ?? "未知错误"}`,
          riskLevel: "medium",
          workspaceId: task.workspaceId,
        });

        // 失败也发多通道通知(让用户知道任务失败了,便于及时干预)
        void notifyTaskResult({
          workspaceId: task.workspaceId,
          taskName: task.name,
          taskDescription: task.description,
          status: "failed",
          errorMessage: err?.message ?? "未知错误",
          scheduleId: task.id,
          executionId: execution?.id ?? "unknown",
          notifyChannels: task.notifyChannels,
        }).catch((mailErr: any) => {
          logger.warn("[user-cron-runner] 多通道通知失败(失败路径)", {
            scheduleId: task.id,
            error: mailErr?.message ?? "未知错误",
          });
        });
      }
    }
  } catch (err: any) {
    logger.error("[user-cron-runner] tick 整体失败", {
      error: err?.message ?? "未知错误",
    });
  }

  return result;
}
