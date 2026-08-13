/**
 * ExecutionEvent Publisher —— OpenClaw → Hermes internal callback
 *
 * 域：OpenClaw Runtime Contract（执行事件发布）。
 *
 * 职责：
 * - 将 ExecutionEvent 通过 HTTP POST 发送到 Hermes internal API
 * - 使用内部服务认证（Bearer INTERNAL_API_TOKEN）
 * - 不是浏览器公开 API，仅服务到服务调用
 *
 * 禁止：
 * - 浏览器侧调用
 * - 修改 ExecutionEvent 内容
 * - 跳过认证
 */
import type { ExecutionEvent } from "@hermesclaw/event-contracts"

export interface PublishEventResult {
  ok: boolean
  status: number
  error?: string
}

export interface PublishEventParams {
  /** Hermes internal API 基础 URL */
  hermesBaseUrl: string
  /** 内部服务认证 token */
  internalToken: string
  /** 要发布的事件 */
  event: ExecutionEvent
  /** 关联的 workspaceId */
  workspaceId: string
  /** 关联的 proposalId */
  proposalId: string
}

/**
 * 发布 ExecutionEvent 到 Hermes internal callback API。
 *
 * POST /api/internal/openclaw/execution-events
 * Authorization: Bearer ${internalToken}
 */
export async function publishExecutionEvent(
  params: PublishEventParams,
): Promise<PublishEventResult> {
  const { hermesBaseUrl, internalToken, event, workspaceId, proposalId } = params

  const url = `${hermesBaseUrl.replace(/\/$/, "")}/api/internal/openclaw/execution-events`

  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${internalToken}`,
      },
      body: JSON.stringify({
        event,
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
