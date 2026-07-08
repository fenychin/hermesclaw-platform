/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest } from "next/server";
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

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") || "unknown";
  if (!rateLimit(ip, 20, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });

  const p = validateBody(await req.json(), ChatMessageSchema);
  if (p instanceof Response) return p;

  const ctx = await buildWorkspaceContext(req);

  const lastMessage = p.messages[p.messages.length - 1];
  if (lastMessage && lastMessage.role === "user" && typeof lastMessage.content === "string") {
    const injected = await injectExternalContext({
      content: lastMessage.content,
      workspaceId: ctx.workspaceId,
      industryId: ctx.industryId,
      taskId: p.taskId,
      workflowRunId: p.workflowRunId,
      actor: await actorFromSession(),
      ctx,
    });
    if (injected) {
      const CHAT_CONTENT_HARD_LIMIT = 9500;
      const SYS_PROMPT_PREFIX =
        "\n\n[系统提示：大模型已通过底层连接器 Tool 自动读取了外部网络的物理内容。请针对以下读取到的真实网页/GitHub/互联网检索结果给出精准分析回答。]";
      const reservedForUser = lastMessage.content.length + SYS_PROMPT_PREFIX.length;
      const injectBudget = Math.max(0, CHAT_CONTENT_HARD_LIMIT - reservedForUser);
      let truncated = injected;
      let truncatedNotice = "";
      if (truncated.length > injectBudget) {
        truncated = truncated.substring(0, injectBudget);
        truncatedNotice = `\n\n…（已截断：抓取的网页内容过长，仅保留前 ${injectBudget} 字符）`;
      }
      lastMessage.content = `${lastMessage.content}${SYS_PROMPT_PREFIX}${truncated}${truncatedNotice}`;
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
    { ...p, workspaceId: ctx.workspaceId, industryId: ctx.industryId },
    {
      openStream: (o: any, od: any) => openChatStream({ ...o, maxTokens: o.maxTokens ?? 8192 }, od),
      loadPrompt: (_id: any, k: any) => loadIndustryPrompt(ctx.industryId ?? "default", k),
      loadGovernance: () => getGovernanceClause(),
      promptKey: chatPromptKey,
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
      SSE_DONE: "data: [DONE]\n\n",
    },
  );
}
