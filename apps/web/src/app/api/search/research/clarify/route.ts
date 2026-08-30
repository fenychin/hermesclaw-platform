/**
 * Deep Research · Stage 1: Clarify（问题盘问）
 *
 * 功能：基于用户原始 topic，调用 LLM 生成 3-5 个澄清选择题。
 *
 * 三域边界（CLAUDE.md §3.2）：
 * - Hermes 路由薄壳：仅做参数校验 + RBAC + LLM 调用 + 审计
 * - 不持久化（用户决策 §4）：会话级内存态
 * - LLM 调用走现有 callDeepSeekJson（不新增 adapter）
 *
 * 契约层（CLAUDE.md §2.2）：
 * - 入参：ClarifyRequestSchema（@orrix/agent-os/event-contracts）
 * - 出参：ClarifyResponseSchema（同上）
 * - LLM 输出先经 ClarifyResponseSchema 校验再返回，确保字段安全
 */

import {
  ClarifyRequestSchema,
  ClarifyResponseSchema,
  CLARIFY_RESPONSE_VERSION,
  AuditAction,
} from "@orrix/agent-os/event-contracts"
import { withRBAC } from "@/lib/server/api-handler"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { callDeepSeekJson, DEEPSEEK_PRO_MODEL } from "@/lib/server/llm-provider"
import { writeAuditLog } from "@/lib/server/audit"
import {
  buildClarifySystemPrompt,
  buildClarifyUserPrompt,
} from "@/lib/server/research/prompts"
import { extractStrictJson } from "@/lib/server/research/json-extractor"
import { normalizeJsonToContract } from "@/lib/server/research/normalize-llm-response"
import type { WorkspaceContext } from "@/lib/workspace"

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)

    const parsed = ClarifyRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    const { topic, industryId, language, model } = parsed.data

    // 审计：clarify 阶段
    void writeAuditLog({
      action: AuditAction.RESEARCH_REQUESTED,
      actor: ctx.userId ?? "anonymous",
      targetType: "research_session",
      targetId: `clarify:${ctx.workspaceId}:${Date.now()}`,
      detail: `研究主题盘问: ${topic.slice(0, 100)}`,
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
      contextSnapshot: {
        stage: "clarify",
        topic,
        industryId,
      },
    }).catch((err) => logger.warn("[research/clarify] 审计写入失败（不影响主流程）", { err }))

    try {
      // 调用 DeepSeek JSON 模式
      const rawJson = await callDeepSeekJson({
        systemPrompt: buildClarifySystemPrompt(),
        userPrompt: buildClarifyUserPrompt(topic, language),
        // 遵循前端选择（model），回退到 DeepSeek V4 Pro（稳定）
        model: model ?? DEEPSEEK_PRO_MODEL,
        maxTokens: 3000,
        temperature: 0.4,
      })

      // 强健 JSON 提取：先尝试 raw，失败回退到 fenced / first（剥离 markdown 包裹 / 前缀文本）
      let parsed2: unknown
      try {
        const extracted = extractStrictJson(rawJson)
        parsed2 = extracted.json
        if (extracted.strategy !== "raw") {
          logger.warn("[research/clarify] LLM 输出使用了 fallback 提取策略", {
            strategy: extracted.strategy,
            rawPreview: extracted.rawPreview,
          })
        }
      } catch (extractErr) {
        logger.error("[research/clarify] LLM 输出无法解析为 JSON", {
          err: extractErr instanceof Error ? extractErr.message : String(extractErr),
        })
        return errorResponse(
          "AI 助手返回内容无法解析，请稍后重试或修改研究主题",
          502,
        )
      }

      // 归一化 LLM 输出（兼容 {questionId,question,optionId,text} 等别名，防 502）+ 补全 version/generatedAt
      const normalized = normalizeJsonToContract(parsed2, "clarify")
      const candidate = {
        ...normalized,
        version: (normalized as { version?: string }).version ?? CLARIFY_RESPONSE_VERSION,
        generatedAt:
          (normalized as { generatedAt?: string }).generatedAt ?? new Date().toISOString(),
      }
      const validated = ClarifyResponseSchema.safeParse(candidate)
      if (!validated.success) {
        logger.error("[research/clarify] LLM 输出归一化后仍不符合契约", {
          issues: validated.error.issues,
        })
        return errorResponse(
          "AI 助手返回内容不符合规范，请稍后重试或修改研究主题",
          502,
        )
      }

      return successResponse(validated.data)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      logger.error("[research/clarify] LLM 调用失败", { errMsg })

      if (errMsg.includes("DEEPSEEK_API_KEY") || errMsg.includes("未配置")) {
        return errorResponse("AI 助手暂不可用：未配置 LLM 服务", 503)
      }
      return errorResponse("AI 助手调用失败，请稍后重试", 500)
    }
  },
  "MEMBER",
)

/**
 * 旧版剥离函数已迁移到 apps/web/src/lib/server/research/json-extractor.ts
 * 这里保留占位以防旧调用方引用（实际已切换为共享工具）
 */

