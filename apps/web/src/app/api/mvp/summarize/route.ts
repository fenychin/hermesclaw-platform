/**
 * POST /api/mvp/summarize
 *
 * MVP 主入口：
 *   - Hermes 生成 TaskEnvelope + WorkflowRun
 *   - 同步驱动本地 OpenClaw text-analysis executor
 *   - 同步写入 ExecutionEvent 流（4 事件链）+ ActionReceipt + ExecutionSummary
 *   - 写入 AuditLog（含 traceId）
 *   - 失败路径返回 failureReason，前端继续走 /events:/summary 仍可正常查
 *
 * 硬边界（与 CLAUDE.md §5.2 对齐）：
 *   - 前端只读取 projection，不直接执行
 *   - OpenClaw 仅本地执行；executionMode=local 强写入 logs
 *   - 不接真实 Gateway / PG / Docker / HTTP / SMTP / 文件系统
 *   - 审批状态默认 not_required；不扩展审批引擎
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import {
  ActionReceiptSchema,
  ExecutionEventSchema,
  ExecutionSummarySchema,
  TaskEnvelopeSchema,
  type ActionReceipt,
  type ExecutionEvent,
  type ExecutionSummary,
  type TaskEnvelope,
} from "@hermesclaw/event-contracts";
import {
  ACTION_RECEIPT_VERSION,
  EXECUTION_EVENT_VERSION,
  EXECUTION_SUMMARY_VERSION,
  TASK_ENVELOPE_VERSION,
} from "@hermesclaw/event-contracts";
import { textAnalysisLocalExecutor, TEXT_ANALYSIS_EXECUTION_MODE } from "@hermesclaw/openclaw-adapter";
import { buildWorkspaceContext } from "@/lib/workspace";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";
import {
  appendEvent,
  attachReceipt,
  createEventId,
  createReceiptId,
  createSummaryId,
  createTaskId,
  createTraceId,
  createWorkflowRunId,
  finalizeTask,
  saveTask,
  type MvpTaskRecord,
} from "@/lib/server/mvp-store";

export const runtime = "nodejs";

const RequestBodySchema = z.object({
  text: z.string().min(1, "text 不能为空"),
  maxPoints: z.number().int().min(1).max(10).optional(),
});

/**
 * Hermes 端：意图分类。
 * MVP 范围内：所有输入一律判为 deliverable 任务，固定 actionType=text.summarize，
 * riskLevel=low, automationLevel=L2, requiresApproval=false。
 */
function classifyIntent(): MvpTaskRecord["intent"] {
  return {
    decision: "deliverable",
    actionType: "text.summarize",
    riskLevel: "low",
    automationLevel: "L2",
    requiresApproval: false,
    rationale: "MVP 固定策略：用户主动提交了纯文本要点总结请求，自动放行（L2/low）。",
  };
}

/**
 * 构造 TaskEnvelope（Hermes 真相源），并经 TaskEnvelopeSchema 校验。
 */
function buildEnvelope(params: {
  taskId: string;
  workflowRunId: string;
  workspaceId: string;
  industryId: string;
  intent: MvpTaskRecord["intent"];
  input: { text: string; maxPoints?: number };
}): TaskEnvelope {
  return TaskEnvelopeSchema.parse({
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    workspaceId: params.workspaceId,
    industryId: params.industryId,
    agentId: "mvp-text-summarizer",
    actionType: params.intent.actionType,
    input: params.input,
    automationLevel: params.intent.automationLevel,
    riskLevel: params.intent.riskLevel,
    idempotencyKey: `idem-${params.taskId}`,
    callbackTarget: "mvp-local-callback",
    policySnapshotVersion: "1.0.0",
    version: TASK_ENVELOPE_VERSION,
  });
}

/**
 * 构造单条 ExecutionEvent（经 schema 校验）。
 */
function makeEvent(params: {
  taskId: string;
  workflowRunId: string;
  eventType: ExecutionEvent["eventType"];
  status: ExecutionEvent["status"];
  payload: Record<string, unknown>;
}): ExecutionEvent {
  return ExecutionEventSchema.parse({
    eventId: createEventId(),
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    runtimeId: "openclaw-runtime-local",
    eventType: params.eventType,
    status: params.status,
    timestamp: new Date().toISOString(),
    payload: params.payload,
    version: EXECUTION_EVENT_VERSION,
  });
}

/**
 * 构造 ActionReceipt（经 schema 校验），固定执行模式为 local。
 */
