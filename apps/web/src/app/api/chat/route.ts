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
import { createSseResponse } from "@hermesclaw/hermes-kernel";
import { isDeliveryReportContent } from "@/lib/server/delivery-report-detector";
import { injectExternalContext, buildLogsSummaryLoader } from "@/lib/server/chat-connector-service";
import { validateLlmMarkdownOutput } from "@/lib/server/llm-output-guard";
import { checkConfidentialLeak, StreamingContentGuard } from "@/lib/server/confidential-output-filter";
// P1-4 修复：接入 guardOutput 内容安全校验（AGENTS.md 第五章 A6）
import { guardOutput } from "@/lib/server/output-guard";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
// P0-1 修复：接入 Hermes 意图分类 + 任务调度闭环
import { dispatchTaskFromChat } from "@/lib/server/task-dispatch-service";
import { TaskDispatchError } from "@/lib/server/task-dispatch-service";

import { extractAutomationJson, isScheduleConfirmation, extractAutomationViaLLM } from "@/lib/server/chat/automation-extractor";
import { bindCognitiveSession, completeCognitiveSession } from "@/lib/server/chat-cognitive-service";
import { retrieveMemoryContext, writeChatMemory, backfillMemoryRefs } from "@/lib/server/chat-memory-service";

export const runtime = "nodejs";

/**
 * P0 上下文安全边界：简单哈希函数，用于审计日志中替代明文片段。
 * 使用 SHA-256 前 16 字符，足以唯一标识内容用于审计追溯，不可逆推原文。
 */
