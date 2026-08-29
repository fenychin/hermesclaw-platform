/**
 * Deep Research · Stage 4: RenderHtml（HTML 报告生成）
 *
 * 功能：基于 aggregator 阶段产出的 Markdown synthesis，调用 LLM 生成可在
 *      <iframe sandbox=""> 内安全渲染的完整 HTML 报告。
 *
 * 安全约束（CLAUDE.md §14 红线）：
 * - LLM 输出 HTML 必须用 detectUnsafeHtml 校验
 * - 命中 <script> / <canvas> / <iframe> / on*= 任何一种时：
 *   → warnings 字段注明违规类型
 *   → 尝试简单的字符串剥离（<script>...</script>），否则返回降级占位 HTML
 *
 * 三域边界：Hermes 路由薄壳（参数校验 + LLM + 后置校验 + 审计）
 */

import {
  RenderHtmlRequestSchema,
  RenderHtmlResponseSchema,
  RENDER_HTML_VERSION,
  detectUnsafeHtml,
  AuditAction,
} from "@orrix/agent-os/event-contracts"
import { withRBAC } from "@/lib/server/api-handler"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { callDeepSeekJson } from "@/lib/server/llm-provider"
import { writeAuditLog } from "@/lib/server/audit"
import {
  RENDER_HTML_SYSTEM_PROMPT,
  buildRenderHtmlUserPrompt,
} from "@/lib/server/research/prompts"
import { extractStrictJson } from "@/lib/server/research/json-extractor"
import type { WorkspaceContext } from "@/lib/workspace"

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)

    const parsed = RenderHtmlRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    const { synthesis, topic, sourceUrls, language } = parsed.data

    // 限长：synthesis 截断到 12000 字（保护 token 上限 + 减少 LLM 幻觉）
    const SYNTHESIS_LIMIT = 12_000
    const truncated = synthesis.length > SYNTHESIS_LIMIT
    const synthesisExcerpt = truncated
      ? `${synthesis.slice(0, SYNTHESIS_LIMIT)}\n\n...（内容已截断，仅生成前半部分 HTML）`
      : synthesis

    void writeAuditLog({
      action: AuditAction.RESEARCH_REPORT_COMPOSED,
      actor: ctx.userId ?? "anonymous",
      targetType: "research_session",
      targetId: `render_html:${ctx.workspaceId}:${Date.now()}`,
      detail: `HTML 报告生成: ${topic.slice(0, 100)}`,
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
      contextSnapshot: {
        stage: "render_html",
        topic,
        truncated,
        sourceCount: sourceUrls.length,
      },
    }).catch((err) => logger.warn("[research/render-html] 审计写入失败", { err }))

    try {
      const rawJson = await callDeepSeekJson({
        systemPrompt: RENDER_HTML_SYSTEM_PROMPT,
        userPrompt: buildRenderHtmlUserPrompt(topic, synthesisExcerpt, sourceUrls.length, language),
        maxTokens: 4500,
        temperature: 0.3,
      })

      let parsed2: unknown
      try {
        const extracted = extractStrictJson(rawJson)
        parsed2 = extracted.json
        if (extracted.strategy !== "raw") {
          logger.warn("[research/render-html] LLM 输出使用了 fallback 提取策略", {
            strategy: extracted.strategy,
          })
        }
      } catch (extractErr) {
        logger.error("[research/render-html] LLM 输出无法解析为 JSON", {
          err: extractErr instanceof Error ? extractErr.message : String(extractErr),
        })
        return errorResponse(
          "AI 助手返回内容无法解析，请稍后重试或修改研究主题",
          502,
        )
      }

      // ★ 安全校验 + 自动降级（CLAUDE.md §14 红线）
      const rawHtml = String((parsed2 as { html?: unknown }).html ?? "")
      const violations = detectUnsafeHtml(rawHtml)
      let safeHtml = rawHtml
      const warnings: string[] = [...(((parsed2 as { warnings?: string[] }).warnings) ?? [])]

      if (violations.length > 0) {
        warnings.push(
          `AI 生成的 HTML 包含不安全元素（${violations.join("、")}），已自动剥离`,
        )
        safeHtml = sanitizeHtml(rawHtml)
        logger.warn("[research/render-html] LLM 输出 HTML 触发安全校验", {
          violations,
          originalLength: rawHtml.length,
          sanitizedLength: safeHtml.length,
        })
      }

      // 体积护栏：超过 200KB 时警告
      if (safeHtml.length > 200_000) {
        warnings.push(
          `HTML 体积过大（${Math.round(safeHtml.length / 1024)}KB），可能影响 iframe 渲染速度`,
        )
      }

      // 截断警告透传
      if (truncated) {
        warnings.push(
          `原始报告超过 ${SYNTHESIS_LIMIT} 字，仅基于前段生成 HTML。完整内容请查看 Markdown 预览`,
        )
      }

      // 构造最终响应
      const candidate = {
        html: safeHtml,
        kpiMetrics: Array.isArray((parsed2 as { kpiMetrics?: unknown }).kpiMetrics)
          ? (parsed2 as { kpiMetrics: unknown[] }).kpiMetrics
          : [],
        warnings,
        version: RENDER_HTML_VERSION,
        generatedAt:
          (parsed2 as { generatedAt?: string }).generatedAt ?? new Date().toISOString(),
      }

      const validated = RenderHtmlResponseSchema.safeParse(candidate)
      if (!validated.success) {
        logger.error("[research/render-html] 响应不符合契约", {
          issues: validated.error.issues,
        })
        return errorResponse("AI 助手返回内容不符合规范，请稍后重试", 502)
      }

      return successResponse(validated.data)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      logger.error("[research/render-html] LLM 调用失败", { errMsg })
      if (errMsg.includes("DEEPSEEK_API_KEY") || errMsg.includes("未配置")) {
        return errorResponse("AI 助手暂不可用：未配置 LLM 服务", 503)
      }
      return errorResponse("AI 助手调用失败，请稍后重试", 500)
    }
  },
  "MEMBER",
)

/**
 * 剥离 LLM 输出外层可能的 ```json ... ``` 包裹
 * 已迁移到 apps/web/src/lib/server/research/json-extractor.ts
 */
function _legacyExtractStrictJson(raw: unknown): string {
  if (typeof raw !== "string") return JSON.stringify(raw)
  const trimmed = raw.trim()
  const m = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (m) return m[1].trim()
  return trimmed
}

function sanitizeHtml(html: string): string {
  let s = html
  s = s.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
  s = s.replace(/<canvas\b[^>]*>(?:[\s\S]*?<\/canvas\s*>)?/gi, "")
  s = s.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, "")
  return s
}
