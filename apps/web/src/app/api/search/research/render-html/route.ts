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
import { createHash } from "node:crypto"
import { withRBAC } from "@/lib/server/api-handler"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { logger } from "@/lib/logger"
import { callLlmJson, isProviderAvailable } from "@/lib/server/llm-provider"
import { RENDER_HTML_MODEL_ID } from "@/config/models"
import { writeAuditLog } from "@/lib/server/audit"
import { prisma } from "@/lib/prisma"
import {
  RENDER_HTML_SYSTEM_PROMPT,
  buildRenderHtmlUserPrompt,
} from "@/lib/server/research/prompts"
import { extractStrictJson } from "@/lib/server/research/json-extractor"
import { normalizeJsonToContract } from "@/lib/server/research/normalize-llm-response"
import type { WorkspaceContext } from "@/lib/workspace"

/**
 * 确定性 HTML 渲染缓存（2026-08-31 待办 B，DB 持久化）
 *
 * 背景：从「报告折叠卡片」/【最近】恢复时，若没有任何持久化载体，PreviewStage 会用相同的
 * synthesis 再次调用 render-html → 重新消耗 LLM token 生成一份一模一样的 HTML。
 * 修复：渲染结果对相同输入是确定性的，故以「workspaceId + 合成报告 + 语言 + 渲染模型」
 * 作 key 持久化到 DB（ResearchRenderCache 表），恢复时命中缓存直接返回，前端
 * buildHtmlFromSections 立即重建 HTML，零 token 消耗，且跨进程/重启/多实例保持一致。
 *
 * 说明：DB 缓存为主通道，可安全处理并发（upsert + unique 约束）。
 *
 * TTL（2026-08-31）：缓存携带 expiresAt，惰性过期（读取时 expiresAt <= now 视为 miss）+
 * cron /api/cron/prune-render-cache 定期物理清理。TTL 默认 30 天——HTML 结构化数据是确定性
 * 复用，不敏感，保留窗口可放宽；若需缩短可在 env RENDER_HTML_CACHE_TTL_DAYS 覆盖。
 */
/** 缓存 TTL（单位：天）。生产可用 env RENDER_HTML_CACHE_TTL_DAYS 覆盖。 */
const RENDER_HTML_CACHE_TTL_DAYS = Number(process.env.RENDER_HTML_CACHE_TTL_DAYS) || 30
const RENDER_HTML_CACHE_TTL_MS = RENDER_HTML_CACHE_TTL_DAYS * 86_400_000

function renderHtmlCacheKey(
  workspaceId: string,
  synthesis: string,
  language: string | undefined,
  model: string | undefined,
): string {
  const canonical = JSON.stringify({
    w: workspaceId,
    s: synthesis,
    l: language ?? "",
    m: model ?? "",
  })
  return createHash("sha256").update(canonical).digest("hex")
}

/**
 * 从 DB 读取渲染缓存。命中返回已验证的 RenderHtmlResponse；未命中返回 null。
 * workspaceId 过滤确保跨租户无法读取他人缓存。
 * TTL 惰性过期：只查 expiresAt > now 的行，已过期行视为 miss（后续由 cron 物理清理）。
 */