function makeReceipt(params: {
  taskId: string;
  workflowRunId: string;
  envelope: TaskEnvelope;
  outcome: "success" | "failure";
  outputs: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  durationMs: number;
}): ActionReceipt {
  const receipt: ActionReceipt = ActionReceiptSchema.parse({
    receiptId: createReceiptId(),
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    connectorId: "local-text-analysis",
    idempotencyKey: params.envelope.idempotencyKey,
    outcome: params.outcome,
    executedAt: new Date().toISOString(),
    response: {
      executionMode: TEXT_ANALYSIS_EXECUTION_MODE,
      ...params.outputs,
    },
    errorCode: params.errorCode,
    failureReason: params.failureReason,
    durationMs: params.durationMs,
    version: ACTION_RECEIPT_VERSION,
  });
  return receipt;
}

/**
 * 构造 ExecutionSummary（最终汇总裁定）。
 */
function makeSummary(params: {
  taskId: string;
  workflowRunId: string;
  finalStatus: ExecutionSummary["finalStatus"];
  startedAt: Date;
  completedAt: Date;
  eventCount: number;
  receiptHashes: string[];
  error?: string;
}): ExecutionSummary {
  return ExecutionSummarySchema.parse({
    summaryId: createSummaryId(),
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    finalStatus: params.finalStatus,
    startedAt: params.startedAt.toISOString(),
    completedAt: params.completedAt.toISOString(),
    eventCount: params.eventCount,
    receiptHashes: params.receiptHashes,
    error: params.error,
    version: EXECUTION_SUMMARY_VERSION,
  });
}

