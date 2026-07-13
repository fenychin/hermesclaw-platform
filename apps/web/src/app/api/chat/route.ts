/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { rateLimit } from "@/lib/rate-limit";
import { ChatMessageSchema, validateBody } from "@/lib/server/validators";
import { buildWorkspaceContext } from "@/lib/workspace";
import { selectModel } from "@/lib/server/model-router";
import { openChatStream } from "@/lib/server/llm-provider";
import { loadIndustryPrompt } from "@hermesclaw/industry-pack-sdk";
import { getGovernanceClause } from "@/lib/server/agents-md";
import { createTrace, addTraceStep, completeTraceStep } from "@/lib/server/reasoning-trace";
import { writeAgentLog } from "@/lib/server/agent-log";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import { checkAutomationGate } from "@/lib/server/guardrail";
import { createSseResponse } from "@hermesclaw/hermes-kernel";
import { isDeliveryReportContent } from "@/lib/server/delivery-report-detector";
import { injectExternalContext, buildLogsSummaryLoader } from "@/lib/server/chat-connector-service";
import { validateLlmMarkdownOutput } from "@/lib/server/llm-output-guard";
import { checkConfidentialLeak } from "@/lib/server/confidential-output-filter";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";

import { extractAutomationJson, isScheduleConfirmation, extractAutomationViaLLM } from "@/lib/server/chat/automation-extractor";
import { bindCognitiveSession, completeCognitiveSession } from "@/lib/server/chat-cognitive-service";
import { retrieveMemoryContext, writeChatMemory, backfillMemoryRefs } from "@/lib/server/chat-memory-service";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") || "unknown";
  if (!rateLimit(ip, 20, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });

  const p = validateBody(await req.json(), ChatMessageSchema);
  if (p instanceof Response) return p;

  const ctx = await buildWorkspaceContext(req);

  // P0-2 修复：始终生成 taskId 和 workflowRunId，确保审计+ExecutionEvent 链路完整
  const resolvedTaskId = p.taskId || `chat-${randomUUID()}`;
  const resolvedWorkflowRunId = p.workflowRunId || `chat-wf-${randomUUID()}`;

  const lastMessage = p.messages[p.messages.length - 1];
  let systemContextAppend = "";
  if (lastMessage && lastMessage.role === "user" && typeof lastMessage.content === "string") {
    const injected = await injectExternalContext({
      content: lastMessage.content,
      workspaceId: ctx.workspaceId,
      industryId: ctx.industryId,
      taskId: resolvedTaskId,
      workflowRunId: resolvedWorkflowRunId,
      actor: (await actorFromSession()) ?? undefined,
      ctx,
      frontendPrimary: p.frontendPrimary, // 透传 deep_research 标识
    });
    if (injected.userText) {
      const CHAT_CONTENT_HARD_LIMIT = 9500;
      const SYS_PROMPT_PREFIX =
        "\n\n[系统提示：大模型已通过底层连接器 Tool 自动读取了外部网络的物理内容。请针对以下读取到的真实网页/GitHub/互联网检索结果给出精准分析回答。]";
      const reservedForUser = lastMessage.content.length + SYS_PROMPT_PREFIX.length;
      const injectBudget = Math.max(0, CHAT_CONTENT_HARD_LIMIT - reservedForUser);
      let truncated = injected.userText;
      let truncatedNotice = "";
      if (truncated.length > injectBudget) {
        truncated = truncated.substring(0, injectBudget);
        truncatedNotice = `\n\n…（已截断：抓取的网页内容过长，仅保留前 ${injectBudget} 字符）`;
      }
      lastMessage.content = `${lastMessage.content}${SYS_PROMPT_PREFIX}${truncated}${truncatedNotice}`;
    }
    // 深度研究完整合成 → 注入 system prompt（LLM 可见，用户不可见）
    if (injected.systemContext) {
      systemContextAppend = injected.systemContext;
    }
  }

  // P0-2 修复：始终写入 chat.started 审计（不再依赖 p.taskId）
  writeAuditLog({
    actor: await actorFromSession(),
    action: "chat.started",
    targetType: "task",
    targetId: resolvedTaskId,
    detail: `Chat 会话已启动${p.taskId ? `，关联任务: ${p.taskId}` : "（自动生成 taskId）"}`,
    riskLevel: "low",
    workspaceId: ctx.workspaceId,
    workflowRunId: resolvedWorkflowRunId,
    contextSnapshot: {
      taskId: resolvedTaskId,
      workflowRunId: resolvedWorkflowRunId,
      originalTaskId: p.taskId ?? null,
    },
  }).catch((err) => {
    console.error("[chat/route] chat.started 审计写入失败:", err);
  });

  // P1-4 修复：审批门禁 — 工作流发起的聊天必须过自动化门禁
  // 仅当原始 p.taskId 存在时（即工作流触发），执行门禁检查
  if (p.taskId) {
    const gate = await checkAutomationGate({
      automationLevel: 'L2',
      riskLevel: 'low',
      confirmed: true,
      actionName: `Chat 对话: ${resolvedTaskId}`,
    });
    if (!gate.ok) return gate.response;
  }

  const chatPromptKey = p.frontendPrimary === "deep_research" ? "deep-research" : "hermes";

  // ─── C1+C4: 创建/绑定 HermesCognitiveSession + WorkflowSession ───
  // Chat 不再是无状态：每次 chat 请求都绑定到一个认知会话 + 工作流会话
  const userMessageExcerpt = lastMessage?.content?.substring(0, 200) ?? ""
  const actor = await actorFromSession()
  let cognitiveSessionId: string | undefined
  try {
    const cogResult = await bindCognitiveSession({
      workspaceId: ctx.workspaceId,
      taskId: resolvedTaskId,
      workflowRunId: resolvedWorkflowRunId,
      industryId: ctx.industryId,
      actor: actor ?? "system",
      userMessageExcerpt,
    })
    cognitiveSessionId = cogResult.cognitiveSessionId
  } catch (err) {
    logger.warn("[chat/route] bindCognitiveSession 失败（不阻断 chat 主链路）", {
      workspaceId: ctx.workspaceId,
      taskId: resolvedTaskId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // ─── C2: 推理前执行 MemoryPolicy.topK 检索 ───
  // 复用 MemoryPolicyService.getPolicyWithRevisions + MemoryService.searchMemory
  let memoryContextBlock = ""
  let memoryRefs: string[] = []
  try {
    const memResult = await retrieveMemoryContext({
      workspaceId: ctx.workspaceId,
      userMessage: userMessageExcerpt,
      taskId: resolvedTaskId,
      cognitiveSessionId,
    })
    memoryContextBlock = memResult.memoryContextBlock
    memoryRefs = memResult.memoryRefs

    // 回填 memoryRefs 到 HermesCognitiveSession
    if (cognitiveSessionId && memoryRefs.length > 0) {
      await backfillMemoryRefs(cognitiveSessionId, memoryRefs)
    }
  } catch (err) {
    logger.warn("[chat/route] retrieveMemoryContext 失败（不阻断 chat 主链路）", {
      workspaceId: ctx.workspaceId,
      taskId: resolvedTaskId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  return createSseResponse(
    {
      ...p,
      workspaceId: ctx.workspaceId,
      industryId: ctx.industryId,
      systemPrompt: chatPromptKey,
      // 项目空间上下文（项目指令/文件/技能/连接）
      // 通过 ChatInput.projectContext 传递，由 chat-handler.ts 直接组装到 fullSystem
      projectContext: p.projectContext,
    },
    {
      openStream: (o: any, od: any) => openChatStream({ ...o, maxTokens: o.maxTokens ?? 8192 }, od),
      loadPrompt: (_id: any, k: any) => {
        const base = loadIndustryPrompt(ctx.industryId ?? "default", k);
        // 深度研究完整合成 → 追加到 system prompt（LLM 可见，用户不可见）
        let result = base ?? "";
        if (systemContextAppend) result += `\n\n${systemContextAppend}`;
        // C2: 注入记忆上下文（LLM 可见，用户不可见）
        if (memoryContextBlock) result += memoryContextBlock;
        return result;
      },
      loadGovernance: () => getGovernanceClause(),
      selectModel: (c: any, t: any) =>
        selectModel(
          {
            taskType: c.taskType as "chat",
            riskLevel: c.riskLevel as "low",
            estimatedTokens: c.estimatedTokens,
            workspaceId: c.workspaceId,
          },
          t as any,
        ),
      createTrace: (tp: any) => createTrace({ workspaceId: tp.workspaceId, conversationId: tp.conversationId }),
      addTraceStep: (tr: any, s: any) => addTraceStep(tr as any, s as any),
      completeTraceStep: (st: any, u: any) => completeTraceStep(st as any, u),
      writeLog: (i: any) => writeAgentLog(i),
      loadLogsSummary: buildLogsSummaryLoader(ctx.workspaceId),
      detectContentType: (content: string) => {
        return isDeliveryReportContent(content) ? "delivery-report" : null;
      },
      onComplete: async (content: string) => {
        // AGENTS.md §6.7.3 item 5：对话输出机密泄露检测与审计
        const confidentialCheck = checkConfidentialLeak(content);
        if (confidentialCheck.blocked) {
          await writeAuditLog({
            actor: await actorFromSession(),
            action: "dialog.confidential.leak.blocked",
            targetType: "conversation",
            targetId: resolvedTaskId,
            detail: `对话输出疑似机密泄露已审计。原因: ${confidentialCheck.reason}，匹配模式: ${confidentialCheck.matchedPattern}`,
            riskLevel: "high",
            workspaceId: ctx.workspaceId,
            workflowRunId: resolvedWorkflowRunId,
            contextSnapshot: {
              taskId: resolvedTaskId,
              workflowRunId: resolvedWorkflowRunId,
              reason: confidentialCheck.reason,
              matchedPattern: confidentialCheck.matchedPattern,
              contentSnippet: content.substring(0, 200),
            },
          }).catch((err) => {
            console.error("[chat/route] dialog.confidential.leak.blocked 审计写入失败:", err);
          });
        }

        const validation = validateLlmMarkdownOutput(content);
        // P0-2 修复：始终使用 resolvedTaskId/resolvedWorkflowRunId（不再依赖 p.taskId）
        if (!validation.ok) {
          await writeAuditLog({
            actor: await actorFromSession(),
            action: "llm.output.format.violation",
            targetType: "task",
            targetId: resolvedTaskId,
            detail: `LLM 输出违反 Markdown 格式协议：${validation.issues.map((i) => i.type).join(", ")}`,
            riskLevel: "low",
            workspaceId: ctx.workspaceId,
            workflowRunId: resolvedWorkflowRunId,
            contextSnapshot: {
              taskId: resolvedTaskId,
              workflowRunId: resolvedWorkflowRunId,
              issues: validation.issues.map((i) => ({ type: i.type, message: i.message, snippet: i.snippet })),
            },
          }).catch((err) => {
            console.error("[chat/route] llm.output.format.violation 审计写入失败:", err);
          });
        }

        // ─── 「在对话中创建」服务端闭环 ───
        // 第一步：尝试标签/JSON检测（最可靠）
        // 第二步：若失败，检查是否为调度确认回复，是则用 LLM 提取结构化数据
        try {
          let schedulePayload = extractAutomationJson(content);

          if (!schedulePayload && isScheduleConfirmation(content)) {
            schedulePayload = await extractAutomationViaLLM(content);
          }

          if (schedulePayload) {
            let cronExpression = schedulePayload.cronExpression.trim();
            const parts = cronExpression.split(/\s+/);
            if (parts.length === 4) cronExpression = cronExpression + " *";

            // 优先 OpenClaw Cron，降级本地 Prisma
            const { createScheduleViaOpenClaw } = await import("@/lib/server/adapters/openclaw/cron-adapter");
            const result = await createScheduleViaOpenClaw({
              name: schedulePayload.name,
              cronExpression,
              description: schedulePayload.description,
              workspaceId: ctx.workspaceId,
              enabled: false, // AI 生成 → 待确认
            });

            // 标记为 AI 生成
            await prisma.userSchedule.update({
              where: { id: result.id },
              data: { templateId: "__ai_generated__" },
            }).catch(() => {});

            await writeAuditLog({
              actor: await actorFromSession(),
              action: "schedule.created",
              targetType: "userSchedule",
              targetId: result.id,
              detail: `[对话中创建] 定时任务 "${result.name}"，cron: ${result.cronExpression}，来源: ${result.source}，待用户确认`,
              riskLevel: "low",
              workspaceId: ctx.workspaceId,
              contextSnapshot: {
                name: result.name,
                cronExpression: result.cronExpression,
                source: "chat-ai-generated",
                taskId: resolvedTaskId,
              },
            });

            logger.info("[chat/route] 对话中创建定时任务成功（待确认）", {
              scheduleId: result.id,
              name: result.name,
              workspaceId: ctx.workspaceId,
              source: result.source,
            });
          }
        } catch (autoErr) {
          logger.error("[chat/route] 对话中创建定时任务失败", {
            workspaceId: ctx.workspaceId,
            error: autoErr instanceof Error ? autoErr.message : "未知错误",
          });
        }

        // P0-2 修复：始终写入 ExecutionEvent（AGENTS.md §3.2），不再依赖 p.taskId
        try {
          await prisma.executionEvent.create({
            data: {
              eventId: `evt-${randomUUID()}`,
              taskId: resolvedTaskId,
              workflowRunId: resolvedWorkflowRunId,
              runtimeId: "hermes-chat",
              eventType: "chat.completed",
              status: "completed",
              timestamp: new Date(),
              payload: {
                contentLength: content.length,
                formatValid: validation.ok,
                workspaceId: ctx.workspaceId,
                originalTaskId: p.taskId ?? null,
                originalWorkflowRunId: p.workflowRunId ?? null,
              },
              version: "1.0",
              workspaceId: ctx.workspaceId,
            },
          });
        } catch (err) {
          console.error("[chat/route] ExecutionEvent 写入失败:", err);
        }

        // ─── C3: 推理后执行记忆写入（Memory 表 + MemoryRevision） ───
        // 复用 MemoryService.createMemory —— 记忆持续积累
        try {
          await writeChatMemory({
            workspaceId: ctx.workspaceId,
            userMessage: userMessageExcerpt,
            assistantResponse: content,
            taskId: resolvedTaskId,
            cognitiveSessionId,
            actor: (await actorFromSession()) ?? "system",
          });
        } catch (err) {
          logger.warn("[chat/route] writeChatMemory 失败（不阻断响应）", {
            workspaceId: ctx.workspaceId,
            taskId: resolvedTaskId,
            error: err instanceof Error ? err.message : String(err),
          });
        }

        // ─── C1 收尾: 标记认知会话完成 ───
        if (cognitiveSessionId) {
          await completeCognitiveSession(
            cognitiveSessionId,
            resolvedWorkflowRunId,
            ctx.workspaceId,
            content,
          ).catch(() => {});
        }
      },
      SSE_DONE: "data: [DONE]\n\n",
    },
  );
}
