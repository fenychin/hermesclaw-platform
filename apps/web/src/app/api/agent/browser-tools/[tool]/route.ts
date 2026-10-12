/**
 * POST /api/agent/browser-tools/[tool] —— AI 浏览器工具调用端点
 *
 * Phase 4 闭环修复：让 AI / 外部 agent 真正调用 browser-handler 4 个工具。
 *
 * 三域边界：apps/web 路由薄壳。
 * - 从 url path 解析 tool = "navigate" | "screenshot" | "extract_text" | "click"
 * - 注入 BrowserHandlerDeps（由 apps/web 的 ai-bridge 提供）
 * - 调用 hermes-kernel 的 browser-handler 4 个工具
 * - 写 AuditLog（与 §8.1 一致）
 *
 * 鉴权：要求 callerId（来自 Agent 调用上下文），workspaceId 从 ctx 拿
 */

import { z } from "zod"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { writeAuditLog, actorFromSession, createAuditEntry } from "@/lib/server/audit"
import {
  browserNavigate,
  browserScreenshot,
  browserExtractText,
  browserClick,
  browserInputText,
  browserListInputs,
  browserListClickables,
  browserRunTask,
} from "@orrix/agent-os/kernel"
import { createBrowserAIDepsHandle } from "@/lib/server/browser/ai-bridge"

// 工具白名单（与 hermes-kernel handler 一致）
const TOOL_NAMES = ["navigate", "screenshot", "extract_text", "click", "input_text", "list_inputs", "list_clickables", "run_task"] as const
type ToolName = (typeof TOOL_NAMES)[number]

// 入参 schema（按 tool 不同分支校验）
const BaseInput = z.object({
  sessionId: z.string().min(1),
  /** 超时毫秒（navigate 用） */
  timeoutMs: z.number().int().positive().optional(),
  waitUntil: z.enum(["load", "domcontentloaded", "networkidle"]).optional(),
})

const NavigateInput = BaseInput.extend({
  url: z.string().min(1),
})
const ScreenshotInput = BaseInput
const ExtractTextInput = BaseInput.extend({
  maxChars: z.number().int().positive().max(50_000).optional(),
  includeHtml: z.boolean().optional(),
})
const ClickInput = BaseInput.extend({
  selector: z.string().min(1),
})
const InputTextInput = BaseInput.extend({
  selector: z.string().min(1),
  value: z.string().min(1),
})
// 2026-09-08：browserRunTask —— 多步自主任务（对话框全智能操控）
const RunTaskInput = BaseInput.extend({
  task: z.string().min(1).max(4000),
  maxSteps: z.number().int().min(1).max(50).optional(),
})

function parseTool(name: string | undefined): ToolName | null {
  if (!name) return null
  if ((TOOL_NAMES as readonly string[]).includes(name)) return name as ToolName
  return null
}

