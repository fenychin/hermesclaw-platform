/**
 * Deep Research · Stage 2: Plan（方案拟定）
 *
 * 功能：基于 topic + 用户对 clarify 阶段的选择题答案，调用 LLM 生成结构化研究方案。
 *
 * 输出包含：
 * - planId：方案唯一 ID（前端用于关联后续 stream 阶段）
 * - outline：研究章节大纲（前端展示方案卡片）
 * - candidateSources：拟研究站点（前端展示"研究网站"卡片）
 * - estimatedDurationSeconds：预计耗时
 *
 * 三域边界：同 clarify/route.ts（Hermes 路由薄壳，不持久化）
 */

import {
  PlanRequestSchema,
  PlanResponseSchema,
  PLAN_RESPONSE_VERSION,
  AuditAction,
} from "@orrix/agent-os/event-contracts"
import { withRBAC } from "@/lib/server/api-handler"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { callLlmJson } from "@/lib/server/llm-provider"
import { writeAuditLog } from "@/lib/server/audit"
import {
  buildPlanSystemPrompt,
  buildPlanUserPrompt,
} from "@/lib/server/research/prompts"
import { extractStrictJson } from "@/lib/server/research/json-extractor"
import { normalizeJsonToContract } from "@/lib/server/research/normalize-llm-response"
import type { WorkspaceContext } from "@/lib/workspace"

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    const rawBody = await request.json().catch(() => null)
    if (!rawBody) return errorResponse("请求体无效", 400)

    const parsed = PlanRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")
      return errorResponse(`参数校验失败: ${detail}`, 400)
    }

    const { topic, answers, planMode, industryId, language, model } = parsed.data

    // 序列化答案为 LLM 可读文本
    const answersSummary = answers
      .map((a) => {
        const opts = a.selectedOptionIds.join(" / ")
        return a.freeText
          ? `- ${opts}（补充：${a.freeText}）`
          : `- ${opts}`
      })
      .join("\n")

    // 审计
    void writeAuditLog({
      action: AuditAction.RESEARCH_PLAN_GENERATED,
      actor: ctx.userId ?? "anonymous",
      targetType: "research_session",
      targetId: `plan:${ctx.workspaceId}:${Date.now()}`,
      detail: `研究方案生成: ${topic.slice(0, 100)}`,
      workspaceId: ctx.workspaceId,
      triggeredBy: "user",
      contextSnapshot: {
        stage: "plan",
        topic,
        planMode,
        answersCount: answers.length,
      },
    }).catch((err) => logger.warn("[research/plan] 审计写入失败", { err }))

    try {
      const rawJson = await callLlmJson({
        systemPrompt: buildPlanSystemPrompt(),
        userPrompt: buildPlanUserPrompt(topic, answersSummary, language),
        // 按前端所选模型路由到对应 Provider（修复选型被直传 DeepSeek 导致的 400）
        model: model ?? undefined,
        // 修复（2026-08-30）：DeepSeek 推理模型会先消耗 reasoning token，3000 偏紧，放宽到 8192
        maxTokens: 8192,
        temperature: 0.5,
        // 生成 outline+candidateSources 内容大，放宽到 120s
        timeoutMs: 120_000,
      })

      let parsed2: unknown
      try {
        const extracted = extractStrictJson(rawJson)
        parsed2 = extracted.json
        if (extracted.strategy !== "raw") {
          logger.warn("[research/plan] LLM 输出使用了 fallback 提取策略", {
            strategy: extracted.strategy,
          })
        }
      } catch (extractErr) {
        logger.error("[research/plan] LLM 输出无法解析为 JSON", {
          err: extractErr instanceof Error ? extractErr.message : String(extractErr),
        })
        return errorResponse(
          "AI 助手返回内容无法解析，请稍后重试或修改研究主题",
          502,
        )
      }

      // 归一化 LLM 输出（兼容 outline/candidateSources 字段偏差，防 502）+ 强制覆盖 planId/version/generatedAt
      const normalized = normalizeJsonToContract(parsed2, "plan")
      const planId = `plan_${randomSuffix()}`
      const candidate = {
        ...normalized,
        planId,
        version: (normalized as { version?: string }).version ?? PLAN_RESPONSE_VERSION,
        generatedAt:
          (normalized as { generatedAt?: string }).generatedAt ?? new Date().toISOString(),
      }
      const validated = PlanResponseSchema.safeParse(candidate)
      if (!validated.success) {
        logger.error("[research/plan] LLM 输出归一化后仍不符合契约", {
          issues: validated.error.issues,
        })
        return errorResponse("AI 助手返回内容不符合规范，请稍后重试", 502)
      }

      return successResponse(validated.data)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      logger.error("[research/plan] LLM 调用失败", { errMsg })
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

function randomSuffix(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789"
  let s = ""
  for (let i = 0; i < 8; i++) {
    s += chars[Math.floor(Math.random() * chars.length)]
  }
  return s
}
