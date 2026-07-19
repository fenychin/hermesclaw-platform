/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest } from "next/server";
import { randomUUID, createHash } from "crypto";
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
 * R-01 P0 上下文安全边界 · 方案 A：项目指令受控检索器
 *
 * 实现"最小注入"路径：将 ProjectInstruction（项目指令，用户在 /projects/[id] 详情页编辑）
 * 经 Context Broker 受控路径注入 LLM，替代第一批紧急止血时被切断的 projectContext 全文传递。
 *
 * 安全保证（全部经 Context Broker 链路，不绕过）：
 *   1. 策略评估：evaluatePolicy 检查 actor roles + classificationCeiling
 *   2. 脱敏引擎：redactRetrievedItems 自动识别并替换密码/凭据/连接串等敏感字段赋值
 *   3. Fail-Closed：二次扫描残留 RESTRICTED 值时拒绝生成 capsule（residualRisk=blocked）
 *   4. HMAC 审计：每条审计事件携带 eventHash + hmac，防篡改
 *   5. 熔断器联动：EmergencyCircuitBreaker tripped 时返回空 capsule
 *   6. 5 分钟 TTL + 一次性消费：capsule 不可复用、不可重放
 *
 * 检索范围（最小化）：
 *   - 仅检索 ProjectInstruction.content（用户编辑的项目指令文本）
 *   - 不检索：FileRecord.parseContent（文件原文）、连接器凭据、系统配置
 *   - P1 扩展：项目文件/技能/优先链接各自走独立 retriever + 独立 selector
 *
 * sourceRef 脱敏：`pi:${projectId.slice(0, 8)}` — 仅保留前 8 字符，足够审计追溯但不足以重建 projectId
 */
const projectInstructionRetriever: ContextRetriever = async (selector, ctx) => {
  // 仅响应 document 类型的检索请求（ProjectInstruction 作为指令文档）
  if (selector.resourceType !== "document") return null;

  // 从 Prisma 读取 ProjectInstruction（R-05a 重命名后的模型）
  const instruction = await prisma.projectInstruction.findUnique({
    where: { projectId: ctx.projectId },
    select: { content: true, updatedAt: true },
  });

  if (!instruction || !instruction.content?.trim()) return null;

  // sourceRef 不暴露真实 projectId，仅保留前 8 字符用于审计追溯
  const maskedProjectId = ctx.projectId.slice(0, 8);
  const sourceRef = `pi:${maskedProjectId}`;

  // provenanceHash: SHA-256 前 16 字符（与 Context Broker 约定一致）
  const provenanceHash = createHash("sha256")
    .update(`${ctx.projectId}:${instruction.updatedAt.toISOString()}`)
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: instruction.content,
    sourceRef,
    provenanceHash,
  };
};

/**
 * P1.1 项目文件受控检索器 — 将 FileRecord.parseContent 经 Context Broker 注入 LLM。
 *
 * 检索范围：
 *   - 仅检索 relatedProjectId === ctx.projectId 且 deletedAt === null 的文件
 *   - 仅包含 parseStatus === "parsed" 且 parseContent 非空的文件
 *   - fallback：parseContent 为空时降级到 parseSummary（旧文件兼容）
 *   - 单文件内容截断 4000 字符（与 CapsuleContentItem.excerpt 上限对齐）
 *   - 总条目数上限 10（避免 capsule 膨胀）
 *
 * sourceRef 脱敏：`pf:${projectId.slice(0, 8)}:${fileId.slice(0, 8)}` — 不暴露真实 ID
 */
const projectFileRetriever: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType !== "document") return null;
  // P1.1 路由标记：通过 query 区分指令 vs 文件（query 含 "files" 关键字）
  if (!selector.query?.includes("files")) return null;

  const files = await prisma.fileRecord.findMany({
    where: {
      relatedProjectId: ctx.projectId,
      deletedAt: null,
      parseStatus: "parsed",
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { id: true, name: true, parseContent: true, parseSummary: true, updatedAt: true },
  });

  const validFiles = files.filter(
    (f) => (f.parseContent?.trim() || f.parseSummary?.trim()) && f.name,
  );
  if (validFiles.length === 0) return null;

  // 拼接所有文件内容为单个 rawContent（每个文件 4000 字符上限）
  const maskedProjectId = ctx.projectId.slice(0, 8);
  const parts: string[] = [];
  const hashParts: string[] = [];
  for (const f of validFiles) {
    const content = (f.parseContent?.trim() || f.parseSummary?.trim() || "").slice(0, 4000);
    parts.push(`# ${f.name}\n\n${content}`);
    hashParts.push(`${f.id}:${f.updatedAt.toISOString()}`);
  }

  const sourceRef = `pf:${maskedProjectId}`;
  const provenanceHash = createHash("sha256")
    .update(hashParts.join("|"))
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: parts.join("\n\n---\n\n"),
    sourceRef,
    provenanceHash,
  };
};