export const POST = withRBAC<{ params: Promise<{ tool: string }> }>(
  async (request: Request, ctx: WorkspaceContext, { params }) => {
    try {
      const { tool: toolRaw } = await params
      const tool = parseTool(toolRaw)
      if (!tool) {
        return errorResponse(`未知 tool: ${toolRaw}（可选: ${TOOL_NAMES.join(", ")})`, 400)
      }

      const rawBody = await request.json().catch(() => null)
      if (!rawBody) return errorResponse("请求体无效", 400)

      // 按 tool 分支校验入参
      let sessionId: string
      switch (tool) {
        case "navigate": {
          const r = NavigateInput.safeParse(rawBody)
          if (!r.success) return errorResponse(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`, 400)
          sessionId = r.data.sessionId

          const actor = await actorFromSession()
          const handle = createBrowserAIDepsHandle({
            workspaceId: ctx.workspaceId,
            // RiskLevel 跨包联合类型不兼容；将 hermes-kernel 的 RiskLevel 联合
            // 透过 ai-bridge 的适配层转 apps/web 的 AuditRiskLevel。
            // ai-bridge 用 `as never` 桥接（详见文件内注释）。
            writeAudit: async (input) => {
              await createAuditEntry({
                actor,
                action: input.action,
                targetType: input.targetType,
                targetId: input.targetId,
                detail: input.detail,
                // RiskLevel 跨包联合类型不兼容；将 hermes-kernel 的 RiskLevel 联合
                // 透过 ai-bridge 的适配层转 apps/web 的 AuditRiskLevel。
                // ai-bridge 用 `as never` 桥接（详见文件内注释）。
                riskLevel: input.riskLevel as Parameters<typeof createAuditEntry>[0]["riskLevel"],
                workspaceId: ctx.workspaceId,
                triggeredBy: "ai_agent",
              })
            },
          })
          handle.setPayload({ url: r.data.url })

          const result = await browserNavigate(handle.build(), {
            sessionId,
            url: r.data.url,
            workspaceId: ctx.workspaceId,
            timeoutMs: r.data.timeoutMs,
            waitUntil: r.data.waitUntil,
          })
          void writeAuditLog({
            actor,
            action: "browser.ai_tool.navigate",
            targetType: "browser_session",
            targetId: sessionId,
            detail: `url=${r.data.url} ok=${result.ok}`,
            riskLevel: result.ok ? "low" : "medium",
            workspaceId: ctx.workspaceId,
          }).catch(() => {})

          return result.ok
            ? successResponse(result)
            : errorResponse(result.error ?? "navigate 失败", 500)
        }
        case "screenshot": {
          const r = ScreenshotInput.safeParse(rawBody)
          if (!r.success) return errorResponse(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`, 400)
          sessionId = r.data.sessionId

          const handle = createBrowserAIDepsHandle({ workspaceId: ctx.workspaceId })
          handle.setPayload({})
          const result = await browserScreenshot(handle.build(), {
            sessionId,
            workspaceId: ctx.workspaceId,
            screenshot: null,
          })
          return result.ok
            ? successResponse(result)
            : errorResponse("screenshot 失败", 500)
        }
        case "extract_text": {
          const r = ExtractTextInput.safeParse(rawBody)
          if (!r.success) return errorResponse(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`, 400)
          sessionId = r.data.sessionId

          const handle = createBrowserAIDepsHandle({ workspaceId: ctx.workspaceId })
          handle.setPayload({ maxChars: r.data.maxChars ?? 8000 })
          const result = await browserExtractText(handle.build(), {
            sessionId,
            workspaceId: ctx.workspaceId,
            maxChars: r.data.maxChars,
            includeHtml: r.data.includeHtml,
          })
          return result.ok
            ? successResponse(result)
            : errorResponse("extract_text 失败", 500)
        }
        case "click": {
          const r = ClickInput.safeParse(rawBody)
          if (!r.success) return errorResponse(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`, 400)
          sessionId = r.data.sessionId

          const handle = createBrowserAIDepsHandle({ workspaceId: ctx.workspaceId })
          handle.setPayload({ selector: r.data.selector })
          const result = await browserClick(handle.build(), {
            sessionId,
            workspaceId: ctx.workspaceId,
            selector: r.data.selector,
            timeoutMs: r.data.timeoutMs,
          })
          return result.ok
            ? successResponse(result)
            : errorResponse(result.error ?? "click 失败", 500)
        }
        case "input_text": {
          const r = InputTextInput.safeParse(rawBody)
          if (!r.success) return errorResponse(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`, 400)
          sessionId = r.data.sessionId

          const handle = createBrowserAIDepsHandle({ workspaceId: ctx.workspaceId })
          handle.setPayload({ selector: r.data.selector, value: r.data.value })
          const result = await browserInputText(handle.build(), {
            sessionId,
            workspaceId: ctx.workspaceId,
            selector: r.data.selector,
            value: r.data.value,
            timeoutMs: r.data.timeoutMs,
          })
          return result.ok
            ? successResponse(result)
            : errorResponse(result.error ?? "input_text 失败", 500)
        }
        case "list_inputs": {
          const r = BaseInput.safeParse(rawBody)
          if (!r.success) return errorResponse(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`, 400)
          sessionId = r.data.sessionId

          const handle = createBrowserAIDepsHandle({ workspaceId: ctx.workspaceId })
          handle.setPayload({})
          const result = await browserListInputs(handle.build(), {
            sessionId,
            workspaceId: ctx.workspaceId,
          })
          return result.ok
            ? successResponse(result)
            : errorResponse(result.error ?? "list_inputs 失败", 500)
        }
        case "list_clickables": {
          const r = BaseInput.safeParse(rawBody)
          if (!r.success) return errorResponse(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`, 400)
          sessionId = r.data.sessionId

          const handle = createBrowserAIDepsHandle({ workspaceId: ctx.workspaceId })
          handle.setPayload({})
          const result = await browserListClickables(handle.build(), {
            sessionId,
            workspaceId: ctx.workspaceId,
          })
          return result.ok
            ? successResponse(result)
            : errorResponse(result.error ?? "list_clickables 失败", 500)
        }
        case "run_task": {
          // 2026-09-08：对话框全智能操控 —— 多步自主任务（browser-use 视觉决策连续执行）
          const r = RunTaskInput.safeParse(rawBody)
          if (!r.success) return errorResponse(`参数校验失败: ${r.error.issues.map((i) => i.message).join("; ")}`, 400)
          sessionId = r.data.sessionId

          const actor = await actorFromSession()
          const handle = createBrowserAIDepsHandle({
            workspaceId: ctx.workspaceId,
            writeAudit: async (input) => {
              await createAuditEntry({
                actor,
                action: input.action,
                targetType: input.targetType,
                targetId: input.targetId,
                detail: input.detail,
                riskLevel: input.riskLevel as Parameters<typeof createAuditEntry>[0]["riskLevel"],
                workspaceId: ctx.workspaceId,
                triggeredBy: "ai_agent",
              })
            },
          })
          const result = await browserRunTask(handle.build(), {
            sessionId,
            workspaceId: ctx.workspaceId,
            task: r.data.task,
            maxSteps: r.data.maxSteps,
          })
          void writeAuditLog({
            actor,
            action: "browser.ai_tool.run_task",
            targetType: "browser_session",
            targetId: sessionId,
            detail: `task=${r.data.task.slice(0, 120)} ok=${result.ok} status=${result.status ?? "?"}`,
            riskLevel: result.ok ? "high" : "medium",
            workspaceId: ctx.workspaceId,
          }).catch(() => {})
          return result.ok
            ? successResponse(result)
            : errorResponse(result.error ?? "run_task 失败", 500)
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知错误"
      logger.error("[agent/browser-tools] 调用失败", { error: message })
      return errorResponse(`AI 工具调用失败: ${message}`, 500)
    }
  },
  "MEMBER",
)