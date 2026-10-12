/**
 * Mock Publisher Connector（M4 / Prompt 6 · 模拟发布）
 *
 * - R2：模拟发布必须显式标注——回执 provider 恒为 "MockPublisher"，UI 按钮文案「模拟发布」。
 * - 三态可演示（注入 5，失败路径是验收必需）：success / failure / timeout。
 *   - success → completePublishTask（SCHEDULED → PUBLISHED，回执 receiptId/postedUrl）
 *   - failure → failPublishTask（SCHEDULED → FAILED，结构化 failureReason）
 *   - timeout → 短暂挂起后按失败落库（可经重试路径 FAILED → SCHEDULED 恢复）
 * - 提交动作与回执落库分离：提交即审计 GROWTH_PUBLISH_TASK_SUBMIT，
 *   状态流转审计由 completePublishTask / failPublishTask 各自写入。
 * - 门禁：仅 channel=mock 任务可提交（fail-closed）；READY 自动代调度（立即排期）后提交。
 * - 真实渠道连接器（tiktok/youtube 等）后续按本文件接口签名对齐扩展。
 */
import { z } from "zod"
import { AppException } from "@/lib/server/exceptions"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { recordContentFactoryAudit } from "./audit"
import {
  assertPublishApprovalApproved,
  completePublishTask,
  failPublishTask,
  getPublishTask,
  schedulePublishTask,
  type PublishTaskRow,
} from "./publish-service"

/** 模拟发布回执 provider 标识（R2：显式标注，禁止与真实渠道混淆） */
export const MOCK_PUBLISHER_PROVIDER = "MockPublisher"

export const MOCK_PUBLISH_OUTCOMES = ["success", "failure", "timeout"] as const
export type MockPublishOutcome = (typeof MOCK_PUBLISH_OUTCOMES)[number]

export const mockPublishInputSchema = z.object({
  outcome: z.enum(MOCK_PUBLISH_OUTCOMES).default("success"),
})

export type MockPublishInput = z.infer<typeof mockPublishInputSchema>

/** timeout 态演示用挂起时长（毫秒） */
const MOCK_TIMEOUT_DELAY_MS = 1500

/** 模拟发布仅开放给 channel=mock 的任务（channel=export 走导出包人工分发） */
function assertSubmittable(task: PublishTaskRow): void {
  if (task.channel !== "mock") {
    throw new AppException(
      "PUBLISH_CHANNEL_MISMATCH",
      `模拟发布仅支持 channel=mock 的任务（当前：${task.channel}），channel=export 请使用导出包分发`,
      400,
    )
  }
}

/**
 * 提交模拟发布（Mock Connector 唯一入口）。
 * 流转：READY 自动代调度 → SCHEDULED；提交审计；按 outcome 落回执（PUBLISHED / FAILED）。
 */
export async function mockPublish(
  workspaceId: string,
  publishTaskId: string,
  actorId: string,
  input: MockPublishInput,
) {
  const task = await getPublishTask(workspaceId, publishTaskId)
  assertSubmittable(task)
  await assertPublishApprovalApproved(task)

  // READY → SCHEDULED（connector 代调度：立即排期）；FAILED 需先走 retryPublishTask 唯一重试路径
  let scheduled = task
  if (task.status === "READY") {
    scheduled = await schedulePublishTask(workspaceId, task.id, actorId, new Date().toISOString())
  } else if (task.status !== "SCHEDULED") {
    throw new AppException(
      "PUBLISH_NOT_SUBMITTABLE",
      `PublishTask 当前状态 ${task.status} 不可提交模拟发布（仅 READY/SCHEDULED；FAILED 请先重试）`,
      409,
    )
  }

  // 提交动作独立审计（回执落库另行审计：PUBLISH_TASK_SUCCEED / PUBLISH_TASK_FAIL）
  await recordContentFactoryAudit({
    workspaceId,
    actorId,
    action: AuditAction.GROWTH_PUBLISH_TASK_SUBMIT,
    entityType: "publish",
    entityId: task.id,
    keyInput: { publishTaskId: task.id, outcome: input.outcome, provider: MOCK_PUBLISHER_PROVIDER },
    metadata: { provider: MOCK_PUBLISHER_PROVIDER, outcome: input.outcome, status: scheduled.status },
    detail: `模拟发布提交：provider=${MOCK_PUBLISHER_PROVIDER}，outcome=${input.outcome}（Mock 三态注入演示）`,
  })

  if (input.outcome === "success") {
    return completePublishTask(workspaceId, task.id, actorId, {
      provider: MOCK_PUBLISHER_PROVIDER,
      receiptId: `mock-${crypto.randomUUID()}`,
      status: "published",
      postedUrl: `https://mock.social/posts/${task.id}-${Date.now()}`,
      finishedAt: new Date().toISOString(),
    })
  }

  if (input.outcome === "timeout") {
    await new Promise((resolve) => setTimeout(resolve, MOCK_TIMEOUT_DELAY_MS))
    return failPublishTask(workspaceId, task.id, actorId, {
      provider: MOCK_PUBLISHER_PROVIDER,
      code: "MOCK_PUBLISH_TIMEOUT",
      message: `Mock 发布超时（${MOCK_TIMEOUT_DELAY_MS}ms 内无回执，模拟注入）`,
      receivedAt: new Date().toISOString(),
    })
  }

  return failPublishTask(workspaceId, task.id, actorId, {
    provider: MOCK_PUBLISHER_PROVIDER,
    code: "MOCK_PUBLISH_FAILED",
    message: "Mock 发布失败（模拟注入）",
    receivedAt: new Date().toISOString(),
  })
}
