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
import { callLlmJson } from "@/lib/server/llm-provider"
import { writeAuditLog } from "@/lib/server/audit"
import {
  buildClarifySystemPrompt,
  buildClarifyUserPrompt,
} from "@/lib/server/research/prompts"
import { extractStrictJson } from "@/lib/server/research/json-extractor"
import { normalizeJsonToContract } from "@/lib/server/research/normalize-llm-response"
import type { WorkspaceContext } from "@/lib/workspace"

// 路由最大执行时长（秒）。clarify 需调用 LLM 生成题面，可能触发 Provider fallback 链
// （总预算为 timeoutMs*2）。若不声明，生产平台默认超时会提前返回 HTML 错误页，
// 前端 res.json() 因此报 `Unexpected token '<'`。330s 与 deep-research 路由一致。
export const maxDuration = 330;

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
      // 按前端所选模型路由到对应 Provider（修复 MiniMax/GLM/Kimi 选型被直传 DeepSeek 导致的 400）
      const rawJson = await callLlmJson({
        systemPrompt: buildClarifySystemPrompt(),
        userPrompt: buildClarifyUserPrompt(topic, language),
        model: model ?? undefined,
        // 修复（2026-08-30）：DeepSeek 推理模型会先消耗 reasoning token，3000 偏紧，放宽到 8192
        maxTokens: 8192,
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
      // 2026-08-31 修复：透出真实错误原因（与 render-html 对齐），便于区分网络/超时/模型故障
      return errorResponse(`AI 助手调用失败：${errMsg.slice(0, 200)}`, 500)
    }
  },
  "MEMBER",
)

/**
 * 旧版剥离函数已迁移到 apps/web/src/lib/server/research/json-extractor.ts
 * 这里保留占位以防旧调用方引用（实际已切换为共享工具）
 */

