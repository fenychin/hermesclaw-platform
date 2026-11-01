/**
 * Notion REST 执行器（Notion API）—— 对话内执行通道（2026-10-31 UIRR #031）
 *
 * Integration Token 长期有效（无刷新流）；scope 由 OAuth 面板勾选决定。
 * 动作：`notion.search`（POST /v1/search，只读验连 + 轻量检索）。
 * 凭据：ConnectorSetup 加密 accessToken（OAuth 回调写入）。
 * 注意：Notion API 要求 Notion-Version 头（固定 2022-06-28）。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";

const NOTION_API_BASE = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const NOTION_TIMEOUT_MS = 15_000;

async function decryptOrEmpty(encrypted: string | undefined): Promise<string> {
  if (!encrypted) return "";
  try {
    return await decryptCredential(encrypted);
  } catch {
    return "";
  }
}

export async function loadNotionAuth(
  workspaceId: string,
  connectorId: string,
): Promise<string> {
  const setup = await prisma.connectorSetup.findUnique({
    where: { workspaceId_connectorId: { workspaceId, connectorId } },
    select: { encryptedCredentials: true },
  });
  let accessToken = "";
  if (setup?.encryptedCredentials) {
    try {
      const creds = JSON.parse(setup.encryptedCredentials) as Record<string, string>;
      accessToken = await decryptOrEmpty(creds.accessToken);
    } catch {
      /* 走可读错误 */
    }
  }
  if (!accessToken) {
    throw new Error("尚未完成 Notion 授权：请在连接器页点「跳转授权」一键完成");
  }
  return accessToken;
}

async function notionApiFetch(
  api: string,
  auth: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const resp = await fetch(`${NOTION_API_BASE}${api}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${auth}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : JSON.stringify({}),
    signal: AbortSignal.timeout(NOTION_TIMEOUT_MS),
  });
  const raw = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const code = String(raw.code ?? resp.status);
    if (code === "unauthorized" || code === "restricted_resource") {
      throw new Error(`Notion Token 无效或集成未连接到目标页面（${code}）：请在 Notion 中把目标页面「Connect」给本集成后重试`);
    }
    if (code === "rate_limited") throw new Error("Notion 接口限流，请稍后重试");
    throw new Error(`Notion API 错误（${code}）: ${String(raw.message ?? "").slice(0, 200)}`);
  }
  return raw;
}

export interface NotionCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface NotionSearchResult {
  resultCount: number;
  pages: Array<{ id: string; title: string; type: string }>;
  hasMore: boolean;
}

/** 从 search 结果对象中提取标题（title/rich_text 属性结构不定，宽容解析） */
function extractTitle(item: Record<string, unknown>): string {
  const props = item.properties as Record<string, unknown> | undefined;
  if (props) {
    for (const v of Object.values(props)) {
      const p = v as { type?: string; title?: Array<{ plain_text?: string }>; rich_text?: Array<{ plain_text?: string }> };
      if (p?.type === "title" && Array.isArray(p.title)) {
        return p.title.map((t) => t.plain_text ?? "").join("").trim();
      }
    }
  }
  if (Array.isArray(item.title)) {
    return (item.title as Array<{ plain_text?: string }>).map((t) => t.plain_text ?? "").join("").trim();
  }
  return "";
}

/** POST /v1/search —— 工作空间内容检索（只读验连 + 轻量检索） */
export async function searchNotion(
  input: NotionCommonInput & { query?: string },
): Promise<NotionSearchResult> {
  const auth = await loadNotionAuth(input.workspaceId, input.connectorId);
  const body: Record<string, unknown> = { page_size: 10 };
  if (input.query?.trim()) body.query = input.query.trim();

  let raw: Record<string, unknown>;
  try {
    raw = await notionApiFetch("/search", auth, body);
  } catch (err) {
    await storeActionReceipt({
      ...input,
      outcome: "failure",
      errorCode: "NOTION_SEARCH_FAILED",
      failureReason: err instanceof Error ? err.message : String(err),
      compensationStrategy: "Read-only Notion search failed. No compensation required.",
    });
    throw err;
  }
  const results = (raw.results as Array<Record<string, unknown>> | undefined) ?? [];
  const pages = results
    .map((r) => ({
      id: String(r.id ?? ""),
      title: extractTitle(r),
      type: String(r.object ?? ""),
    }))
    .filter((p) => p.id.length > 0)
    .slice(0, 10);
  const result: NotionSearchResult = {
    resultCount: pages.length,
    pages,
    hasMore: raw.has_more === true,
  };
  await storeActionReceipt({
    ...input,
    outcome: "success",
    response: { resultCount: result.resultCount, query: input.query?.slice(0, 100) ?? null },
    compensationStrategy: "Read-only Notion search. No compensation required (read-only).",
  });
  return result;
}

interface NotionReceiptInput extends NotionCommonInput {
  outcome: "success" | "failure";
  response?: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  compensationStrategy: string;
}

async function storeActionReceipt(input: NotionReceiptInput): Promise<string> {
  const receiptId = `rcpt-notion-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-notion-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-notion-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-notion-${crypto.randomUUID()}`,
      outcome: input.outcome,
      executedAt: new Date().toISOString(),
      response: input.response,
      errorCode: input.errorCode,
      failureReason: input.failureReason,
      workspaceId: input.workspaceId,
      traceId: input.traceId ?? input.lease?.traceId,
      compensationStrategy: input.compensationStrategy,
      version: ACTION_RECEIPT_VERSION,
    });
  } catch (err) {
    logger.warn("[notion-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}
