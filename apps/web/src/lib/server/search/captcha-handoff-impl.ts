/**
 * CaptchaHandoff Real Implementation —— 非阻塞人工接管处理器
 *
 * P2-2.1 修复(2026-07-17)：非阻塞改造
 * - 移除 60s 阻塞轮询 (waitForHandoffDecision), onHandoff 立即返回
 * - 移除 stub HTML fallback (违反"接受失败优于接受谎言"治理原则)
 * - 移除 captured content upsert (完成逻辑迁移到 resolve 端点)
 * - onHandoff 仅负责: 审计 + SSE 推送 + ApprovalCheckpoint 创建 + 状态置 handoff_pending
 * - 用户在前端 resolve 后, /api/search/handoff/[id]/resolve 承接完成逻辑:
 *   写 SearchEvidenceRecord.resultSnippets + 更新 SearchTask 为 succeeded
 *
 * 三域边界：apps/web 集成层（不侵入 OpenClaw 与 Hermes 核心）
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { emitEvent } from "@hermesclaw/openclaw-adapter"
import type { HandoffEvidence, HandoffResult } from "@hermesclaw/openclaw-adapter"
import type { SearchTaskEnvelope, SearchFailureReason } from "@hermesclaw/event-contracts"
import crypto from "crypto"

export interface RealCaptchaHandoffDeps {
  /** 人类可读触发原因（写入 checkpoint.triggerReason） */
  describeReason(reason: SearchFailureReason): string
}

