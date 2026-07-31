/**
 * CaptchaHandoff Real Implementation —— 真实人工接管处理器
 *
 * P0-#3 修复：
 * - 注册到 BrowserRuntimeDeps.captchaHandoff.onHandoff
 * - 收到 L1/L2 全部失败时：
 *   1. 写 search.handoff.requested 审计日志（action + workflowRunId 顶层字段）
 *   2. 推送 ExecutionEvent（run.progress, stage=captcha-handoff-requested）
 *      —— M11.2 修正：原 tool.call.progress 不在 EventTypeSchema 合法枚举内，
 *         改用 run.progress（同样是 progress 状态信号，跨阶段可见）
 *   3. 同步生成 ApprovalCheckpoint（decision=pending, 24h 过期）
 *   4. 在 SearchTask 上写 executionStatus=handoff_pending + lastFailureReason
 *   5. 等待 10s 短窗口（前端可在此期间打开接管弹窗并 resolve）
 *   6. 超时返回 handled=false，由上层 BrowserRuntime 落 "captcha_timeout" 失败回执
 *
 * 三域边界：apps/web 集成层（不侵入 OpenClaw 与 Hermes 核心）
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { createApprovalCheckpoint } from "@/lib/server/approval"
import { emitEvent } from "@hermesclaw/openclaw-adapter"
import type { HandoffEvidence, HandoffResult } from "@hermesclaw/openclaw-adapter"
import type { SearchTaskEnvelope, SearchFailureReason } from "@hermesclaw/event-contracts"
import crypto from "crypto"
import { ApprovalTriggerReason, type RiskLevel } from "@hermesclaw/event-contracts"

/**
 * P0-C2 修复：SearchRiskLevel (L1_low/L2_medium/L3_high/L4_critical) → RiskLevel (low/medium/high/critical)
 * 去掉 L\d_ 前缀，使 SearchTaskEnvelope.riskLevel 对齐 HumanApprovalCheckpoint.riskLevel 契约类型。
 */
const SEARCH_RISK_TO_APPROVAL_RISK: Record<string, RiskLevel> = {
  L1_low: "low",
  L2_medium: "medium",
  L3_high: "high",
  L4_critical: "critical",
}

/** 人工接管短窗口：等用户在 UI 上确认或拒绝 */
// SEARCH-P2-#101：扩展到 60s（让用户在接管窗口手动完成验证）
const HANDOFF_WAIT_TIMEOUT_MS = 60_000
/** 轮询间隔：每 500ms 检查一次 ApprovalCheckpoint 决策 */
const HANDOFF_POLL_INTERVAL_MS = 500

export interface RealCaptchaHandoffDeps {
  /** 人类可读触发原因（写入 checkpoint.triggerReason） */
  describeReason(reason: SearchFailureReason): string
}

