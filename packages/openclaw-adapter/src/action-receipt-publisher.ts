/**
 * ActionReceipt Publisher —— OpenClaw → Hermes internal callback
 *
 * 域：OpenClaw Runtime Contract（动作回执发布）。
 *
 * 职责：
 * - 将 ActionReceipt 通过 HTTP POST 发送到 Hermes internal API
 * - 使用内部服务认证（Bearer INTERNAL_API_TOKEN）
 * - 成功和失败都要有可追踪结果
 *
 * 禁止：
 * - 浏览器侧调用
 * - 修改 ActionReceipt 内容
 * - raw secret / Authorization / cookie / 完整敏感响应进入 receipt payload
 */
import type { ActionReceipt } from "@hermesclaw/event-contracts"

export interface PublishReceiptResult {
  ok: boolean
  status: number
  error?: string
}

export interface PublishReceiptParams {
  /** Hermes internal API 基础 URL */
  hermesBaseUrl: string
  /** 内部服务认证 token */
  internalToken: string
  /** 要发布的回执 */
  receipt: ActionReceipt
  /** 关联的 workspaceId */
  workspaceId: string
  /** 关联的 proposalId */
  proposalId: string
}

/**
 * 发布 ActionReceipt 到 Hermes internal callback API。
 *
 * POST /api/internal/openclaw/action-receipts
 * Authorization: Bearer ${internalToken}
 */
export async function publishActionReceipt(
  params: PublishReceiptParams,
): Promise<PublishReceiptResult> {
  const { hermesBaseUrl, internalToken, receipt, workspaceId, proposalId } = params

  const url = `${hermesBaseUrl.replace(/\/$/, "")}/api/internal/openclaw/action-receipts`

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${internalToken}`,
      },
      body: JSON.stringify({
        receipt,
        workspaceId,
        proposalId,
      }),
    })

    if (!resp.ok) {
      const text = await resp.text().catch(() => "")
      return {
        ok: false,
        status: resp.status,
        error: `HTTP ${resp.status}: ${text.slice(0, 200)}`,
      }
    }

    return { ok: true, status: resp.status }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
