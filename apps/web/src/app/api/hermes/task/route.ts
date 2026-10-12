import { randomUUID } from "crypto";
import { rateLimit } from "@/lib/rate-limit";
import { TaskExecuteSchema, validateBody } from "@/lib/server/validators";
import { TypedTaskInputSchema } from "@orrix/agent-os/event-contracts";
import { isCriticalActionType, getCriticalActionTypes } from "@/lib/server/check-automation-gate";
import type { WorkspaceContext } from "@/lib/workspace";
import { withRBAC } from "@/lib/server/api-handler";
import { selectModel } from "@/lib/server/model-router";
import { callLlmText } from "@/lib/server/llm-provider";
import type { LlmProvider } from "@/lib/server/llm-provider";
import { loadIndustryPrompt } from "@orrix/agent-os/sdk";
import { handleQuickTask, TaskHandlerError } from "@orrix/agent-os/kernel";
import { writeAgentLog } from "@/lib/server/agent-log";
import type { AgentLogSource } from "@/lib/server/agent-log";
import { TRADE_AGENT_PROMPTS } from "@/lib/system-prompts";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
// P0-2 修复：替换 checkPolicy 降级放行 → checkAutomationGate 统一门禁 + AuditLog + 异常拒绝
import { checkAutomationGate } from "@/lib/server/guardrail";
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit";

