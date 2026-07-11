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
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") || "unknown";
  if (!rateLimit(ip, 20, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });

  const p = validateBody(await req.json(), ChatMessageSchema);
  if (p instanceof Response) return p;

  const ctx = await buildWorkspaceContext(req);

  const lastMessage = p.messages[p.messages.length - 1];
  let systemContextAppend = "";
  if (lastMessage && lastMessage.role === "user" && typeof lastMessage.content === "string") {
    const injected = await injectExternalContext({
      content: lastMessage.content,
      workspaceId: ctx.workspaceId,
      industryId: ctx.industryId,
      taskId: p.taskId ?? undefined,
      workflowRunId: p.workflowRunId ?? undefined,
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

  if (p.taskId) {
    writeAuditLog({
      actor: await actorFromSession(),
      action: "chat.started",
      targetType: "task",
      targetId: p.taskId,
      detail: `Chat 会话已启动，关联任务: ${p.taskId}`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
      workflowRunId: p.workflowRunId ?? undefined,
      contextSnapshot: {
        taskId: p.taskId,
        workflowRunId: p.workflowRunId ?? null,
      },
    }).catch((err) => {
      console.error("[chat/route] chat.started 审计写入失败:", err);
    });
  }

  const chatPromptKey = p.frontendPrimary === "deep_research" ? "deep-research" : "hermes";

  return createSseResponse(
    {
      ...p,
      workspaceId: ctx.workspaceId,
      industryId: ctx.industryId,
      systemPrompt: chatPromptKey,
    },
    {
      openStream: (o: any, od: any) => openChatStream({ ...o, maxTokens: o.maxTokens ?? 8192 }, od),
      loadPrompt: (_id: any, k: any) => {
        const base = loadIndustryPrompt(ctx.industryId ?? "default", k);
        // 深度研究完整合成 → 追加到 system prompt（LLM 可见，用户不可见）
        return systemContextAppend ? `${base ?? ""}\n\n${systemContextAppend}` : base;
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
        const validation = validateLlmMarkdownOutput(content);
        if (!validation.ok && (p.taskId || p.workflowRunId)) {
          await writeAuditLog({
            actor: await actorFromSession(),
            action: "llm.output.format.violation",
            targetType: "task",
            targetId: p.taskId ?? p.workflowRunId ?? "unknown",
            detail: `LLM 输出违反 Markdown 格式协议：${validation.issues.map((i) => i.type).join(", ")}`,
            riskLevel: "low",
            workspaceId: ctx.workspaceId,
            workflowRunId: p.workflowRunId ?? undefined,
            contextSnapshot: {
              taskId: p.taskId ?? null,
              workflowRunId: p.workflowRunId ?? null,
              issues: validation.issues.map((i) => ({ type: i.type, message: i.message, snippet: i.snippet })),
            },
          }).catch((err) => {
            console.error("[chat/route] llm.output.format.violation 审计写入失败:", err);
          });
        }

        // P0-004 修复：Chat 完成后写入 ExecutionEvent（AGENTS.md §3.2 OpenClaw 作为 Execution Truth Source）
        // 仅当 taskId 和 workflowRunId 同时存在时写入，确保四层日志链关联完整
        if (p.taskId && p.workflowRunId) {
          try {
            await prisma.executionEvent.create({
              data: {
                eventId: `evt-${randomUUID()}`,
                taskId: p.taskId,
                workflowRunId: p.workflowRunId,
                runtimeId: "hermes-chat",
                eventType: "chat.completed",
                status: "completed",
                timestamp: new Date(),
                payload: {
                  contentLength: content.length,
                  formatValid: validation.ok,
                  workspaceId: ctx.workspaceId,
                },
                version: "1.0",
                workspaceId: ctx.workspaceId,
              },
            });
          } catch (err) {
            console.error("[chat/route] ExecutionEvent 写入失败:", err);
          }
        }
      },
      SSE_DONE: "data: [DONE]\n\n",
    },
  );
}
