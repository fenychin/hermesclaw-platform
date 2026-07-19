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
import { createTrace, addTraceStep, completeTraceStep, finalizeTrace, saveReasoningTrace } from "@/lib/server/reasoning-trace";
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
import { classifyChatIntent } from "@/lib/server/intent-service";
import { callLlmText } from "@/lib/server/llm-provider";
import { emitEvent } from "@hermesclaw/openclaw-adapter";

import { extractAutomationJson, isScheduleConfirmation, extractAutomationViaLLM } from "@/lib/server/chat/automation-extractor";
import { bindCognitiveSession, completeCognitiveSession } from "@/lib/server/chat-cognitive-service";
import { retrieveMemoryContext, writeChatMemory, backfillMemoryRefs } from "@/lib/server/chat-memory-service";
// P0 上下文安全边界 · 第二批架构修复（p0-2-6 阶段 B）：接入 ContextCapsule 生产 + 消费链路
import { buildContextCapsule, type ContextRetriever } from "@/lib/server/context-security/broker/context-broker";
import { getCapsuleStore } from "@/lib/server/context-security/capsule-store";
import { isContextInjectionBlocked } from "@/lib/server/context-security/emergency-circuit-breaker";
// p0-2-6 阶段 D：接入 Output DLP Gate（模型输出 DLP 裁决）
import { evaluateOutput } from "@/lib/server/context-security/output-dlp-gate";
import type { ContextRequest } from "@hermesclaw/event-contracts";

export const runtime = "nodejs";

/**
 * P0 上下文安全边界 · 第二批架构修复（p0-2-6 阶段 B）
 *
 * 默认 ContextRetriever — 返回 null，即所有 selector 都被记为 denied。
 *
 * 设计意图：
 *   - 当前 chat 主链路不主动生产 capsule（保持向后兼容）
 *   - 此 retriever 作为"受控检索基础设施"的占位实现
 *   - 未来扩展：根据 selector.resourceType 路由到 Prisma / OpenClaw Connector 等
 *
 * 安全保证：
 *   - 返回 null 不会泄露任何数据
 *   - ContextBroker 会将该 selector 记为 denied（reasonCode: NOT_AUTHORIZED）
 *   - capsule.content 为空数组，capsule.denied 非空
 */
const defaultChatRetriever: ContextRetriever = async () => null;

/**
 * 为 chat 请求构建 ContextCapsule（p0-2-6 阶段 B 生产端入口）。
 *
 * 调用方约定：
 *   - 仅当 chat 请求需要受控上下文检索时调用（例如用户显式要求"查询项目资料"）
 *   - 默认 POST handler 不调用此函数（保持 P0 第一批止血行为）
 *   - 未来扩展点：当 chat 协议扩展支持 dataSelectors 字段时，在此处激活
 *
 * Fail Closed：
 *   - 熔断器 tripped → 返回空 capsule（capsuleId 以 "cap-empty-" 前缀）
 *   - 任何异常 → 返回空 capsule
 *
 * @returns capsuleId（已存入 CapsuleStore，可由 handler 通过 deps.consumeCapsule 消费）
 */