function simpleHash(text: string): string {
  const { createHash } = require("crypto");
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") || "unknown";
  if (!rateLimit(ip, 20, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });

  const p = validateBody(await req.json(), ChatMessageSchema);
  if (p instanceof Response) return p;

  const ctx = await buildWorkspaceContext(req);

  // P0-1 修复：始终生成 taskId/workflowRunId/traceId，确保审计链路完整
  const resolvedTaskId = p.taskId || `chat-${randomUUID()}`;
  const resolvedWorkflowRunId = p.workflowRunId || `chat-wf-${randomUUID()}`;
  const traceId = `trace-${randomUUID()}`;

  const lastMessage = p.messages[p.messages.length - 1];

  // P0-1 修复：deliverable 请求必须经 Hermes 任务调度闭环，不直接走 LLM 流
  // 仅对用户最后一条消息进行意图分类；answer → 继续 SSE 流；deliverable → 派发任务并返回 JSON
  if (lastMessage && lastMessage.role === "user" && typeof lastMessage.content === "string") {
    try {
      const dispatchResult = await dispatchTaskFromChat({
        inputText: lastMessage.content,
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        industryId: ctx.industryId,
        taskId: p.taskId ?? undefined,
        workflowRunId: p.workflowRunId ?? undefined,
        traceId,
        confirmed: (p as { confirm?: boolean }).confirm === true,
      });

      // deliverable 路径：返回 JSON（前端据此渲染 DeliveryCard，不启动 SSE 流）
      if (dispatchResult.intent.decision === "deliverable") {
        return Response.json(
          {
            ok: true,
            kind: "deliverable",
            data: {
              intent: dispatchResult.intent,
              dispatched: dispatchResult.dispatched,
              taskId: dispatchResult.taskId,
              workflowRunId: dispatchResult.workflowRunId,
              status: dispatchResult.status,
              automationLevel: dispatchResult.automationLevel,
              riskLevel: dispatchResult.riskLevel,
              actionType: dispatchResult.actionType,
              checkpointId: dispatchResult.checkpointId,
              plan: dispatchResult.plan,
              traceId,
            },
          },
          {
            status:
              dispatchResult.status === "blocked" ? 409 :
              dispatchResult.status === "pending_approval" ? 202 : 200,
          },
        );
      }
      // answer 路径：继续下方 SSE 流（纯问答不创建任务）
    } catch (err) {
      // 派发失败时写入审计，并返回错误响应（不降级到 LLM 自由回答 deliverable 请求）
      const errMsg = err instanceof Error ? err.message : String(err);
      await writeAuditLog({
        actor: await actorFromSession(),
        action: "chat.dispatch.failed",
        targetType: "task",
        targetId: resolvedTaskId,
        detail: `Hermes 任务派发失败: ${errMsg}`,
        riskLevel: "high",
        workspaceId: ctx.workspaceId,
        workflowRunId: resolvedWorkflowRunId,
        traceId,
        contextSnapshot: {
          error: errMsg,
          // P0 上下文安全边界：不再记录 prompt 明文片段，仅记录长度与哈希
          inputLength: lastMessage.content.length,
          inputHash: simpleHash(lastMessage.content),
        },
      }).catch(() => {});
      if (err instanceof TaskDispatchError) {
        return Response.json(
          { ok: false, error: { message: errMsg, code: err.code }, traceId },
          { status: err.httpStatus },
        );
      }
      return Response.json(
        { ok: false, error: { message: "任务派发失败", reason: errMsg }, traceId },
        { status: 500 },
      );
    }
  }

  let systemContextAppend = "";
  // ─── P0 上下文安全边界（第一批紧急止血） ───
  // 以下注入路径已全部关闭：
  //   1. URL 自动抓取内容不再拼接到用户消息（injectExternalContext.userText 不再使用）
  //   2. 深度研究合成结果不再注入 system prompt（systemContextAppend 始终为空）
  //   3. 用户消息原文不再被服务端篡改
  // 完整的 Context Broker 实现将在第二批架构修复中落地，届时外部内容检索将经：
  //   ContextRequest → 策略评估 → OpenClaw 受控检索 → 脱敏 → ContextCapsule
  //
  // 注意：injectExternalContext 函数仍被调用以维持 ConnectorLease + ActionReceipt 审计链路，
  //       但其返回的 userText 和 systemContext 不再注入 LLM 上下文。
  //       这确保了外部检索动作仍然可审计，但检索结果不会直接进入 LLM。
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
    // P0 安全边界：不再将抓取内容拼接到用户消息
    // 也不再修改 lastMessage.content（保持用户消息原文不被篡改）
    void injected.userText; // 审计链路已记录，但内容不注入 LLM
    void injected.systemContext; // 深度研究结果不注入 system prompt
  }


  // P0-1 修复：写入 chat.started 审计（含 traceId，符合 §3.5 traceId 强制约定）
  writeAuditLog({
    actor: await actorFromSession(),
    action: "chat.started",
    targetType: "task",
    targetId: resolvedTaskId,
    detail: `Chat 会话已启动${p.taskId ? `，关联任务: ${p.taskId}` : "（自动生成 taskId）"}`,
    riskLevel: "low",
    workspaceId: ctx.workspaceId,
    workflowRunId: resolvedWorkflowRunId,
    traceId,
    contextSnapshot: {
      taskId: resolvedTaskId,
      workflowRunId: resolvedWorkflowRunId,
      originalTaskId: p.taskId ?? null,
    },
  }).catch((err) => {
    console.error("[chat/route] chat.started 审计写入失败:", err);
  });

  // P0-1 修复：移除硬编码 L2/low/confirmed=true 门禁
  // deliverable 请求已在上方 dispatchTaskFromChat 内经 createDeliveryPlan 的 checkAutomationGate 真实门禁
  // 工作流触发的聊天（p.taskId 存在）由 workflow-runs/[id]/execute 路径的 checkAutomationGate 把关
  // 此处不再重复门禁，避免硬编码绕过真实 workspace.automationLevel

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

  // ─── P0 上下文安全边界（第一批紧急止血）：关闭记忆上下文注入 ───
  // 记忆检索结果不再注入 LLM system prompt。
  // retrieveMemoryContext 仍被调用以维护 memoryRefs 关联（用于后续审计追溯），
  // 但 memoryContextBlock 不再拼接到 loadPrompt 返回值。
  // 完整的 Context Broker 实现将在第二批架构修复中落地，届时记忆检索将经：
  //   ContextRequest → 策略评估 → 数据分级 → 脱敏 → ContextCapsule
  let memoryContextBlock = ""; // 始终为空，不再注入 LLM
  let memoryRefs: string[] = []
  try {
    const memResult = await retrieveMemoryContext({
      workspaceId: ctx.workspaceId,
      userMessage: userMessageExcerpt,
      taskId: resolvedTaskId,
      cognitiveSessionId,
    })
    // P0 安全边界：memoryContextBlock 不再赋值给 LLM，仅保留 memoryRefs 用于审计
    memoryRefs = memResult.memoryRefs
    void memResult.memoryContextBlock; // 审计链路已记录，但内容不注入 LLM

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
      // P0 上下文安全边界：projectContext 不再传递给 chat-handler
      // 项目空间上下文将经 Context Broker 受控检索路径注入（第二批落地）
      projectContext: undefined,
    },
    {
      openStream: (o: any, od: any) => openChatStream({ ...o, maxTokens: o.maxTokens ?? 8192 }, od),
      loadPrompt: (_id: any, k: any) => {
        const base = loadIndustryPrompt(ctx.industryId ?? "default", k);
        // P0 安全边界：不再注入 systemContextAppend（深度研究结果）和 memoryContextBlock（记忆上下文）
        // 仅返回行业包 prompt（PUBLIC 级）
        return base ?? "";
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
      // 流式实时守卫：在 SSE delta 推送到前端前检测敏感内容
      // 命中时停止转发并替换为安全占位符，防止日志/JSON/堆栈泄露到用户 DOM
      onStreamDelta: (() => {
        const guard = new StreamingContentGuard();
        return (text: string) => guard.appendAndCheck(text);
      })(),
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
              // P0 安全边界：不再记录输出明文片段，仅记录长度与哈希
              contentLength: content.length,
              contentHash: simpleHash(content),
            },
          }).catch((err) => {
            console.error("[chat/route] dialog.confidential.leak.blocked 审计写入失败:", err);
          });
        }

        // P1-4 修复：接入 guardOutput 内容安全校验（AGENTS.md 第五章 A6）
        // 校验不通过时写审计并标记（流式输出已完成无法拦截，但须留痕供合规溯源）
        const guardResult = guardOutput(content);
        if (!guardResult.ok) {
          await writeAuditLog({
            actor: await actorFromSession(),
            action: "llm.output.guard.blocked",
            targetType: "task",
            targetId: resolvedTaskId,
            detail: `LLM 输出未通过 guardOutput 安全校验: ${guardResult.reason}`,
            riskLevel: "high",
            workspaceId: ctx.workspaceId,
            workflowRunId: resolvedWorkflowRunId,
            traceId,
            contextSnapshot: {
              taskId: resolvedTaskId,
              workflowRunId: resolvedWorkflowRunId,
              reason: guardResult.reason,
              // P0 安全边界：不再记录输出明文片段，仅记录长度与哈希
              contentLength: content.length,
              contentHash: simpleHash(content),
            },
          }).catch((err) => {
            console.error("[chat/route] llm.output.guard.blocked 审计写入失败:", err);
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

        // P0-1 修复：始终写入 ExecutionEvent（AGENTS.md §3.2），含 traceId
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
                traceId,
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
