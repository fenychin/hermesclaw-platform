/**
 * 发布审核创建通知（M4 / Prompt 6 · 注入 6）
 *
 * 复用现有通知基建，禁止新建通知系统：
 * - 能力清单：notification-channels/store.listBindings（workspace 已连接通道清单）
 * - 投递：webhook-alarm-dispatcher.dispatchToChannels（email/webhook/feishu/wecom/openclaw 五路并行，
 *   单通道失败不影响其他通道；与 user-cron-runner 定时通知同一条链路）
 *
 * 触达策略：仅对 status=connected 的通道投递；未连接任何通道时静默跳过。
 * 审批中心站内入口（/approvals）是主路径，IM 通知为 best-effort 增强——
 * 任何异常只记 logger.warn，绝不阻塞审批点创建主流程。
 */
import { createWebhookAlarmDispatcher } from "../webhook-alarm-dispatcher"
import { listBindings } from "../notification-channels/store"
import { logger } from "../../logger"
import type { ApprovalChecklistItem } from "@orrix/agent-os/event-contracts"

export interface NotifyPublishReviewInput {
  workspaceId: string
  publishTaskId: string
  publishTaskTitle: string
  checkpointId: string
  revision: number
  requestedBy: string
  checklist: ApprovalChecklistItem[]
}

/** checklist → 一行摘要（"素材授权 ✓／品牌合规 ✓／内容完整 ✓"） */
export function formatChecklistSummary(checklist: ApprovalChecklistItem[]): string {
  if (checklist.length === 0) return "（无检查项）"
  return checklist
    .map((item) => `${item.label} ${item.status === "passed" ? "✓" : item.status === "failed" ? "✗" : "－"}`)
    .join("／")
}

/**
 * 发布审核创建后向 workspace 已连接通知渠道投递待办提醒（fire-and-forget）。
 * 返回投递结果（供测试断言）；调用方以 void 方式调用，不 await 不阻塞主流程。
 */
export async function notifyPublishReviewCreated(
  input: NotifyPublishReviewInput,
): Promise<{ skipped: boolean; delivered: number; channels: string[] }> {
  try {
    const connected = listBindings(input.workspaceId).filter((b) => b.status === "connected")
    const channels = connected.map((b) => b.type)
    if (channels.length === 0) {
      return { skipped: true, delivered: 0, channels: [] }
    }

    const title = `[内容工厂] 发布审核待处理：${input.publishTaskTitle}`
    const body = [
      `发布任务「${input.publishTaskTitle}」（${input.publishTaskId}）已提交发布审核（r${input.revision}）。`,
      `发起人：${input.requestedBy}`,
      `检查清单：${formatChecklistSummary(input.checklist)}`,
      `请前往审批中心处理：/approvals?checkpoint=${encodeURIComponent(input.checkpointId)}`,
      `审批点：${input.checkpointId}`,
    ].join("\n")

    const dispatcher = createWebhookAlarmDispatcher()
    const results = await dispatcher.dispatchToChannels(
      {
        workspaceId: input.workspaceId,
        severity: "medium",
        title,
        body,
        incidentId: input.checkpointId,
      },
      channels,
    )

    const delivered = results.filter((r) => r.delivered).length
    if (delivered === 0) {
      logger.warn("[notify-publish-review] 通知投递全部失败（不阻塞审批流程）", {
        workspaceId: input.workspaceId,
        checkpointId: input.checkpointId,
        errors: results.map((r) => `${r.channel}: ${r.error ?? "unknown"}`),
      })
    } else {
      logger.info("[notify-publish-review] 通知投递完成", {
        workspaceId: input.workspaceId,
        checkpointId: input.checkpointId,
        delivered,
        total: results.length,
      })
    }
    return { skipped: false, delivered, channels }
  } catch (err) {
    logger.warn("[notify-publish-review] 通知发送异常（不阻塞审批流程）", {
      workspaceId: input.workspaceId,
      checkpointId: input.checkpointId,
      error: err instanceof Error ? err.message : String(err),
    })
    return { skipped: false, delivered: 0, channels: [] }
  }
}
