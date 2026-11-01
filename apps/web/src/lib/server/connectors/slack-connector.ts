/**
 * Slack REST 执行器（Web API）—— 对话内执行通道（2026-10-31 UIRR #031）
 *
 * Bot Token 长期有效（无刷新流）；scope 对应模板默认：chat:write + channels:read。
 * 动作：`slack.verify`（auth.test + conversations.list 只读验连）/
 *      `slack.send`（chat.postMessage，channel 支持传 ID 或 #频道名自动解析）。
 * 凭据：ConnectorSetup 加密 accessToken（OAuth 回调写入）。
 * Slack API 返回 { ok: false, error } 形态（HTTP 200 也可能是业务错误），统一映射。
 */
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { storeReceipt } from "@/lib/server/receipt-store";
import { writeAuditLog } from "@/lib/server/audit";
import { decryptCredential } from "@/lib/server/crypto";
import { logger } from "@/lib/logger";
import { AuditAction, ACTION_RECEIPT_VERSION } from "@orrix/agent-os/event-contracts";
import type { ConnectorLease } from "@orrix/agent-os/event-contracts";

const SLACK_API_BASE = "https://slack.com/api";
const SLACK_TIMEOUT_MS = 15_000;

async function decryptOrEmpty(encrypted: string | undefined): Promise<string> {
  if (!encrypted) return "";
  try {
    return await decryptCredential(encrypted);
  } catch {
    return "";
  }
}

export async function loadSlackAuth(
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
      accessToken =
        (await decryptOrEmpty(creds.accessToken)) || (await decryptOrEmpty(creds.botToken));
    } catch {
      /* 走可读错误 */
    }
  }
  if (!accessToken) {
    throw new Error("尚未完成 Slack 授权：请在连接器页点「跳转授权」一键完成");
  }
  return accessToken;
}