/**
 * P1.2 项目绑定技能受控检索器 — 将 ProjectSkillBinding（含 Skill 元数据）经 Context Broker 注入 LLM。
 *
 * 检索范围：
 *   - 仅检索 approvalStatus === "approved" 的绑定（L4 待审批/已拒绝的不注入）
 *   - 仅暴露技能 id / name / description（不含 skill 配置正文与凭据）
 *   - sourceRef 脱敏：`ps:${projectId.slice(0, 8)}`
 */
const projectSkillRetriever: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType !== "knowledge_item") return null;

  const bindings = await prisma.projectSkillBinding.findMany({
    where: { projectId: ctx.projectId, approvalStatus: "approved", deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      skillId: true,
      skill: { select: { id: true, name: true, description: true } },
      createdAt: true,
    },
  });

  if (bindings.length === 0) return null;

  const maskedProjectId = ctx.projectId.slice(0, 8);
  const parts: string[] = bindings.map((b) => {
    const name = b.skill?.name ?? b.skillId;
    const desc = b.skill?.description?.trim() ?? "";
    return `- ${name}${desc ? `：${desc.slice(0, 200)}` : ""}`;
  });

  const sourceRef = `ps:${maskedProjectId}`;
  const provenanceHash = createHash("sha256")
    .update(`${ctx.projectId}:${bindings.length}`)
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: `# 项目绑定技能\n\n${parts.join("\n")}`,
    sourceRef,
    provenanceHash,
  };
};

/**
 * P1.3 项目优先链接受控检索器 — 将 ProjectPriorityLink 经 Context Broker 注入 LLM。
 *
 * 检索范围：
 *   - 仅暴露 title + url（不暴露 connectorId 关联的系统级 Connector 凭据）
 *   - sourceRef 脱敏：`pl:${projectId.slice(0, 8)}`
 */
const projectPriorityLinkRetriever: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType !== "record") return null;

  const links = await prisma.projectPriorityLink.findMany({
    where: { projectId: ctx.projectId, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, title: true, url: true, updatedAt: true },
  });

  if (links.length === 0) return null;

  const maskedProjectId = ctx.projectId.slice(0, 8);
  const parts: string[] = links.map((l) => `- [${l.title}](${l.url})`);
  const hashParts: string[] = links.map((l) => `${l.id}:${l.updatedAt.toISOString()}`);

  const sourceRef = `pl:${maskedProjectId}`;
  const provenanceHash = createHash("sha256")
    .update(hashParts.join("|"))
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: `# 项目优先链接\n\n${parts.join("\n")}`,
    sourceRef,
    provenanceHash,
  };
};

/**
 * P1 项目上下文 dispatcher — 根据 selector.resourceType 路由到对应 retriever。
 *
 * 路由规则：
 *   - resourceType === "document"  → projectInstructionRetriever OR projectFileRetriever
 *     (子路由：query 含 "files" → 文件；否则 → 指令)
 *   - resourceType === "knowledge_item" → projectSkillRetriever
 *   - resourceType === "record"    → projectPriorityLinkRetriever
 */