export function createRealCaptchaHandoff(deps: Partial<RealCaptchaHandoffDeps> = {}) {
  const describeReason = deps.describeReason ?? defaultDescribeReason

  return {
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
        return { handled: false, message: "SearchTask not found", failureReason: "parse_failed" }
      }

      // 2. 写二阶段审计：pending → success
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
      // 边界修复 P0-C2：集成层禁止直写 prisma.approvalCheckpoint，必须经 createApprovalCheckpoint 统一入口
      //   - 统一入口内部自动写 AuditAction.APPROVAL_REQUESTED 审计（原直写漏写）
      //   - 统一入口内置 checkpointId 幂等查重（自动生成 acp-${uuid}）
      //   - triggerReason 必须用 ApprovalTriggerReason 枚举（原自由字符串违反契约类型）
      //   - riskLevel 需从 SearchRiskLevel (L1_low..L4_critical) 映射为 RiskLevel (low..critical)
      //   - waitForHandoffDecision 按 taskId + actionSummary(startsWith "search.handoff:") 查询，不依赖 checkpointId 前缀
      const handoffReasonText = `搜索任务人工接管：${describeReason(reason)}（${evidence.url ?? "no url"}）`
      try {
        await createApprovalCheckpoint({
          workspaceId: searchTask.workspaceId,
          taskId: searchTask.taskId,
          workflowRunId: searchTask.workflowRunId ?? undefined,
          // 枚举值 manual.escalation：人工升级接管（描述性文本移至 actionSummary/inputSnapshot）
          triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
          // SearchRiskLevel → RiskLevel 映射；未知值降级为 high（保守策略）
          riskLevel: SEARCH_RISK_TO_APPROVAL_RISK[task.riskLevel] ?? "high",
          automationLevel: "L3",
          // 描述性信息合并到 actionSummary，保留可溯源性
          actionSummary: `search.handoff: ${task.target.query.slice(0, 60)} | ${handoffReasonText}`.slice(0, 200),
          inputSnapshot: {
            taskId: task.taskId,
            reason,
            handoffReasonText,
            evidence: {
              url: evidence.url,
              hasScreenshot: Boolean(evidence.screenshot),
              hasHtml: Boolean(evidence.htmlSnapshot),
            },
          },
          policySnapshotVersion: task.version,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          creator: "system",
        })
      } catch (err) {
        logger.error("[captcha-handoff] ApprovalCheckpoint 写入失败", {
          error: err instanceof Error ? err.message : String(err),
        })
      }

      // 5. 更新 SearchTask 状态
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

      // 6. 短窗口等待：用户可在 UI 上 resolve（前端 POST /api/search/handoff/[id]/resolve）
      const handled = await waitForHandoffDecision(searchTask.taskId, HANDOFF_WAIT_TIMEOUT_MS)

      if (auditEntry) {
        await updateAuditEntry({
          auditId: auditEntry.auditId,
          status: handled ? "success" : "failed",
          detail: handled ? "人工接管已 resolve" : "等待用户接管超时",
        }).catch(() => {})
      }

      if (!handled) {
        // handoff 60s 超时未响应：自动 reject 对应的 pending checkpoint，避免留下无意义的待审批
        try {
          const staleCheckpoint = await prisma.approvalCheckpoint.findFirst({
            where: {
              taskId: searchTask.taskId,
              actionSummary: { startsWith: "search.handoff:" },
              decision: "pending",
            },
            orderBy: { createdAt: "desc" },
            select: { checkpointId: true },
          })
          if (staleCheckpoint) {
            const { decideApprovalCheckpoint } = await import("@/lib/server/approval")
            await decideApprovalCheckpoint(
              staleCheckpoint.checkpointId,
              "rejected",
              "system",
              "搜索人工接管 60s 超时未响应，自动拒绝",
            )
            logger.info("[captcha-handoff] 超时后已自动 reject checkpoint", {
              checkpointId: staleCheckpoint.checkpointId,
              taskId: searchTask.taskId,
            })
          }
        } catch (err) {
          logger.warn("[captcha-handoff] 超时后自动 reject checkpoint 失败", {
            error: err instanceof Error ? err.message : String(err),
          })
        }
        return {
          handled: false,
          message: "等待用户接管超时",
          failureReason: "browser_session_lost",
        }
      }

      // 7. 用户已 resolve：返回 captured pageContent（如有）
      const captured = await loadCapturedPageContent(searchTask.taskId)

      // SEARCH-P2-#101：用户接管成功 → SearchTask 改 succeeded + SearchEvidenceRecord 注入 captured content
      if (captured) {
        try {
          await prisma.searchEvidenceRecord.upsert({
            where: { searchTaskId: searchTask.id },
            create: {
              evidencePackId: `evp-${crypto.randomUUID()}`,
              searchTaskId: searchTask.id,
              workspaceId: searchTask.workspaceId,
              workflowRunId: searchTask.workflowRunId ?? "",
              traceId: task.traceId,
              sourceUrls: JSON.stringify([captured.url || evidence.url || ""]),
              resultSnippets: JSON.stringify([
                {
                  url: captured.url || evidence.url || "",
                  title: captured.title || "Captured by human handoff",
                  snippet: captured.html.slice(0, 3000),
                },
              ]),
              generatedAt: new Date(),
              version: task.version,
            },
            update: {
              sourceUrls: JSON.stringify([captured.url || evidence.url || ""]),
              resultSnippets: JSON.stringify([
                {
                  url: captured.url || evidence.url || "",
                  title: captured.title || "Captured by human handoff",
                  snippet: captured.html.slice(0, 3000),
                },
              ]),
              generatedAt: new Date(),
              version: task.version,
            },
          })
          await prisma.searchTask.update({
            where: { id: searchTask.id },
            data: {
              executionStatus: "succeeded",
              lastFailureReason: null,
              lastErrorMessage: null,
              completedAt: new Date(),
            },
          })
        } catch (err) {
          logger.warn("[captcha-handoff] 写 captured content 回 SearchTask 失败", {
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }

      return {
        handled: true,
        pageContent: captured ?? {
          url: evidence.url ?? "",
          title: "Captured by human handoff",
          html: "<html><body>Captured</body></html>",
          statusCode: 200,
          headers: {},
        },
        message: "人工接管已处理",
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
    default:
      return reason
  }
}

/**
 * 短窗口轮询：检查 ApprovalCheckpoint 是否被用户 resolve。
 * resolve 路径：用户在前端点击"接管"按钮 → POST /api/search/handoff/[id]/resolve → 写 decision=approved。
 * 实现策略：直接轮询 DB 中与该 task 关联的最新 handoff checkpoint。
 *
 * 真实生产可替换为 Redis pub/sub 或 SSE 回调，本期保留 DB 轮询（§11 反模式规避：限流到 10s）。
 */
async function waitForHandoffDecision(taskId: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const checkpoint = await prisma.approvalCheckpoint.findFirst({
        where: {
          taskId,
          actionSummary: { startsWith: "search.handoff:" },
        },
        orderBy: { createdAt: "desc" },
        select: { decision: true },
      })
      if (checkpoint && checkpoint.decision !== "pending") {
        return checkpoint.decision === "approved"
      }
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, HANDOFF_POLL_INTERVAL_MS))
  }
  return false
}