export async function POST(req: NextRequest) {
  const ctx = await buildWorkspaceContext(req);
  const traceId = createTraceId();
  const actor = await actorFromSession();

  const body = await req.json().catch(() => null);
  const parsed = RequestBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { ok: false, error: { message: parsed.error.issues[0]?.message ?? "请求体非法" }, traceId },
      { status: 400 },
    );
  }

  // ─── 1. Hermes：意图分类 + 创建 TaskEnvelope / WorkflowRun ───
  const intent = classifyIntent();
  const taskId = createTaskId();
  const workflowRunId = createWorkflowRunId();
  const input = { text: parsed.data.text, ...(parsed.data.maxPoints ? { maxPoints: parsed.data.maxPoints } : {}) };

  const envelope = buildEnvelope({
    taskId,
    workflowRunId,
    workspaceId: ctx.workspaceId,
    industryId: ctx.industryId ?? "default",
    intent,
    input,
  });

  const taskRecord: MvpTaskRecord = {
    taskId,
    workflowRunId,
    traceId,
    workspaceId: ctx.workspaceId,
    userInputExcerpt: parsed.data.text.slice(0, 200),
    intent,
    startedAt: new Date().toISOString(),
    completedAt: null,
    status: "running",
    events: [],
    receipt: null,
    summary: null,
    failureReason: null,
  };
  saveTask(taskRecord);

  // ─── 2. 审计（task.dispatch） ───
  writeAuditLog({
    actor: actor ?? "system",
    action: "task.dispatch",
    targetType: "task",
    targetId: taskId,
    detail: `Hermes 派发 MVP 任务：actionType=${intent.actionType}, risk=${intent.riskLevel}, automation=${intent.automationLevel}`,
    riskLevel: "low",
    workspaceId: ctx.workspaceId,
    workflowRunId,
    traceId,
    automationLevel: intent.automationLevel,
    triggeredBy: "user",
    contextSnapshot: {
      envelope: {
        taskId: envelope.taskId,
        actionType: envelope.actionType,
        industryId: envelope.industryId,
        agentId: envelope.agentId,
        inputLength: parsed.data.text.length,
      },
      intent,
      executionMode: TEXT_ANALYSIS_EXECUTION_MODE,
    },
  }).catch(() => {});

  // ─── 3. Hermes → OpenClaw：发射 run.started 事件 ───
  const runStarted = makeEvent({
    taskId,
    workflowRunId,
    eventType: "run.started",
    status: "started",
    payload: {
      runId: workflowRunId,
      workflowName: "mvp-text-summarize",
      message: "Hermes 派发至 OpenClaw 本地执行",
    },
  });
  appendEvent(taskId, runStarted);

  // ─── 4. OpenClaw：发射 tool.call.started + 同步调用本地 executor ───
  const toolStarted = makeEvent({
    taskId,
    workflowRunId,
    eventType: "tool.call.started",
    status: "started",
    payload: {
      callId: createEventId(),
      toolName: "local.text-analysis",
      parameters: { inputLength: parsed.data.text.length, maxPoints: input.maxPoints ?? 5 },
      message: "OpenClaw 调度本地 text-analysis executor",
    },
  });
  appendEvent(taskId, toolStarted);

  const executorStart = Date.now();
  let result: Awaited<ReturnType<typeof textAnalysisLocalExecutor>>;
  let outcome: "success" | "failure";
  let failureReason: string | null = null;
  try {
    result = await textAnalysisLocalExecutor(envelope);
    outcome = result.status === "succeeded" ? "success" : "failure";
    if (outcome === "failure") {
      failureReason = result.error ?? "unknown_error";
    }
  } catch (err) {
    result = {
      taskId,
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - executorStart,
      completedAt: new Date().toISOString(),
    };
    outcome = "failure";
    failureReason = result.error ?? "executor_threw";
  }
  const durationMs = result.durationMs ?? Date.now() - executorStart;

  // ─── 5. OpenClaw：发射 tool.call.completed / failed + run.completed / failed ───
  const toolFinal = makeEvent({
    taskId,
    workflowRunId,
    eventType: outcome === "success" ? "tool.call.completed" : "tool.call.failed",
    status: outcome === "success" ? "completed" : "failed",
    payload: {
      callId: toolStarted.eventId,
      toolName: "local.text-analysis",
      result: result.outputs ?? undefined,
      error: outcome === "failure" ? failureReason : undefined,
      durationMs,
    },
  });
  appendEvent(taskId, toolFinal);

  // ─── 6. OpenClaw：构造 ActionReceipt ───
  const receipt = makeReceipt({
    taskId,
    workflowRunId,
    envelope,
    outcome,
    outputs: (result.outputs ?? {}) as Record<string, unknown>,
    errorCode: outcome === "failure" ? (failureReason ?? "unknown_error") : undefined,
    failureReason: outcome === "failure" ? failureReason ?? "executer_reported_failure" : undefined,
    durationMs,
  });
  attachReceipt(taskId, receipt);

  // ─── 7. Hermes：汇总裁定 + 写 summary + 发射 run.completed/failed ───
  const completedAt = new Date();
  const startedAtDate = new Date(taskRecord.startedAt);
  const summary = makeSummary({
    taskId,
    workflowRunId,
    finalStatus: outcome === "success" ? "completed" : "failed",
    startedAt: startedAtDate,
    completedAt,
    eventCount: 3,
    receiptHashes: receipt.receiptId ? [receipt.receiptId] : [],
    error: outcome === "failure" ? failureReason ?? "未知错误" : undefined,
  });

  const runFinal = makeEvent({
    taskId,
    workflowRunId,
    eventType: outcome === "success" ? "run.completed" : "run.failed",
    status: outcome === "success" ? "completed" : "failed",
    payload: {
      runId: workflowRunId,
      workflowName: "mvp-text-summarize",
      output: result.outputs ?? undefined,
      error: outcome === "failure" ? failureReason : undefined,
      durationMs: completedAt.getTime() - startedAtDate.getTime(),
    },
  });
  appendEvent(taskId, runFinal);

  finalizeTask(taskId, {
    status: outcome === "success" ? "completed" : "failed",
    summary,
    completedAt: completedAt.toISOString(),
    failureReason,
  });

  // ─── 8. 审计（task.execute.completed / failed） ───
  writeAuditLog({
    actor: actor ?? "system",
    action: outcome === "success" ? "task.execute.completed" : "task.execute.failed",
    targetType: "task",
    targetId: taskId,
    detail:
      outcome === "success"
        ? `OpenClaw 本地执行完成：${summary.eventCount} 事件 + ${receipt.receiptId}`
        : `OpenClaw 本地执行失败：${failureReason ?? "unknown_error"}`,
    riskLevel: outcome === "success" ? "low" : "medium",
    workspaceId: ctx.workspaceId,
    workflowRunId,
    traceId,
    automationLevel: intent.automationLevel,
    triggeredBy: "user",
    contextSnapshot: {
      receiptId: receipt.receiptId,
      summaryId: summary.summaryId,
      executionMode: TEXT_ANALYSIS_EXECUTION_MODE,
      durationMs,
      failureReason,
    },
  }).catch(() => {});

  return Response.json({
    ok: true,
    taskId,
    workflowRunId,
    traceId,
    intent,
    envelope: {
      taskId: envelope.taskId,
      workflowRunId: envelope.workflowRunId,
      actionType: envelope.actionType,
      automationLevel: envelope.automationLevel,
      riskLevel: envelope.riskLevel,
      workspaceId: envelope.workspaceId,
      industryId: envelope.industryId,
      agentId: envelope.agentId,
      version: envelope.version,
    },
    outcome,
    failureReason,
    durationMs,
  });
}