async function buildCapsuleForChat(params: {
  taskId: string;
  workflowRunId: string;
  tenantId: string;
  projectId: string;
  actorId: string;
  actorRoles: string[];
  traceId: string;
  userQuery: string;
  purpose?: ContextRequest["purpose"];
  classificationCeiling?: ContextRequest["classificationCeiling"];
}): Promise<string> {
  const request: ContextRequest = {
    requestId: `req-${randomUUID()}`,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    tenantId: params.tenantId,
    projectId: params.projectId,
    actor: {
      type: "user",
      id: params.actorId,
      roles: params.actorRoles.length > 0 ? params.actorRoles : ["VIEWER"],
    },
    purpose: params.purpose ?? "reasoning",
    requestedCapabilities: ["project_search"],
    classificationCeiling: params.classificationCeiling ?? "INTERNAL",
    dataSelectors: [
      {
        resourceType: "document",
        query: params.userQuery.slice(0, 500),
      },
    ],
    traceId: params.traceId,
  };

  const capsule = await buildContextCapsule(request, defaultChatRetriever, {
    policyVersion: "1.0.0",
  });

  // 存入 CapsuleStore（5 分钟 TTL，一次性消费）
  getCapsuleStore().store_capsule(capsule, params.projectId);

  return capsule.capsuleId;
}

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

  // dispatch 护盾：仅客户端显式传了 taskId/workflowRunId（即走了派发路径）时才做意图分类。
  // 工作流卡片、普通输入框的 prompt 不经过 dispatchTaskFromChat。
  const isExplicitDispatch = !!(p.taskId || p.workflowRunId);

  // P0-1 修复：始终生成 taskId/workflowRunId/traceId，确保审计链路完整
  // I3/I7 修复：ID 前缀对齐统一契约（task- / wf-run- / trace-）
  //   - 原 `chat-` / `chat-wf-` 前缀不在统一契约内，审计/查询时无法通过前缀识别任务类型
  //   - 新前缀与 chat-search-bridge.ts / dispatch-core.ts / agent-wizard-service.ts 完全一致
  const resolvedTaskId = p.taskId || `task-${randomUUID()}`;
  const resolvedWorkflowRunId = p.workflowRunId || `wf-run-${randomUUID()}`;
  const lastMessage = p.messages[p.messages.length - 1];

  // UX-3 修复：提前创建 trace 对象，让 Hermes kernel 复用同一实例。
  // 流式结束后 finalize + saveReasoningTrace，避免前端回放出现 "Trace not found"。
  const reasoningTrace = createTrace({
    workspaceId: ctx.workspaceId,
    conversationId: resolvedTaskId,
    traceId: `trace-${randomUUID()}`,
  });
  const traceId = reasoningTrace.traceId;

  // 阶段 6 修复：research.deliverable 异步派发短路
  // 仅显式派发请求才命中（避免工作流卡片/普通输入框的 prompt 被误分类为 research.deliverable）
  if (isExplicitDispatch && lastMessage && lastMessage.role === "user" && typeof lastMessage.content === "string") {
    try {
      // 查 workspace 拿默认 automationLevel（intent 分类需要）
      const ws = await prisma.workspace.findUnique({ where: { id: ctx.workspaceId } })
      const workspaceAutomationLevel = (ws?.automationLevel as "L1" | "L2" | "L3" | "L4") || "L2"
      const intent = classifyChatIntent(lastMessage.content, {
        workspaceAutomationLevel,
      })
      if (intent.decision === "deliverable" && intent.actionType === "research.deliverable") {
        const taskId = p.taskId ?? `task-${randomUUID()}`
        const workflowRunId = p.workflowRunId ?? `wfr-${randomUUID()}`

        // 占位 WorkflowRun 行（避免 status 路由 404，参考阶段 4 修复 1）
        // L1/A1 修复：fire-and-forget 失败必须写 AuditLog，不能仅 logger
        prisma.workflowRun.create({
          data: {
            runId: workflowRunId,
            workspaceId: ctx.workspaceId,
            workflowId: "research.workflow.v1",
            workflowVersion: 1,
            status: "running",
            inputContext: { taskId, intent: intent.actionType, request: lastMessage.content.slice(0, 500) },
            stepLogs: [],
            trigger: "research.deliverable.dispatch",
            input: JSON.stringify({ traceId, query: lastMessage.content.slice(0, 200) }),
            startedAt: new Date(),
          },
        }).catch(async (wfErr) => {
          const msg = wfErr instanceof Error ? wfErr.message : String(wfErr)
          const isIdempotent = /Unique constraint/i.test(msg) || /duplicate key/i.test(msg)
          if (!isIdempotent) {
            logger.error("[chat/route] research 占位 WorkflowRun create 失败", { error: msg, taskId, workflowRunId, traceId })
          }
          // A1 修复：即使幂等命中也写 AuditLog 留痕（区分 idempotent vs error）
          writeAuditLog({
            actor: await actorFromSession(),
            action: "research.placeholder_run.create_failed",
            targetType: "workflow_run",
            targetId: workflowRunId,
            workspaceId: ctx.workspaceId,
            workflowRunId,
            traceId,
            riskLevel: isIdempotent ? "low" : "high",
            detail: isIdempotent
              ? `占位 WorkflowRun 幂等命中（已有同 runId 行）: ${workflowRunId}`
              : `占位 WorkflowRun 创建失败: ${msg.slice(0, 200)}`,
            contextSnapshot: {
              taskId,
              workflowRunId,
              traceId,
              errorKind: isIdempotent ? "idempotent" : "create_failed",
              errorMessage: msg.slice(0, 500),
            },
          }).catch((auditErr) => {
            logger.error("[chat/route] research.placeholder_run.create_failed 审计写入失败", {
              error: auditErr instanceof Error ? auditErr.message : String(auditErr),
              taskId,
              workflowRunId,
              traceId,
            })
          })
        })

        // 写 task.intent.classified + task.dispatch audit（与其他 deliverable 路径对齐）
        // A1 修复：禁止 .catch(() => {}) 静默吞错，必须 logger 留痕
        writeAuditLog({
          actor: await actorFromSession(),
          action: "task.dispatch",
          targetType: "task",
          targetId: taskId,
          workspaceId: ctx.workspaceId,
          workflowRunId,
          traceId,
          riskLevel: intent.riskLevel === "critical" ? "high" : intent.riskLevel,
          detail: `研究型交付已派发(fire-and-forget): "${lastMessage.content.slice(0, 80)}"`,
          contextSnapshot: { path: "research.deliverable.async", actionType: intent.actionType, automationLevel: workspaceAutomationLevel },
        }).catch((auditErr) => {
          logger.error("[chat/route] research.deliverable task.dispatch 审计写入失败", {
            error: auditErr instanceof Error ? auditErr.message : String(auditErr),
            taskId,
            workflowRunId,
            traceId,
          })
        })

        // 立即 fire-and-forget（不 await — 治本解决 HTTP 客户端超时）
        ;(async () => {
          try {
            const { runResearchOrchestrator } = await import("@/lib/server/workflow/research-orchestrator")
            const result = await runResearchOrchestrator({
              request: {
                query: lastMessage.content.slice(0, 500),
                audience: "executive",
                purpose: "decision",
                depth: "deep",
                locale: "zh-CN",
                industryId: ctx.industryId && ctx.industryId !== "general" ? ctx.industryId : undefined,
                chartPolicy: "minimal",
                automationLevel: workspaceAutomationLevel,
                riskLevel: intent.riskLevel === "critical" ? "high" : intent.riskLevel,
              },
              workspaceId: ctx.workspaceId,
              idempotencyKey: workflowRunId,
              llmComplete: async (prompt: string) => {
                const provider = process.env.HERMES_LLM_PROVIDER === "anthropic" ? "anthropic" : "deepseek"
                return await callLlmText({
                  provider,
                  systemPrompt: "你是 Hermes 研究助手，按用户 prompt 输出结构化文本。",
                  userPrompt: prompt,
                  maxTokens: 4096,
                })
              },
            })
            await prisma.workflowRun.update({
              where: { runId: workflowRunId },
              data: { status: "completed", completedAt: new Date() },
            }).catch((updateErr) => {
              logger.error("[chat/route] research 完成 WorkflowRun.update 失败", {
                error: updateErr instanceof Error ? updateErr.message : String(updateErr),
                taskId, workflowRunId, traceId,
              })
            })
            emitEvent({
              eventId: `evt-${randomUUID()}`,
              taskId,
              workflowRunId,
              runtimeId: "research-orchestrator",
              eventType: "run.completed",
              status: "completed",
              timestamp: new Date().toISOString(),
              payload: {
                workflowRunId,
                reportId: result.reportId,
                reportRevision: result.reportRevision,
                qualityStatus: result.qualityStatus,
              },
              version: "1.0.0",
            })
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err)
            await prisma.workflowRun.update({
              where: { runId: workflowRunId },
              data: {
                status: "failed",
                errorMessage: errMsg.slice(0, 1000),
                completedAt: new Date(),
              },
            }).catch((updateErr) => {
              logger.error("[chat/route] research 失败 WorkflowRun.update failed", {
                error: updateErr instanceof Error ? updateErr.message : String(updateErr),
                taskId, workflowRunId, traceId,
              })
            })
            emitEvent({
              eventId: `evt-${randomUUID()}`,
              taskId,
              workflowRunId,
              runtimeId: "research-orchestrator",
              eventType: "run.failed",
              status: "failed",
              timestamp: new Date().toISOString(),
              payload: { workflowRunId, error: errMsg },
              version: "1.0.0",
            })
            // L6/A4 修复：fire-and-forget 失败必须写 AuditLog，确保审计链路完整
            writeAuditLog({
              actor: await actorFromSession(),
              action: "research.run.failed",
              targetType: "workflow_run",
              targetId: workflowRunId,
              workspaceId: ctx.workspaceId,
              workflowRunId,
              traceId,
              riskLevel: "high",
              detail: `fire-and-forget research orchestrator 失败: ${errMsg.slice(0, 200)}`,
              contextSnapshot: {
                taskId,
                workflowRunId,
                traceId,
                errorKind: "orchestrator_failed",
                errorMessage: errMsg.slice(0, 1000),
              },
            }).catch((auditErr) => {
              logger.error("[chat/route] research.run.failed 审计写入失败", {
                error: auditErr instanceof Error ? auditErr.message : String(auditErr),
                taskId, workflowRunId, traceId,
              })
            })
            logger.error("[chat/route] runResearchOrchestrator (fire-and-forget) 失败", { error: errMsg, taskId, workflowRunId, traceId })
          }
        })()

        // 立即返回 deliverable JSON（不等 orchestrator 跑完）
        return Response.json({
          ok: true,
          kind: "deliverable",
          data: {
            intent,
            dispatched: true,
            taskId,
            workflowRunId,
            status: "running",
            automationLevel: workspaceAutomationLevel,
            riskLevel: intent.riskLevel,
            actionType: intent.actionType,
            traceId,
          },
        }, { status: 202 })
      }
    } catch (researchRouteErr) {
      logger.error("[chat/route] research.deliverable fire-and-forget 启动失败,降级到通用派发", { error: researchRouteErr instanceof Error ? researchRouteErr.message : String(researchRouteErr) })
      // 不阻断,继续走 dispatchTaskFromChat
    }
  }

  // P0-1 修复：deliverable 请求必须经 Hermes 任务调度闭环，不直接走 LLM 流
  // 仅当客户端显式传了 taskId/workflowRunId（即走了派发路径）时才意图分类。
  // 工作流卡片、普通输入框的 prompt 不经过 dispatchTaskFromChat。
  if (isExplicitDispatch && lastMessage && lastMessage.role === "user" && typeof lastMessage.content === "string") {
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
      createTrace: () => reasoningTrace,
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

      // ─── P0 上下文安全边界 · 第二批架构修复（p0-2-6 阶段 B） ───
      // 注入 ContextCapsule 消费 + 熔断器查询依赖到 chat-handler
      // handler 在 input.capsuleId 存在时调用 consumeCapsule 取出受控上下文
      // 当前 POST handler 默认不设置 input.capsuleId（保持向后兼容）
      // 未来扩展：当 chat 协议支持 dataSelectors 时，调用 buildCapsuleForChat 生产 capsuleId
      consumeCapsule: (capsuleId, tenantId, projectId) => {
        const capsule = getCapsuleStore().consume(capsuleId, tenantId, projectId);
        if (!capsule) return null;
        // 映射 ContextCapsule → handler 期望的简化形态
        return {
          content: capsule.content.map((c) => ({
            sourceRef: c.sourceRef,
            excerpt: c.excerpt,
            allowedUse: c.allowedUse,
          })),
          denied: capsule.denied.map((d) => ({
            resourceClass: d.resourceClass,
            reasonCode: d.reasonCode,
          })),
          expiresAt: capsule.expiresAt,
        };
      },
      isContextInjectionBlocked: () => isContextInjectionBlocked(),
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

        // ─── P0 上下文安全边界 · 第二批架构修复（p0-2-6 阶段 D） ───
        // 接入 OutputDlpGate：对 LLM 输出做 DLP 裁决（ALLOW/REDACT/BLOCK/REQUIRE_APPROVAL）
        //
        // 注意：流式输出已经推送给客户端，此处无法拦截内容返回。
        //       但仍执行裁决以：
        //         1. 检测 L4 严重泄露 → 触发 LeakIncident + tripCircuitBreaker（阻断后续请求）
        //         2. 记录完整审计链路（findingIds、riskLevel、auditTraceId）
        //         3. 为未来"先裁决再返回"的同步模式预留接口
        //
        // 熔断器联动：L4 命中时 evaluateOutput 内部调用 tripCircuitBreaker
        try {
          const dlpDecision = evaluateOutput(content, traceId);
          if (dlpDecision.status !== "ALLOW") {
            await writeAuditLog({
              actor: await actorFromSession(),
              action: "llm.output.dlp.violation",
              targetType: "task",
              targetId: resolvedTaskId,
              detail: `LLM 输出被 OutputDlpGate 裁决为 ${dlpDecision.status}（风险等级: ${dlpDecision.riskLevel}），findingIds: ${dlpDecision.findingIds.join(",") || "(none)"}`,
              riskLevel: dlpDecision.riskLevel === "L4" ? "critical" : (dlpDecision.riskLevel === "L3" ? "high" : "medium"),
              workspaceId: ctx.workspaceId,
              workflowRunId: resolvedWorkflowRunId,
              traceId,
              contextSnapshot: {
                taskId: resolvedTaskId,
                workflowRunId: resolvedWorkflowRunId,
                dlpStatus: dlpDecision.status,
                riskLevel: dlpDecision.riskLevel,
                findingIds: dlpDecision.findingIds,
                findingCount: dlpDecision.findingIds.length,
                contentLength: content.length,
                contentHash: simpleHash(content),
                hasSanitizedContent: !!dlpDecision.sanitizedContent,
              },
            }).catch((err) => {
              console.error("[chat/route] llm.output.dlp.violation 审计写入失败:", err);
            });

            // L4 严重泄露：额外记录 LeakIncident 级别审计（便于安全运营监控）
            if (dlpDecision.riskLevel === "L4") {
              logger.error("[chat/route] OutputDlpGate L4 严重泄露，熔断器已联动触发", {
                taskId: resolvedTaskId,
                workflowRunId: resolvedWorkflowRunId,
                traceId,
                findingCount: dlpDecision.findingIds.length,
              });
            }
          }
        } catch (dlpErr) {
          // DLP 裁决本身故障 → Fail-Closed 记录但不阻断主链路（流已完成）
          logger.error("[chat/route] OutputDlpGate 裁决异常", {
            taskId: resolvedTaskId,
            traceId,
            error: dlpErr instanceof Error ? dlpErr.message : String(dlpErr),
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

        // ─── UX-3 修复: 持久化推理轨迹 ───
        // Hermes kernel 流式中只将 trace 存在内存并推给前端；
        // 请求结束后写入库，回放/刷新时才不会出现 "Trace not found"。
        try {
          finalizeTrace(reasoningTrace);
          await saveReasoningTrace(reasoningTrace);
        } catch (tracePersistErr) {
          logger.warn("[chat/route] reasoning trace 持久化失败（不阻断响应）", {
            workspaceId: ctx.workspaceId,
            taskId: resolvedTaskId,
            traceId,
            error: tracePersistErr instanceof Error ? tracePersistErr.message : String(tracePersistErr),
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
