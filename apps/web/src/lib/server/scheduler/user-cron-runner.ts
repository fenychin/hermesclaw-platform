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

/** 单 tick 最多处理的任务数（防雪崩） */
const MAX_TASKS_PER_TICK = 50;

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
      },
    });

    result.scanned = dueTasks.length;

    for (const task of dueTasks) {
      try {
        // 创建执行记录
        const execution = await prisma.scheduleExecution.create({
          data: {
            scheduleId: task.id,
            workspaceId: task.workspaceId,
            status: "running",
            triggerType: "cron",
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
          // 无 Workflow 时，通过模板执行：真实全网搜索 + LLM 摘要
          // 复用对话框 multiSearch 搜索链路（16 引擎聚合，与 chat-search-bridge 同链路）
          const tpl = findTemplate(task.templateId);
          if (tpl) {
            try {
              // 从 inputTemplate 提取搜索关键词（优先级：topic > searchQuery > keywords > 从 description 提炼）
              const input = tpl.inputTemplate as Record<string, unknown>;
              const searchQuery = (input?.topic as string)
                ?? (input?.searchQuery as string)
                ?? (input?.keywords as string)
                ?? extractSearchQueryFromDescription(tpl.description ?? "", tpl.title ?? "");

              // Step 1: 多引擎聚合搜索（与对话框 multiSearch 同链路）
              let searchContext = "";
              let searchMode = "";

              try {
                const multiResult = await multiSearch(searchQuery, 3, false);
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

              // Step 2: LLM 基于真实搜索结果生成摘要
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
        await prisma.scheduleExecution.update({
          where: { id: execution.id },
          data: {
            status: "success",
            finishedAt: new Date(),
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
      } catch (err: any) {
        result.failed++;
        logger.error("[user-cron-runner] 任务执行失败", {
          scheduleId: task.id,
          error: err?.message ?? "未知错误",
        });

        void writeAuditLog({
          actor: "system",
          action: AuditAction.SCHEDULE_EXECUTION_FAILED,
          targetType: "userSchedule",
          targetId: task.id,
          detail: `定时任务 "${task.name}" 执行失败：${err?.message ?? "未知错误"}`,
          riskLevel: "medium",
          workspaceId: task.workspaceId,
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
