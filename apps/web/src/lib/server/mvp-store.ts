/**
 * MVP 内存状态 — Hermes + OpenClaw 投影专用
 *
 * 范围限定于「本地单任务 MVP」演示，遵守以下硬边界：
 *   - 单进程内存（dev 模式足够）
 *   - 不接真实 Gateway、PG、Docker、外部 HTTP/邮件/文件系统
 *   - 状态生命周期与 Next.js dev hot reload 兼容（挂 globalThis 防重载丢失）
 *
 * 此模块不在 §3.2 目录边界禁止范围：纯 MVP demo 内存状态，不与
 * Hermes Kernel 或 OpenClaw Runtime 共享任何持久层。
 */
import { randomUUID } from "node:crypto";
import type {
  ActionReceipt,
  ExecutionEvent,
  ExecutionSummary,
} from "@hermesclaw/event-contracts";

/** MVP 任务状态（演示视图模型，无替代 Hermes/OC 真相源） */
export type MvpTaskStatus = "running" | "completed" | "failed";

/** MVP 任务视图模型（前端一次拉取即可投影所有 7 项要素） */
export interface MvpTaskRecord {
  taskId: string;
  workflowRunId: string;
  traceId: string;
  workspaceId: string;
  userInputExcerpt: string;
  intent: {
    decision: "deliverable";
    actionType: string;
    riskLevel: "low" | "medium" | "high" | "critical";
    automationLevel: "L1" | "L2" | "L3" | "L4";
    requiresApproval: boolean;
    rationale: string;
  };
  startedAt: string;
  completedAt: string | null;
  status: MvpTaskStatus;
  events: ExecutionEvent[];
  receipt: ActionReceipt | null;
  summary: ExecutionSummary | null;
  failureReason: string | null;
}

interface MvpStoreState {
  tasks: Map<string, MvpTaskRecord>;
}

const STORE_KEY = "__hermesclaw_mvp_store__";

type GlobalWithStore = typeof globalThis & { [STORE_KEY]?: MvpStoreState };

function getState(): MvpStoreState {
  const g = globalThis as GlobalWithStore;
  if (!g[STORE_KEY]) {
    g[STORE_KEY] = { tasks: new Map() };
  }
  return g[STORE_KEY];
}

export function createTaskId(): string {
  return `task-${randomUUID()}`;
}

export function createWorkflowRunId(): string {
  return `run-${randomUUID()}`;
}

export function createEventId(): string {
  return `evt-${randomUUID()}`;
}

export function createReceiptId(): string {
  return `rcpt-${randomUUID()}`;
}

export function createSummaryId(): string {
  return `summ-${randomUUID()}`;
}

export function createTraceId(): string {
  return `trace-${randomUUID()}`;
}

export function saveTask(record: MvpTaskRecord): void {
  getState().tasks.set(record.taskId, record);
}

export function getTask(taskId: string): MvpTaskRecord | undefined {
  return getState().tasks.get(taskId);
}

export function appendEvent(taskId: string, event: ExecutionEvent): void {
  const rec = getState().tasks.get(taskId);
  if (!rec) return;
  rec.events.push(event);
}

export function attachReceipt(taskId: string, receipt: ActionReceipt): void {
  const rec = getState().tasks.get(taskId);
  if (!rec) return;
  rec.receipt = receipt;
}

export function finalizeTask(
  taskId: string,
  fields: Pick<MvpTaskRecord, "status" | "summary" | "completedAt" | "failureReason">,
): void {
  const rec = getState().tasks.get(taskId);
  if (!rec) return;
  rec.status = fields.status;
  rec.summary = fields.summary;
  rec.completedAt = fields.completedAt;
  rec.failureReason = fields.failureReason;
}