async function renderHtmlCacheGet(
  workspaceId: string,
  cacheKey: string,
  topic: string,
): Promise<unknown | null> {
  try {
    const now = new Date()
    const row = await prisma.researchRenderCache.findFirst({
      where: { workspaceId, cacheKey, expiresAt: { gt: now } },
    })
    if (!row) return null
    // 命中即累加计数（不阻断响应，失败忽略）
    void prisma.researchRenderCache
      .update({
        where: { id: row.id },
        data: { hitCount: { increment: 1 } },
      })
      .catch((err) => logger.warn("[research/render-html] 缓存命中计数失败", { err }))
    logger.info("[research/render-html] 命中 DB 渲染缓存，跳过 LLM", { topic })
    return row.body as unknown
  } catch (err) {
    // 缓存读失败不应阻断 HTML 生成，降级为重新生成（仍走 LLM）
    logger.warn("[research/render-html] DB 缓存读取失败，降级为重新生成", {
      err: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

/**
 * 写入渲染缓存。upsert：存在则更新，不存在则插入。失败不阻断主响应。
 * TTL：创建/更新时均刷新 expiresAt（滑动窗口），保证常被访问的报告持续可命中。
 */
async function renderHtmlCacheSet(
  workspaceId: string,
  cacheKey: string,
  topic: string,
  value: unknown,
): Promise<void> {
  try {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + RENDER_HTML_CACHE_TTL_MS)
    await prisma.researchRenderCache.upsert({
      where: { cacheKey },
      create: {
        cacheKey,
        workspaceId,
        topic: topic.slice(0, 200),
        body: value as object,
        expiresAt,
      },
      update: { topic: topic.slice(0, 200), body: value as object, expiresAt, updatedAt: now },
    })
  } catch (err) {
    logger.warn("[research/render-html] DB 缓存写入失败（不影响本次响应）", {
      err: err instanceof Error ? err.message : String(err),
    })
  }
}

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

    const { synthesis, topic, sourceUrls, language, model } = parsed.data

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

    // 2026-08-31 修复（非推理渲染模型）：DeepSeek 为推理模型，render-html 的长 JSON 输出
    // 会被 reasoning_content 抢占 max_tokens，导致 finish_reason=length、输出截断（只出一个页面）。
    // 统一切到非推理模型 GLM-5.3-Flash（zai，走 OpenAI 兼容路径，无推理 token 抢占）；
    // 仅当 zai 未配置时回退到前端所选模型，避免硬失败。
    let renderModel = model ?? undefined
    if (isProviderAvailable("zai")) {
      renderModel = RENDER_HTML_MODEL_ID
    } else if (renderModel) {
      logger.warn(
        "[research/render-html] zai(GLM) 未配置，回退到前端所选模型渲染 HTML（仍可能是推理模型）",
      )
    }

    // 待办 B（2026-08-31）：确定性渲染缓存。key 用「workspaceId + synthesis + 语言 + 渲染模型」。
    // 不用 sourceUrls 作 key——首次生成时 PreviewStage 聚合的是 foundSources ∪ stream.sources，
    // 而从【最近】恢复时只有 stream.sources（foundSources 为空），集合不一致会导致缓存 miss。
    // 而 synthesis 已内嵌"## 参考来源"列表，首轮与恢复用的是同一份 markdownSynthesis，天然一致。
    const cacheKey = renderHtmlCacheKey(
      ctx.workspaceId ?? "",
      synthesis,
      language,
      renderModel,
    )
    const cached = await renderHtmlCacheGet(ctx.workspaceId ?? "", cacheKey, topic)
    if (cached !== null) {
      return successResponse(cached)
    }

    try {
      const rawJson = await callLlmJson({
        systemPrompt: RENDER_HTML_SYSTEM_PROMPT,
        userPrompt: buildRenderHtmlUserPrompt(topic, synthesisExcerpt, sourceUrls.length, language),
        // 按前端所选模型路由到对应 Provider（修复选型被直传 DeepSeek 导致的 400）
        model: renderModel,
        // 结构化数据（kpiMetrics + sections）——但含 5 Tab + 柱状图 + 表格，输出量不小；
        // 大模型生成偶发 >90s，放宽到 150s。
        // 修复（2026-08-30）：DeepSeek 为推理模型，会先把 token 消耗在 reasoning_content，
        // 4000 token 对大 synthesis 会被推理阶段占满（finish_reason=length），导致 content 为空
        // → "AI 助手调用失败"。放宽到 8192 token 让推理+输出都留有充足预算。
        // 修复（2026-08-31）：3-5 个 Tab + barChart + 表格的 JSON 输出本身可达上万 token，
        // 8192 仍可能被推理阶段耗尽。放宽到 16384，保证推理 + 结构化输出均有余量。
        maxTokens: 16384,
        temperature: 0.3,
        timeoutMs: 150_000,
        // 2026-08-31 阶段感知回退：HTML 渲染需要非推理模型承接结构化长输出，
        // 回退候选排除 minimax/deepseek（reasoning_content 抢占 token 必然截断）
        stage: "html",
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

      // 归一化 LLM 输出（清洗 kpiMetrics / sections 结构化数据）+ 补全 version/generatedAt
      const normalized = normalizeJsonToContract(parsed2, "renderHtml")
      const warnings: string[] = [...(((parsed2 as { warnings?: string[] }).warnings) ?? [])]
      // 截断警告透传（保留）
      if (truncated) {
        warnings.push(
          `原始报告超过 ${SYNTHESIS_LIMIT} 字，仅基于前段生成结构化数据。完整内容请查看 Markdown 预览`,
        )
      }

      const candidate = {
        topic,
        kpiMetrics: Array.isArray((normalized as { kpiMetrics?: unknown }).kpiMetrics)
          ? (normalized as { kpiMetrics: unknown[] }).kpiMetrics
          : [],
        sections: Array.isArray((normalized as { sections?: unknown }).sections)
          ? (normalized as { sections: unknown[] }).sections
          : [],
        warnings,
        ...((normalized as { footnote?: string }).footnote
          ? { footnote: (normalized as { footnote: string }).footnote }
          : {}),
        version: RENDER_HTML_VERSION,
        generatedAt:
          (normalized as { generatedAt?: string }).generatedAt ?? new Date().toISOString(),
      }

      const validated = RenderHtmlResponseSchema.safeParse(candidate)
      if (!validated.success) {
        logger.error("[research/render-html] 响应不符合契约", {
          issues: validated.error.issues,
        })
        return errorResponse("AI 助手返回内容不符合规范，请稍后重试", 502)
      }

      // 待办 B：生成成功即写入 DB 缓存，供后续「从【最近】恢复」复用，避免重复消耗 LLM token。
      await renderHtmlCacheSet(ctx.workspaceId ?? "", cacheKey, topic, validated.data)
      return successResponse(validated.data)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      // LLM 调用失败时不写缓存，避免把失败结果缓存住导致后续恢复一直失败。
      if (errMsg.includes("DEEPSEEK_API_KEY") || errMsg.includes("未配置")) {
        return errorResponse("AI 助手暂不可用：未配置 LLM 服务", 503)
      }
      // 修复（2026-08-31）：透出真实错误原因，便于用户/开发者定位
      // （如 "DeepSeek 输出超长"、"Moonshot 请求失败 (400)"、超时等），
      // 而不是一概显示"AI 助手调用失败，请稍后重试"。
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

function sanitizeHtml(html: string): string {
  let s = html
  s = s.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
  s = s.replace(/<canvas\b[^>]*>(?:[\s\S]*?<\/canvas\s*>)?/gi, "")
  s = s.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, "")
  return s
}
