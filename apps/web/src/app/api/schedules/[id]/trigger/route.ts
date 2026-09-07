/**
 * POST /api/schedules/[id]/trigger — 手动触发定时任务
 *
 * 三域归属：Hermes Control Kernel（触发入口）+ OpenClaw Execution Runtime（执行）
 *
 * 安全约束：
 *   - 最低角色 MEMBER
 *   - RBAC + workspaceId 归属校验
 *   - 需 checkConfirmValue 二次确认（body.confirm=true）
 *   - 高危（L3+）模板需额外审批门禁（Phase 3 接入）
 *   - 审计：schedule.execution.triggered（triggerType=manual）
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { checkConfirmValue, checkAutomationGate } from "@/lib/server/guardrail";
import { logger } from "@/lib/logger";
import { selectModel } from "@/lib/server/model-router";
import { callLlmText } from "@/lib/server/llm-provider";
import { findTemplate } from "@/lib/server/scheduler/automation-templates";
import { searchWeb, isTavilyAvailable } from "@orrix/agent-os/adapter";
import { multiSearch, formatMultiSearchResult } from "@/lib/server/search/multi-search-engine";
import { searchDuckDuckGo } from "@/lib/server/connectors/github-connector";
import crypto from "crypto";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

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

export const POST = withRBAC(
  async (req, ctx, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params;
    if (!id) return ApiResponse.apiError("缺少定时任务 ID", 400);

    try {
      const body = await req.json().catch(() => ({}));
      const { confirm } = body;

      // 二次确认
      const guard = await checkConfirmValue(
        confirm,
        "手动触发定时任务需二次确认（body.confirm=true）",
      );
      if (!guard.ok) {
        return ApiResponse.apiError("手动触发需二次确认", 400);
      }

      // 校验归属
      const schedule = await prisma.userSchedule.findUnique({
        where: { id },
        select: { id: true, workspaceId: true, name: true, enabled: true, targetWorkflowTemplateId: true, templateId: true, description: true, notifyChannels: true },
      });
      if (!schedule) {
        return ApiResponse.apiError("定时任务不存在", 404);
      }
      if (schedule.workspaceId !== ctx.workspaceId) {
        return ApiResponse.apiError("无权触发该定时任务", 403);
      }

      // P1-2 修复：审批门禁 — 手动触发定时任务必须过自动化门禁
      const autoGate = await checkAutomationGate({
        automationLevel: 'L2',
        riskLevel: 'medium',
        confirmed: confirm === true,
        actionName: `手动触发定时任务: ${schedule?.name ?? id}`,
      });
      if (!autoGate.ok) return autoGate.response;

      const actor = await actorFromSession();
      const now = new Date();

      // 创建执行记录（手动触发）
      const execution = await prisma.scheduleExecution.create({
        data: {
          scheduleId: schedule.id,
          workspaceId: ctx.workspaceId,
          status: "running",
          triggerType: "manual",
        },
      });

      // 审计：开始手动触发
      await writeAuditLog({
        actor,
        action: AuditAction.SCHEDULE_EXECUTION_TRIGGERED,
        targetType: "userSchedule",
        targetId: schedule.id,
        detail: `手动触发定时任务 "${schedule.name}"`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          executionId: execution.id,
          triggerType: "manual",
        },
      });

      // 更新 schedule.lastRunAt
      await prisma.userSchedule.update({
        where: { id: schedule.id },
        data: { lastRunAt: now },
      });

      // Phase 3：启动 WorkflowRun + 执行业务逻辑
      let workflowRunId: string | null = null;
      let executionOutput: string | null = null;

      // 始终创建 WorkflowRun（无显式关联时用 auto-schedule-default）
      const resolvedWfId = schedule.targetWorkflowTemplateId || "auto-schedule-default";
      try {
        const { startWorkflowRun } = await import("@/lib/server/workflow/runtime-engine");
        const run = await startWorkflowRun({
          workflowId: resolvedWfId,
          workspaceId: ctx.workspaceId,
          triggeredBy: actor,
          triggerType: "manual",
          inputContext: {
            scheduleId: schedule.id,
            scheduleName: schedule.name,
            templateId: schedule.templateId,
            description: schedule.description,
          },
        });
        workflowRunId = run?.runId ?? null;
      } catch (wfErr) {
        logger.warn("[trigger] WorkflowRun 启动失败，降级为记录模式", {
          scheduleId: id,
          error: wfErr instanceof Error ? wfErr.message : String(wfErr),
        });
      }

      // 执行业务逻辑（所有路径）
      if (schedule.templateId) {
        // 无 Workflow 时，通过模板执行：真实全网搜索 + LLM 摘要
        // 复用对话框 multiSearch 搜索链路（16 引擎聚合，与 chat-search-bridge 同链路）
        const tpl = findTemplate(schedule.templateId);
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
            } catch (multiErr) {
              // multiSearch 全部引擎失败 → 降级到 Tavily → DuckDuckGo
              logger.warn("[trigger] multiSearch 全部引擎失败，降级到 Tavily/DDG", {
                scheduleId: id,
                error: multiErr instanceof Error ? multiErr.message : String(multiErr),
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
                } catch (tavilyErr) {
                  logger.warn("[trigger] Tavily 也失败，最终降级到 DuckDuckGo", {
                    scheduleId: id,
                    error: tavilyErr instanceof Error ? tavilyErr.message : String(tavilyErr),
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

            // Step 2: LLM 基于真实搜索结果生成摘要（P1-2 修复：经 selectModel 策略路由）
            const systemPrompt = `你是一个自动化任务执行引擎。基于提供的真实搜索结果，生成简洁的中文摘要（不超过 300 字）。
要求：
- 只基于提供的搜索结果撰写，不编造不存在的信息
- 每条新闻注明来源和链接
- 如果搜索结果为空或不可用，明确标注"搜索不可用"并说明原因`;
            const userPrompt = `执行定时任务「${schedule.name}」\n\n任务描述：${schedule.description ?? tpl.description}\n\n${searchContext}`;
            const routing = await selectModel({
              taskType: 'analysis',
              riskLevel: 'low',
              estimatedTokens: 1000,
              workspaceId: ctx.workspaceId,
            });
            executionOutput = await callLlmText({
              provider: routing.provider,
              model: routing.model,
              systemPrompt,
              userPrompt,
              maxTokens: 800,
            });
            // 不截断输出，保留完整内容供弹窗查看
          } catch (llmErr) {
            logger.warn("[trigger] LLM 调用失败，降级为模板描述", {
              scheduleId: id,
              error: llmErr instanceof Error ? llmErr.message : String(llmErr),
            });
            executionOutput = `任务已触发：${tpl.description}`;
          }
        }
      } else {
        // 无 Workflow 也无模板：使用任务描述直接调用 LLM 生成执行结果（手动新建兜底路径）
        try {
          const systemPrompt = `你是一个自动化任务执行引擎。用户创建了一个定时任务，请基于任务名称和描述，生成一段简洁的执行结果摘要（不超过 200 字）。
如果任务描述不够具体，请给出合理的执行建议。不要编造虚假数据。`;
          const userPrompt = `执行定时任务「${schedule.name}」\n\n任务描述：${schedule.description ?? "（无描述）"}\n\n请生成本次执行的结果摘要。`;
          const routing = await selectModel({
            taskType: 'analysis',
            riskLevel: 'low',
            estimatedTokens: 500,
            workspaceId: ctx.workspaceId,
          });
          executionOutput = await callLlmText({
            provider: routing.provider,
            model: routing.model,
            systemPrompt,
            userPrompt,
            maxTokens: 400,
          });
        } catch (llmErr) {
          logger.warn("[trigger] 手动任务 LLM 调用失败", {
            scheduleId: id,
            error: llmErr instanceof Error ? llmErr.message : String(llmErr),
          });
          executionOutput = `定时任务「${schedule.name}」已触发。${schedule.description ? `任务描述：${schedule.description}` : "建议关联任务模板以获得更丰富的执行结果。"}`;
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

      // P2-3 修复：写入 ExecutionEvent（AGENTS.md §3.2）
      try {
        await prisma.executionEvent.create({
          data: {
            eventId: `evt-${crypto.randomUUID()}`,
            taskId: `schedule-${schedule.id}`,
            workflowRunId: workflowRunId || `schedule-wf-${schedule.id}`,
            runtimeId: "hermes-scheduler",
            eventType: "schedule.execution.completed",
            status: "completed",
            timestamp: new Date(),
            payload: {
              scheduleId: schedule.id,
              scheduleName: schedule.name,
              triggerType: "manual",
              executionId: execution.id,
              hasOutput: !!executionOutput,
              hasWorkflowRun: !!workflowRunId,
            },
            version: "1.0",
            workspaceId: ctx.workspaceId,
          },
        });
      } catch (evtErr) {
        logger.warn("[trigger] ExecutionEvent 写入失败", { scheduleId: id, error: evtErr instanceof Error ? evtErr.message : String(evtErr) });
      }

      await writeAuditLog({
        actor,
        action: AuditAction.SCHEDULE_EXECUTION_COMPLETED,
        targetType: "userSchedule",
        targetId: schedule.id,
        detail: `手动触发定时任务 "${schedule.name}" 执行完成${workflowRunId ? `（WorkflowRun: ${workflowRunId}）` : ""}`,
        riskLevel: "low",
        workspaceId: ctx.workspaceId,
        contextSnapshot: {
          executionId: execution.id,
          triggerType: "manual",
        },
        ...(workflowRunId ? { workflowRunId } : {}),
      });

      // 与 cron 定时路径（user-cron-runner L765）对齐：手动触发同样发送任务结果通知。
      // 此前手动触发只写 AuditLog 不发通知——用户"立即跑一次"测试时永远收不到邮件的根因之一。
      // fire-and-forget，失败不阻塞主流程（内部已有 try/catch + 日志）。
      {
        const { notifyTaskResult } = await import("@/lib/server/scheduler/user-cron-runner");
        void notifyTaskResult({
          workspaceId: ctx.workspaceId,
          taskName: schedule.name,
          taskDescription: schedule.description,
          status: "success",
          output: executionOutput,
          scheduleId: schedule.id,
          executionId: execution.id,
          notifyChannels: schedule.notifyChannels,
        }).catch((err: unknown) => {
          logger.warn("[trigger] 多通道通知失败", {
            scheduleId: schedule.id,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }

      return ApiResponse.ok({
        executionId: execution.id,
        scheduleId: schedule.id,
        status: "success",
        triggeredAt: now.toISOString(),
        ...(workflowRunId ? { workflowRunId } : {}),
        ...(executionOutput ? { output: executionOutput } : {}),
      });
    } catch (error) {
      logger.error("[POST /api/schedules/[id]/trigger] 触发失败", {
        scheduleId: id,
        workspaceId: ctx.workspaceId,
        error: error instanceof Error ? error.message : "未知错误",
      });
      return ApiResponse.apiError(
        error instanceof Error ? error.message : "触发定时任务失败",
        500,
      );
    }
  },
  "MEMBER",
);