/**
 * SEARCH-P2-#101：从 SearchActionReceipt.errorMessage 中解码用户在 resolve 端点
 *   提交的 captured content（带 __CAPTCHA_EVIDENCE__: 前缀 + base64）。
 *
 * 协议：
 *   resolve 端点把 capturedHtmlBase64 写入 SearchActionReceipt.errorMessage
 *   字段，格式：`__CAPTCHA_EVIDENCE__:<base64>`；这里解码并返回 html 字符串。
 *
 * 边界：找不到 receipt 或前缀不匹配 → 返回 null（让上层 fallback）
 */
async function loadCapturedPageContent(
  taskId: string,
): Promise<HandoffResult["pageContent"] | null> {
  try {
    // taskId 是外部 ID；Prisma 的 searchActionReceipt 用 searchTaskId（内部 id）
    const task = await prisma.searchTask.findFirst({
      where: { taskId },
      select: { id: true },
    })
    if (!task) return null

    const latestReceipt = await prisma.searchActionReceipt.findFirst({
      where: { searchTaskId: task.id },
      orderBy: { executedAt: "desc" },
      select: { errorMessage: true },
    })
    const raw = latestReceipt?.errorMessage ?? ""
    if (!raw.startsWith(CAPTCHA_EVIDENCE_PREFIX)) return null
    const b64 = raw.slice(CAPTCHA_EVIDENCE_PREFIX.length)
    let html: string
    try {
      html = Buffer.from(b64, "base64").toString("utf-8")
    } catch {
      return null
    }
    return {
      url: "",
      title: "Captured by human handoff",
      html,
      statusCode: 200,
      headers: {},
    }
  } catch {
    return null
  }
}

/**
 * SEARCH-P2-#101：resolve 端点写入 captured content 时的协议前缀。
 * 把 base64 payload 写入 SearchActionReceipt.errorMessage 字段即可。
 */
export const CAPTCHA_EVIDENCE_PREFIX = "__CAPTCHA_EVIDENCE__:"