export const runtime = "nodejs";

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  if (!rateLimit(req.headers.get("x-forwarded-for") || "unknown", 15, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });
  const p = validateBody(await req.json().catch(() => null), TaskExecuteSchema);
  if (p instanceof Response) return p;
  let pj: { _type?: string; [key: string]: unknown } | null = null;
  try { pj = JSON.parse(p.input); } catch { /* pass */ }
  const workspaceCriticalTypes = getCriticalActionTypes();
  const actionType = pj?._type;
  if (actionType && !TypedTaskInputSchema.safeParse(pj).success && isCriticalActionType(actionType, workspaceCriticalTypes))
    return Response.json({ error: "参数不符合 actionType 要求" }, { status: 400 });

  // P0-2 修复：读取真实 workspace.automationLevel，不再依赖 kernel checkPolicy 的降级放行
  const workspace = await prisma.workspace.findUnique({
    where: { id: ctx.workspaceId },
    select: { automationLevel: true },
  });
  const workspaceAutomationLevel = (workspace?.automationLevel as string) || "L2";

  const traceId = `trace-${randomUUID()}`;
  const actor = await actorFromSession();

  // P0-2 修复：critical action 必须经 checkAutomationGate 统一门禁（替代 checkPolicy 降级放行）
  if (pj?._type && isCriticalActionType(pj._type, workspaceCriticalTypes)) {
    // P1-1 安全修复（与 task-dispatch-service 对齐）：客户端在 input JSON 内嵌的 confirm 字段不再被信任——
    // 确认唯一权威通道是 ApprovalCheckpoint 审批；本端点未接入审批执行链（handleQuickTask 为纯文本生成），
    // 故 L3 critical 动作一律 fail-closed 拦截（409），并写 hermes.task.gate.blocked 审计
    const gate = await checkAutomationGate({
      automationLevel: workspaceAutomationLevel,
      riskLevel: "high",
      confirmed: false,
      actionName: `Hermes Task: ${pj._type}`,
    });
    if (!gate.ok) {
      // 拦截时写 AuditLog（不再静默降级放行）
      await writeAuditLog({
        actor,
        action: "hermes.task.gate.blocked",
        targetType: "task",
        targetId: traceId,
        detail: `Hermes Task 被 checkAutomationGate 拦截: actionType=${pj._type}, level=${gate.level ?? workspaceAutomationLevel}`,
        riskLevel: "high",
        workspaceId: ctx.workspaceId,
        traceId,
        contextSnapshot: {
          actionType: pj._type,
          automationLevel: workspaceAutomationLevel,
          gateLevel: gate.level,
        },
      }).catch((err) => {
        logger.error("[hermes/task] gate.blocked 审计写入失败", { error: err instanceof Error ? err.message : String(err) });
      });
      return gate.response;
    }
  }

  // P0-2 修复：预执行审计（critical action 才写，普通任务保持轻量）
  const isCritical = !!(pj?._type && isCriticalActionType(pj._type, workspaceCriticalTypes));
  let auditEntryId: string | null = null;
  if (isCritical) {
    const auditResult = await createAuditEntry({
      actor,
      action: "hermes.task.execute",
      targetType: "task",
      targetId: traceId,
      detail: `Hermes Task 执行: taskType=${p.taskType}, actionType=${pj?._type ?? "unknown"}`,
      riskLevel: "high",
      workspaceId: ctx.workspaceId,
      traceId,
      automationLevel: workspaceAutomationLevel as "L1" | "L2" | "L3" | "L4",
      triggeredBy: "user",
      contextSnapshot: {
        taskType: p.taskType,
        actionType: pj?._type ?? null,
        workspaceAutomationLevel,
      },
    });
    auditEntryId = auditResult.ok ? auditResult.auditId : null;
  }

  // 从上下文驱动 industryId，禁止 kernel 内硬编码。
  // 若上下文未提供，使用 default 让 handleQuickTask 自行降级。
  const industryId = ctx.industryId || "default"

  try {
    // P0-20 修复：创建真实 WorkflowRun 记录（不再用 traceId 冒充）
    const workflowRunId = `wfr-${randomUUID()}`
    await prisma.workflowRun.create({
      data: {
        runId: workflowRunId,
        workflowId: "hermes-quick-task",
        workspaceId: ctx.workspaceId,
        status: "running",
        startedAt: new Date(),
        triggerType: "manual",
        inputContext: { taskType: p.taskType, input: p.input, traceId },
      },
    }).catch((err) => {
      logger.error("[hermes/task] WorkflowRun 创建失败", { error: err instanceof Error ? err.message : String(err) })
    })
    // 写 run.started 事件
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-${randomUUID()}`,
        taskId: traceId,
        workflowRunId,
        runtimeId: "hermes-task",
        eventType: "run.started",
        status: "started",
        timestamp: new Date(),
        payload: { taskType: p.taskType, actionType: pj?._type ?? null, traceId },
        version: "1.0",
        workspaceId: ctx.workspaceId,
      },
    }).catch((err) => {
      logger.error("[hermes/task] run.started 写入失败", { error: err instanceof Error ? err.message : String(err) })
    })

    const result = await handleQuickTask(
      { taskType: p.taskType, userInput: p.input, workspaceId: ctx.workspaceId, industryId }, {
        promptMap: { ...TRADE_AGENT_PROMPTS }, loadPrompt: (id, k) => loadIndustryPrompt(id, k),
        callLlm: (o) => callLlmText({ provider: o.provider as LlmProvider, model: o.model, systemPrompt: o.systemPrompt, userPrompt: o.userPrompt, signal: o.signal }),
        writeLog: async (i) => { await writeAgentLog({ ...i, source: i.source as AgentLogSource, workspaceId: ctx.workspaceId }) },
        selectModel: (c) => selectModel({ taskType: c.taskType as "analysis", riskLevel: c.riskLevel as "low",
          estimatedTokens: c.estimatedTokens, workspaceId: c.workspaceId }),
      });

    // P0-2 修复：成功后更新审计状态 + 写 ExecutionEvent
    if (auditEntryId) {
      updateAuditEntry({
        auditId: auditEntryId,
        status: "success",
        detail: `Hermes Task 执行成功: taskType=${p.taskType}`,
        workspaceId: ctx.workspaceId,
      }).catch((err) => {
        logger.error("[hermes/task] 审计更新失败", { auditEntryId, error: err instanceof Error ? err.message : String(err) });
      });
    }
    // P0-2 修复：写 ExecutionEvent（AGENTS.md §3.2）
    prisma.executionEvent.create({
      data: {
        eventId: `evt-${randomUUID()}`,
        taskId: traceId,
        workflowRunId: workflowRunId,
        runtimeId: "hermes-task",
        eventType: "run.completed",
        status: "completed",
        timestamp: new Date(),
        payload: {
          taskType: p.taskType,
          actionType: pj?._type ?? null,
          workspaceAutomationLevel,
          traceId,
        },
        version: "1.0",
        workspaceId: ctx.workspaceId,
      },
    }).catch((err) => {
      logger.error("[hermes/task] ExecutionEvent 写入失败", { error: err instanceof Error ? err.message : String(err) });
    });

    return Response.json({ ...result, workflowRunId, traceId });
  } catch (err) {
    // P0-2 修复：失败时更新审计状态为 failed
    if (auditEntryId) {
      updateAuditEntry({
        auditId: auditEntryId,
        status: "failed",
        detail: `Hermes Task 执行失败: ${err instanceof Error ? err.message : String(err)}`,
        workspaceId: ctx.workspaceId,
      }).catch(() => {});
    }
    if (err instanceof TaskHandlerError) return Response.json({ error: err.message }, { status: err.httpStatus });
    throw err;
  }
}, "MEMBER");