export function createRealCaptchaHandoff(deps: Partial<RealCaptchaHandoffDeps> = {}) {
  const describeReason = deps.describeReason ?? defaultDescribeReason

  return {
    /**
     * P2-2.1: 非阻塞接管 — 立即返回 handled=false + failureReason=handoff_pending。
     *
     * 不再等待用户决策(原 60s 阻塞轮询已移除)。
     * 完成逻辑由 /api/search/handoff/[id]/resolve 端点承接。
     */
    async onHandoff(
      task: SearchTaskEnvelope,
      reason: SearchFailureReason,
      evidence: HandoffEvidence,
    ): Promise<HandoffResult> {
      // 1. 找到 SearchTask（根据 task.taskId / workflowRunId）
      const searchTask = await prisma.searchTask.findFirst({
        where: {
          OR: [{ taskId: task.taskId }, { workflowRunId: task.workflowRunId }],
        },
        select: { id: true, taskId: true, workspaceId: true, userId: true, workflowRunId: true },
      })

      if (!searchTask) {
        logger.warn("[captcha-handoff] 找不到对应 SearchTask，跳过审计", {
          taskId: task.taskId,
        })
        return {
          handled: false,
          message: "SearchTask not found",
          failureReason: "parse_failed",
        }
      }

      // 2. 写二阶段审计：pending → 由 resolve 端点更新为 success/failed
      const actor = (await actorFromSession().catch(() => null)) ?? "system"
      const auditEntry = await createAuditEntry({
        actor,
        action: "search.handoff.requested",
        targetType: "search_task",
        targetId: searchTask.taskId,
        detail: `引擎 L1+L2 全部失败，请求人工接管: ${describeReason(reason)}`,
        riskLevel: "high",
        workspaceId: searchTask.workspaceId,
        triggeredBy: "system",
        contextSnapshot: {
          reason,
          url: evidence.url,
          hasScreenshot: Boolean(evidence.screenshot),
          hasHtml: Boolean(evidence.htmlSnapshot),
        },
      }).catch((err) => {
        logger.error("[captcha-handoff] createAuditEntry 失败", {
          error: err instanceof Error ? err.message : String(err),
        })
        return null
      })

      // 3. 推送 ExecutionEvent（订阅 SSE 的前端可收到）
      //    P2-2.1: 这是唯一的实时通知通道, 前端应订阅 /api/openclaw/events 收到此事件后弹出接管 UI
      try {
        emitEvent({
          eventId: `evt-${crypto.randomUUID()}`,
          taskId: task.taskId,
          workflowRunId: task.workflowRunId,
          runtimeId: "openclaw-browser-runtime",
          eventType: "run.progress",
          status: "progress",
          timestamp: new Date().toISOString(),
          payload: {
            stage: "captcha-handoff-requested",
            reason,
            url: evidence.url,
            message: evidence.message,
          },
          version: "1.0.0",
        })
      } catch (err) {
        logger.warn("[captcha-handoff] emitEvent 失败（不影响主流程）", {
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 4. 同步创建 ApprovalCheckpoint（待审批），24h 过期
      const checkpointId = `cp-${crypto.randomUUID()}`
      try {
        await prisma.approvalCheckpoint.create({
          data: {
            checkpointId,
            workspaceId: searchTask.workspaceId,
            taskId: searchTask.taskId,
            workflowRunId: searchTask.workflowRunId,
            decision: "pending",
            triggerReason: `搜索任务人工接管：${describeReason(reason)}（${evidence.url ?? "no url"}）`,
            riskLevel: task.riskLevel,
            automationLevel: "L3",
            actionSummary: `search.handoff: ${task.target.query.slice(0, 60)}`,
            inputSnapshot: {
              taskId: task.taskId,
              reason,
              evidence: {
                url: evidence.url,
                hasScreenshot: Boolean(evidence.screenshot),
                hasHtml: Boolean(evidence.htmlSnapshot),
              },
            } as never,
            policySnapshotVersion: task.version,
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        })
      } catch (err) {
        logger.error("[captcha-handoff] ApprovalCheckpoint 写入失败", {
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 5. 更新 SearchTask 状态为 handoff_pending
      //    P2-2.1: 不再等待, 不再尝试加载 captured content, 不再 upsert evidence
      //    完成逻辑由 resolve 端点承接
      try {
        await prisma.searchTask.update({
          where: { id: searchTask.id },
          data: {
            executionStatus: "handoff_pending",
            lastFailureReason: reason,
            lastErrorMessage: evidence.message,
            attempts: { increment: 1 },
          },
        })
      } catch (err) {
        logger.warn("[captcha-handoff] SearchTask 状态更新失败", {
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 6. 更新审计条目为 pending 状态（由 resolve 端点最终更新为 success/failed）
      if (auditEntry) {
        await updateAuditEntry({
          auditId: auditEntry.auditId,
          status: "success",
          detail: `已置 handoff_pending, 等待用户在 resolve 端点完成接管 (checkpointId=${checkpointId})`,
        }).catch(() => {})
      }

      // 7. 立即返回 — 非阻塞
      //    executeSearchTask 据此写 failure receipt (failureReason=handoff_pending),
      //    但保留 SearchTask.executionStatus = "handoff_pending" 不被覆盖为 "failed"。
      return {
        handled: false,
        message: "已进入人工接管等待状态, 请通过 /api/search/handoff/[id]/resolve 完成",
        failureReason: "handoff_pending",
      }
    },
  }
}

function defaultDescribeReason(reason: SearchFailureReason): string {
  switch (reason) {
    case "parse_failed":
      return "anti-bot/captcha 挑战无法绕过"
    case "rate_limited":
      return "触发搜索引擎限流"
    case "authentication_failed":
      return "需要登录态 / cookie"
    case "timeout":
      return "执行超时"
    case "browser_session_lost":
      return "浏览器会话丢失"
    case "network_error":
      return "网络错误"
    case "cloudflare_challenge":
      return "Cloudflare Just a moment 挑战"
    case "captcha_required":
      return "通用验证码挑战 (reCAPTCHA/hCaptcha/Turnstile)"
    case "browser_session_failed":
      return "浏览器会话拉起失败"
    case "handoff_pending":
      return "等待人工接管"
    default:
      return reason
  }
}
