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
import { checkConfirmValue } from "@/lib/server/guardrail";
import { logger } from "@/lib/logger";
import { callDeepSeekText } from "@/lib/server/llm-provider";
import { findTemplate } from "@/lib/server/scheduler/automation-templates";
import { searchWeb, isTavilyAvailable, type TavilySearchResultItem } from "@hermesclaw/openclaw-adapter";
import { searchDuckDuckGo } from "@/lib/server/connectors/github-connector";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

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
        select: { id: true, workspaceId: true, name: true, enabled: true, targetWorkflowTemplateId: true, templateId: true, description: true },
      });
      if (!schedule) {
        return ApiResponse.apiError("定时任务不存在", 404);
      }
      if (schedule.workspaceId !== ctx.workspaceId) {
        return ApiResponse.apiError("无权触发该定时任务", 403);
      }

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
        action: "schedule.execution.triggered",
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

      // Phase 3：若有 targetWorkflowTemplateId，启动 WorkflowRun
      let workflowRunId: string | null = null;
      let executionOutput: string | null = null;

      if (schedule.targetWorkflowTemplateId) {
        try {
          const { startWorkflowRun } = await import("@/lib/server/workflow/runtime-engine");
          const run = await startWorkflowRun({
            workflowId: schedule.targetWorkflowTemplateId,
            workspaceId: ctx.workspaceId,
            triggeredBy: actor,
            triggerType: "manual",
          });
          workflowRunId = run?.runId ?? null;
        } catch (wfErr: any) {
          await prisma.scheduleExecution.update({
            where: { id: execution.id },
            data: {
              status: "failed",
              finishedAt: new Date(),
              errorMessage: `WorkflowRun 启动失败：${wfErr?.message ?? "未知错误"}`,
            },
          });
          return ApiResponse.apiError(
            `WorkflowRun 启动失败：${wfErr?.message ?? "未知错误"}`,
            500,
          );
        }
      } else if (schedule.templateId) {
        // 无 Workflow 时，通过模板执行：真实全网搜索 + LLM 摘要
        // 复用对话框三层搜索链路：Tavily → DuckDuckGo → 降级提示
        const tpl = findTemplate(schedule.templateId);
        if (tpl) {
          try {
            // 从 inputTemplate 提取搜索关键词
            const searchQuery = (tpl.inputTemplate as Record<string, unknown>)?.searchQuery as string
              ?? (tpl.inputTemplate as Record<string, unknown>)?.keywords as string
              ?? tpl.description;

            // Step 1: 三层搜索（与对话框 injectExternalContext 同链路）
            let searchContext = "";
            let searchMode = "";

            if (isTavilyAvailable()) {
              try {
                const searchResult = await searchWeb({
                  query: searchQuery,
                  topic: "news",
                  days: 1,
                  maxResults: 8,
                  searchDepth: "basic",
                  includeAnswer: true,
                  timeoutMs: 15000,
                });
                searchMode = "Tavily";
                const items = searchResult.results.map((r, i) =>
                  `${i + 1}. [${r.title}](${r.url})\n   ${r.content?.slice(0, 200) ?? ""}`
                ).join("\n\n");
                searchContext = `## 搜索结果（${searchResult.results.length} 条，来源：${searchMode}）\n\n${items}`;
                if (searchResult.answer) {
                  searchContext = `## AI 摘要\n${searchResult.answer}\n\n${searchContext}`;
                }
              } catch (tavilyErr: any) {
                // Tavily 失败 → 降级到 DuckDuckGo
                logger.warn("[trigger] Tavily 搜索失败，降级到 DuckDuckGo", {
                  scheduleId: id,
                  error: tavilyErr?.message,
                });
                try {
                  const ddgRaw = await searchDuckDuckGo(searchQuery);
                  searchMode = "DuckDuckGo";
                  searchContext = `## 搜索结果（来源：${searchMode}）\n\n${ddgRaw}`;
                } catch (ddgErr: any) {
                  logger.warn("[trigger] DuckDuckGo 也失败", {
                    scheduleId: id,
                    error: ddgErr?.message,
                  });
                  searchContext = `（全网搜索不可用，以下内容为 AI 推断，非实时数据）`;
                }
              }
            } else {
              // Tavily 未配置 → 直接用 DuckDuckGo
              try {
                const ddgRaw = await searchDuckDuckGo(searchQuery);
                searchMode = "DuckDuckGo";
                searchContext = `## 搜索结果（来源：${searchMode}）\n\n${ddgRaw}`;
              } catch (ddgErr: any) {
                logger.warn("[trigger] DuckDuckGo 搜索失败", {
                  scheduleId: id,
                  error: ddgErr?.message,
                });
                searchContext = `（全网搜索不可用，以下内容为 AI 推断，非实时数据）`;
              }
            }

            // Step 2: LLM 基于真实搜索结果生成摘要
            const systemPrompt = `你是一个自动化任务执行引擎。基于提供的真实搜索结果，生成简洁的中文摘要（不超过 300 字）。
要求：
- 只基于提供的搜索结果撰写，不编造不存在的信息
- 每条新闻注明来源和链接
- 如果搜索结果为空或不可用，明确标注"搜索不可用"`;
            const userPrompt = `执行定时任务「${schedule.name}」\n\n任务描述：${schedule.description ?? tpl.description}\n\n${searchContext}`;
            executionOutput = await callDeepSeekText({
              systemPrompt,
              userPrompt,
              maxTokens: 800,
            });
            if (executionOutput.length > 500) {
              executionOutput = executionOutput.slice(0, 500) + "…";
            }
          } catch (llmErr: any) {
            logger.warn("[trigger] LLM 调用失败，降级为模板描述", {
              scheduleId: id,
              error: llmErr?.message,
            });
            executionOutput = ` 任务已触发：${tpl.description}`;
          }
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

      await writeAuditLog({
        actor,
        action: "schedule.execution.completed",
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