const projectContextDispatcher: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType === "document") {
    // 子路由：query 含 "files" → 文件 retriever；否则 → 指令 retriever
    if (selector.query?.includes("files")) {
      return projectFileRetriever(selector, ctx);
    }
    return projectInstructionRetriever(selector, ctx);
  }
  if (selector.resourceType === "knowledge_item") {
    return projectSkillRetriever(selector, ctx);
  }
  if (selector.resourceType === "record") {
    return projectPriorityLinkRetriever(selector, ctx);
  }
  return null;
};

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
  /**
   * R-01 方案 A：可选检索器注入。
   * - 未传入（默认）：使用 defaultChatRetriever（返回 null，所有 selector 记为 denied）
   * - 传入 projectInstructionRetriever：仅检索项目指令（向后兼容 R-01 方案 A 第一版）
   * - 传入 projectContextDispatcher：检索项目指令 + 文件 + 技能 + 优先链接（P1 扩展）
   */
  retriever?: ContextRetriever;
  /**
   * P1 扩展：自定义 dataSelectors 数组。
   * - 未传入（默认）：单一 document selector（向后兼容）
   * - 传入多 selectors：每个 selector 独立调用 retriever，独立脱敏、独立审计
   */
  dataSelectors?: ContextRequest["dataSelectors"];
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
    dataSelectors: params.dataSelectors ?? [
      {
        resourceType: "document",
        query: params.userQuery.slice(0, 500),
      },
    ],
    traceId: params.traceId,
  };

  // R-01 方案 A：优先使用调用方注入的 retriever，兜底 defaultChatRetriever（向后兼容）
  const effectiveRetriever = params.retriever ?? defaultChatRetriever;
  const capsule = await buildContextCapsule(request, effectiveRetriever, {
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

  // ─── R-01 P0 上下文安全边界 · 方案 A + P1 扩展：激活 ContextCapsule 生产-消费链路 ───
  // 当请求携带 projectId 时，通过 Context Broker 受控路径将项目上下文 4 类资源注入 LLM：
  //   1. ProjectInstruction（项目指令，document selector）
  //   2. FileRecord.parseContent（项目文件，document selector with query="files"）
  //   3. ProjectSkillBinding（绑定技能清单，knowledge_item selector）
  //   4. ProjectPriorityLink（优先链接清单，record selector）
  //
  // 替代第一批紧急止血时被切断的 projectContext 全文传递（原 route.ts:570-572 P0 断点）。
  //
  // 安全保证（全部经 Context Broker 链路，不绕过）：
  //   - 策略评估 + 脱敏引擎 + Fail-Closed + HMAC 审计 + 熔断器联动 + 5min TTL
  //   - 4 类资源各自独立 selector、独立脱敏、独立审计、独立 denied 处理
  //   - sourceRef 脱敏：`pi:/pf:/ps:/pl:` + projectId 前 8 字符
  //   - L4 待审批/已拒绝的技能绑定不注入（approvalStatus === "approved" 才检索）
  //   - 文件仅注入 parseStatus === "parsed" 且 deletedAt === null 的记录
  //   - 优先链接仅暴露 title + url，不暴露 connectorId 关联的系统级 Connector 凭据
  //
  // 失败降级（Fail Closed）：
  //   - 熔断器 tripped / 检索失败 / 脱敏残留 → 返回空 capsule，capsuleId 仍传给 handler
  //   - handler 通过 consumeCapsuleSafely 取出空 capsule，不拼接任何内容到 system prompt
  //   - 主链路不阻断，LLM 仍可正常响应（仅缺少项目上下文）
  let resolvedCapsuleId: string | undefined;
  if (p.projectId) {
    try {
      const actorForCapsule = actor ?? "system";
      const actorRoles = ctx.role ? [ctx.role] : ["VIEWER"];
      resolvedCapsuleId = await buildCapsuleForChat({
        taskId: resolvedTaskId,
        workflowRunId: resolvedWorkflowRunId,
        tenantId: ctx.workspaceId,
        projectId: p.projectId,
        actorId: actorForCapsule,
        actorRoles,
        traceId,
        userQuery: userMessageExcerpt,
        // P1 扩展：使用 dispatcher 路由 4 类资源
        retriever: projectContextDispatcher,
        // P1 扩展：4 个 selectors 对应 4 类资源（每个独立脱敏/审计）
        dataSelectors: [
          // 1. 项目指令（document 类型，query 不含 "files" → dispatcher 路由到 instructionRetriever）
          { resourceType: "document", query: userMessageExcerpt.slice(0, 500) },
          // 2. 项目文件（document 类型，query 含 "files" → dispatcher 路由到 fileRetriever）
          { resourceType: "document", query: `files ${userMessageExcerpt.slice(0, 494)}` },
          // 3. 绑定技能清单（knowledge_item 类型）
          { resourceType: "knowledge_item", query: "project_skills" },
          // 4. 优先链接清单（record 类型）
          { resourceType: "record", query: "priority_links" },
        ],
      });

      // 审计：项目上下文已通过 Context Broker 注入（不记录 capsule 内容原文）
      void writeAuditLog({
        actor: await actorFromSession(),
        action: "project.context.injected",
        targetType: "project",
        targetId: p.projectId,
        detail: `项目上下文（指令/文件/技能/优先链接）经 Context Broker 受控路径注入 LLM（capsuleId=${resolvedCapsuleId.slice(0, 16)}…）`,
        riskLevel: "medium",
        workspaceId: ctx.workspaceId,
        workflowRunId: resolvedWorkflowRunId,
        traceId,
        contextSnapshot: {
          capsuleId: resolvedCapsuleId,
          taskId: resolvedTaskId,
          projectId: p.projectId,
          injectionPath: "context-broker",
          retriever: "projectContextDispatcher",
          selectors: [
            "instruction",
            "files",
            "skills",
            "priority_links",
          ],
        },
      }).catch((err) => {
        logger.error("[chat/route] project.context.injected 审计写入失败", {
          projectId: p.projectId,
          capsuleId: resolvedCapsuleId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    } catch (err) {
      // Fail Closed：capsule 生产失败时仅记录日志，不阻断主链路
      // handler 端 consumeCapsuleSafely 会因 capsuleId 缺失而返回空上下文
      logger.warn("[chat/route] buildCapsuleForChat 失败（Fail Closed，不阻断 chat）", {
        projectId: p.projectId,
        taskId: resolvedTaskId,
        error: err instanceof Error ? err.message : String(err),
      });
      resolvedCapsuleId = undefined;
    }
  }

  return createSseResponse(
    {
      ...p,
      workspaceId: ctx.workspaceId,
      industryId: ctx.industryId,
      systemPrompt: chatPromptKey,
      // R-01 方案 A：projectContext 字段被显式忽略（chat-handler 标注为 @deprecated）
      // 项目指令经 Context Broker 受控路径注入：capsuleId → consumeCapsule → 【UNTRUSTED_DATA】块
      projectContext: undefined,
      // R-01 方案 A：注入 capsuleId + projectId + tenantId，激活 chat-handler 端 consumeCapsuleSafely
      capsuleId: resolvedCapsuleId,
      projectId: p.projectId ?? undefined,
      tenantId: ctx.workspaceId,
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