/** Slack Web API 调用（Bearer），统一处理 { ok:false } 业务错误 */
async function slackApiFetch(
  method: "GET" | "POST",
  api: string,
  auth: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const url = api.startsWith("http") ? api : `${SLACK_API_BASE}/${api}`;
  const resp = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${auth}`,
      ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });
  const raw = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    throw new Error(`Slack API HTTP ${resp.status}: ${JSON.stringify(raw).slice(0, 200)}`);
  }
  if (raw.ok !== true) {
    const code = String(raw.error ?? "unknown_error");
    if (code === "token_expired" || code === "invalid_auth" || code === "account_inactive") {
      throw new Error(`Slack Token 无效或已失效，请回到连接器页重新完成授权（${code}）`);
    }
    if (code === "channel_not_found") throw new Error("Slack 频道不存在：请确认频道 ID/名称（机器人需已加入该频道）");
    if (code === "not_in_channel" || code === "is_archived") {
      throw new Error(`Slack 无法投递到该频道（${code}）：请把机器人加入频道后再试`);
    }
    if (code === "missing_scope" || code === "invalid_scope") {
      throw new Error(`Slack scope 不足（${String(raw.needed ?? code)}）：请确认授权含 chat:write 与 channels:read`);
    }
    throw new Error(`Slack API 错误: ${code}`);
  }
  return raw;
}

// ============================================================
// 动作 1：slack.verify（只读验连）
// ============================================================

export interface SlackCommonInput {
  workspaceId: string;
  connectorId: string;
  lease?: ConnectorLease;
  idempotencyKey?: string;
  workflowRunId?: string;
  traceId?: string;
}

export interface SlackVerifyResult {
  team: string;
  user: string;
  channels: Array<{ id: string; name: string }>;
}

/** POST /auth.test + GET conversations.list（只读验连） */
export async function verifySlackConnection(input: SlackCommonInput): Promise<SlackVerifyResult> {
  const auth = await loadSlackAuth(input.workspaceId, input.connectorId);
  try {
    const authTest = await slackApiFetch("POST", "auth.test", auth, {});
    const convs = await slackApiFetch(
      "POST",
      "conversations.list?limit=5",
      auth,
      {},
    ).catch(() => ({}) as Record<string, unknown>);
    const channels = ((convs.channels as Array<Record<string, unknown>> | undefined) ?? [])
      .map((c) => ({ id: String(c.id ?? ""), name: String(c.name ?? "") }))
      .filter((c) => c.id.length > 0)
      .slice(0, 5);
    const result: SlackVerifyResult = {
      team: String(authTest.team ?? ""),
      user: String(authTest.user ?? ""),
      channels,
    };
    await storeActionReceipt({
      ...input,
      outcome: "success",
      response: { team: result.team, channelCount: channels.length },
      compensationStrategy: "Read-only Slack verification. No compensation required (read-only).",
    });
    return result;
  } catch (err) {
    await storeActionReceipt({
      ...input,
      outcome: "failure",
      errorCode: "SLACK_VERIFY_FAILED",
      failureReason: err instanceof Error ? err.message : String(err),
      compensationStrategy: "Read-only Slack verification failed. No compensation required.",
    });
    throw err;
  }
}

// ============================================================
// 动作 2：slack.send（L3 写操作，审批/租约由调用方完成）
// ============================================================

export interface SlackSendInput extends SlackCommonInput {
  /** 频道 ID（C 开头）或 #频道名（自动解析） */
  channel: string;
  text: string;
  actor?: string;
}

export interface SlackSendResult {
  receiptId: string;
  channel: string;
  messageId?: string;
  latencyMs: number;
}

/** 频道名（#xxx 或非 C/U/D 开头）→ conversations.list 解析为 ID */
async function resolveChannelId(auth: string, channel: string): Promise<string> {
  const trimmed = channel.trim();
  if (/^[CGDUW][A-Z0-9]{8,}$/i.test(trimmed)) return trimmed;
  const name = trimmed.replace(/^#/, "").toLowerCase();
  const convs = await slackApiFetch("POST", "conversations.list?limit=200", auth, {});
  const channels = (convs.channels as Array<Record<string, unknown>> | undefined) ?? [];
  const hit = channels.find((c) => String(c.name ?? "").toLowerCase() === name);
  if (!hit?.id) throw new Error(`Slack 频道「${channel}」未找到：请确认机器人已加入且频道名正确`);
  return String(hit.id);
}

/** POST /chat.postMessage */
export async function sendSlackMessage(input: SlackSendInput): Promise<SlackSendResult> {
  const startedAt = Date.now();
  if (!input.channel?.trim()) throw new Error("slack.send 缺少 params.channel（频道 ID 或 #频道名）");
  if (!input.text?.trim()) throw new Error("slack.send 缺少 params.text");

  const auth = await loadSlackAuth(input.workspaceId, input.connectorId);

  let raw: Record<string, unknown>;
  let channelId: string;
  try {
    // 频道解析也纳入回执保护：解析失败（频道不存在等）同样落失败回执
    channelId = await resolveChannelId(auth, input.channel);
    raw = await slackApiFetch("POST", "chat.postMessage", auth, {
      channel: channelId,
      text: input.text.trim(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const receiptId = await storeActionReceipt({
      workspaceId: input.workspaceId,
      connectorId: input.connectorId,
      lease: input.lease,
      idempotencyKey: input.idempotencyKey,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      outcome: "failure",
      errorCode: "SLACK_SEND_FAILED",
      failureReason: message,
      compensationStrategy: "Message rejected by Slack before send. No external side effect.",
    });
    void writeAuditLog({
      actor: input.actor ?? "system",
      action: AuditAction.SLACK_MESSAGE_FAILED,
      targetType: "connector",
      targetId: input.connectorId,
      riskLevel: "medium",
      workspaceId: input.workspaceId,
      workflowRunId: input.workflowRunId,
      traceId: input.traceId,
      detail: `Slack 消息发送失败（${message.slice(0, 120)}；receipt ${receiptId}）`,
      contextSnapshot: { action: "slack.send", channelInput: input.channel },
    }).catch(() => {});
    throw err;
  }
  const messageId = String(raw.ts ?? "");
  const receiptId = await storeActionReceipt({
    workspaceId: input.workspaceId,
    connectorId: input.connectorId,
    lease: input.lease,
    idempotencyKey: input.idempotencyKey,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    outcome: "success",
    // 隐私口径：不落消息正文
    response: { channel: channelId, messageCount: 1, messageId },
    compensationStrategy:
      "Slack message once delivered cannot be recalled. Failures before delivery have no side effect.",
  });
  void writeAuditLog({
    actor: input.actor ?? "system",
    action: AuditAction.SLACK_MESSAGE_SENT,
    targetType: "connector",
    targetId: input.connectorId,
    riskLevel: "medium",
    workspaceId: input.workspaceId,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    detail: `Slack 消息发送成功（频道 ${channelId}；receipt ${receiptId}）`,
    contextSnapshot: { action: "slack.send", channelId, messageId },
  }).catch(() => {});
  return { receiptId, channel: channelId, messageId, latencyMs: Date.now() - startedAt };
}

interface SlackReceiptInput extends SlackCommonInput {
  outcome: "success" | "failure";
  response?: Record<string, unknown>;
  errorCode?: string;
  failureReason?: string;
  compensationStrategy: string;
}

async function storeActionReceipt(input: SlackReceiptInput): Promise<string> {
  const receiptId = `rcpt-slack-${crypto.randomUUID()}`;
  try {
    await storeReceipt({
      receiptId,
      taskId: input.lease?.taskId ?? `task-slack-${crypto.randomUUID()}`,
      workflowRunId: input.workflowRunId ?? `run-slack-${Date.now()}`,
      connectorId: input.connectorId,
      idempotencyKey: input.idempotencyKey ?? `idem-slack-${crypto.randomUUID()}`,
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
    logger.warn("[slack-connector] ActionReceipt 存库失败", {
      connectorId: input.connectorId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return receiptId;
}
