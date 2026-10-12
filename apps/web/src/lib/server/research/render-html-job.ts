/**
 * Deep Research · Stage 4: RenderHtml 异步渲染 Job（2026-09-01「Failed to fetch」根因修复）
 *
 * 根因：render-html 原为同步 HTTP 长请求——浏览器 → 129 宝塔反代 → 源站 Nginx router-3000
 * → Next.js → Z.AI，整条链路要为一个最长 150~300s 的 LLM 生成保持连接：
 * 1. 任一中间代理的读超时（Nginx proxy_read_timeout 默认 60s）掐断连接 → 浏览器 "Failed to fetch"；
 * 2. Z.AI 单次生成上万 token JSON 偶发超 150s 预算 → abort 直接抛出（超时属确定性故障，
 *    callOpenAICompatJson 不重试），而 stage:"html" 回退链排除推理模型、生产可能仅配 Z.AI
 *    → 零回退候选，150s 后整体硬失败；
 * 3. 服务端无 in-flight 去重，用户点「重试」会对同一输入并发再发起一次完整 LLM 调用（双倍烧钱）。
 *
 * 修复（底层架构）：同步长请求 → 后台 Job + 短轮询。
 * - POST /api/search/research/render-html：校验后立即返回（缓存命中 done / 否则 running + cacheKey）；
 * - GET  同路由 ?key=<cacheKey>：轮询 running / done（读 DB 缓存）/ failed / not_found；
 * - 生成在本进程后台继续（生产为 Docker 长驻 Node 进程），结果仍持久化 ResearchRenderCache，
 *   Job 注册表为进程内存（去重 + 状态），进程重启后轮询得 not_found → 客户端重新 POST 自愈；
 * - Job 内对瞬时故障（超时/5xx/网络）做一次同配置重试——后台执行下 2×180s 预算可接受，
 *   修复「超时零第二次机会」缺陷。
 *
 * 三域边界：Hermes 路由薄壳的直属服务层，不触及 OpenClaw 执行域与 Industry Pack。
 */

import { createHash } from "node:crypto"
import {
  RENDER_HTML_VERSION,
  RenderHtmlResponseSchema,
  type RenderHtmlResponse,
  type RenderHtmlStartResponse,
  type RenderHtmlPollResponse,
} from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"
import { callLlmJson, isProviderAvailable, resolveModelRouteStrict } from "@/lib/server/llm-provider"
import { RENDER_HTML_MODEL_ID } from "@/config/models"
import { prisma } from "@/lib/prisma"
import {
  RENDER_HTML_SYSTEM_PROMPT,
  buildRenderHtmlUserPrompt,
} from "@/lib/server/research/prompts"
import { extractStrictJson } from "@/lib/server/research/json-extractor"
import { normalizeJsonToContract } from "@/lib/server/research/normalize-llm-response"
import { sanitizeLlmWarnings } from "@/lib/server/research/sanitize-llm-warnings"

/** 缓存 TTL（单位：天）。生产可用 env RENDER_HTML_CACHE_TTL_DAYS 覆盖。 */
const RENDER_HTML_CACHE_TTL_DAYS = Number(process.env.RENDER_HTML_CACHE_TTL_DAYS) || 30
const RENDER_HTML_CACHE_TTL_MS = RENDER_HTML_CACHE_TTL_DAYS * 86_400_000

/**
 * 渲染 prompt 版本盐：RENDER_HTML 系统/用户 prompt（含示例与硬性规则）任何实质变更都必须
 * bump 此值并同步修改。cacheKey 若不含 prompt 版本，prompt 升级后旧缓存仍会在 TTL 窗口内
 * 命中「跳过 LLM」，用户看到的永远是旧 prompt 生成的报告
 * （2026-09-02 第五轮「四轮优化零改善」第一根因，测试已锁定该缺陷不得回潮）。
 */
const RENDER_HTML_PROMPT_VERSION = "r6-20260904-title-summary"

/**
 * 单次 callLlmJson 预算：单 Provider 180s + 全回退链共享 240s deadline。
 * 后台执行下客户端不再持有连接，可比原同步版 150s 更宽裕（GLM 生成上万 token JSON 偶发 >150s）。
 */
const JOB_CALL_TIMEOUT_MS = 180_000
const JOB_CALL_TOTAL_TIMEOUT_MS = 240_000
/**
 * Job 级瞬时故障重试预算：首次尝试失败（超时/5xx/网络）后，若耗时未超此阈值则再试一次
 * （第二次尝试自身仍受 JOB_CALL_TOTAL_TIMEOUT_MS 约束）。最坏 ~8 分钟。
 */
const JOB_RETRY_ELAPSED_THRESHOLD_MS = 300_000
/** failed 状态在注册表中的保留窗口：窗口内轮询直接返回 failed，过期后允许重新 POST。 */
const FAILED_JOB_RETENTION_MS = 10 * 60_000

/**
 * synthesis 截断预算（字符）：六类数据形态（矩阵/评分/时间线/画像等）分散在报告全文，
 * 仅保留头部会把中后段图表素材全部截掉 → 提取端无数据可用 → 图表退化成默认 bar
 * （2026-09-02 第五轮「图表渲染基本没有实现」第二根因）。
 * 修复：预算 12k → 24k，并改为「头部 + 尾部」双保留（尾部常含结论/局限性/数字画像）。
 */
const SYNTHESIS_HEAD_LIMIT = 18_000
const SYNTHESIS_TAIL_LIMIT = 6_000
/** 导出供 route.ts 审计日志使用（原 12k 硬编码与实际预算脱节的修复，2026-09-04） */
export const SYNTHESIS_TOTAL_LIMIT = SYNTHESIS_HEAD_LIMIT + SYNTHESIS_TAIL_LIMIT

/**
 * 进 user prompt 的来源清单条数上限：只用于 LLM 输出 [n] 引用标记对齐编号，
 * 过长会挤占 synthesis 预算。信息来源章节本体由前端渲染全量 sourceUrls，不受此限制。
 */
const RENDER_SOURCE_LIST_PROMPT_LIMIT = 24

export interface RenderHtmlJobParams {
  workspaceId: string
  userId?: string
  synthesis: string
  topic: string
  sourceUrls: string[]
  language?: string
  model?: string
}

interface RenderJob {
  cacheKey: string
  workspaceId: string
  status: "running" | "failed"
  error?: string
  startedAt: number
  finishedAt?: number
}

/** 进程内 Job 注册表：cacheKey → job。结果本体持久化 DB，此处只存状态。 */
const jobRegistry = new Map<string, RenderJob>()

function gcExpiredJobs(now: number): void {
  for (const [key, job] of jobRegistry) {
    if (job.status === "failed" && job.finishedAt && now - job.finishedAt > FAILED_JOB_RETENTION_MS) {
      jobRegistry.delete(key)
    }
  }
}

export function renderHtmlCacheKey(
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
    // prompt 版本盐：prompt 升级 → 全部旧缓存键失效 → 强制以新 prompt 重新生成
    pv: RENDER_HTML_PROMPT_VERSION,
  })
  return createHash("sha256").update(canonical).digest("hex")
}

/**
 * 解析渲染模型：优先 RENDER_HTML_MODEL_ID（deepseek-v4-flash，apiModelId 自动映射
 * 官方正式版 deepseek-v4-flash-vision-exp；GLM-5.3-FLASH 为智谱强制思考模型不可关闭，
 * 延迟高，已弃用），并严格校验其仍可解析为 deepseek Provider（防 models.ts
 * 改名后静默掉进环境兜底模型）；deepseek 未配置时回退前端所选模型。
 */
function resolveRenderModel(model?: string): string | undefined {
  let renderModel = model ?? undefined
  if (isProviderAvailable("deepseek")) {
    const strictRoute = resolveModelRouteStrict(RENDER_HTML_MODEL_ID)
    if (strictRoute && strictRoute.provider === "deepseek") {
      renderModel = RENDER_HTML_MODEL_ID
    } else {
      logger.error(
        "[research/render-html] RENDER_HTML_MODEL_ID 无法严格解析为 deepseek Provider（models.ts 与常量不同步？），回退到前端所选模型",
        { renderHtmlModelId: RENDER_HTML_MODEL_ID, resolved: strictRoute },
      )
    }
  } else if (renderModel) {
    logger.warn(
      "[research/render-html] deepseek 未配置，回退到前端所选模型渲染 HTML（仍可能是强制思考模型）",
    )
  }
  return renderModel
}

async function renderHtmlCacheGet(
  workspaceId: string,
  cacheKey: string,
): Promise<RenderHtmlResponse | null> {
  try {
    const now = new Date()
    const row = await prisma.researchRenderCache.findFirst({
      where: { workspaceId, cacheKey, expiresAt: { gt: now } },
    })
    if (!row) return null
    // 读边界强校验（2026-09-01 'map' 崩溃修复）：缓存 TTL 30 天，期间渲染契约可能演进，
    // 旧 schema 写入的行/损坏行若直接透传，前端 buildHtmlFromSections 会以
    // "Cannot read properties of undefined (reading 'map')" 硬崩溃。
    // 校验失败视为 miss → 走 LLM 重新生成，自愈而非报错。
    const validated = RenderHtmlResponseSchema.safeParse(row.body)
    if (!validated.success) {
      logger.warn("[research/render-html] 缓存行不符合当前契约，视为 miss 重新生成", {
        cacheKey: cacheKey.slice(0, 12),
        issues: validated.error.issues.length,
      })
      return null
    }
    void prisma.researchRenderCache
      .update({ where: { id: row.id }, data: { hitCount: { increment: 1 } } })
      .catch((err: unknown) => logger.warn("[research/render-html] 缓存命中计数失败", { err }))
    return validated.data
  } catch (err) {
    // 缓存读失败不应阻断 HTML 生成，降级为重新生成（仍走 LLM）
    logger.warn("[research/render-html] DB 缓存读取失败，降级为重新生成", {
      err: err instanceof Error ? err.message : String(err),
    })
    return null
  }
}

async function renderHtmlCacheSet(
  workspaceId: string,
  cacheKey: string,
  topic: string,
  value: RenderHtmlResponse,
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

/**
 * 契约校验失败时的最小合法报告（2026-09-04）：结构化数据提取不完整不再等价于整单失败——
 * 用 topic 垫 1 个兜底章节，保证用户总能拿到可打开的 HTML（KPI/图表可能缺失，但报告不丢）。
 */
function buildMinimalResponse(topic: string, warnings: string[]): RenderHtmlResponse {
  const minimal = {
    topic: topic.slice(0, 280) || "深度研究报告",
    reportTitle: topic.slice(0, 120) || "深度研究报告",
    kpiMetrics: [],
    sections: [
      {
        id: "fallback",
        title: "报告内容",
        summary: "结构化数据提取不完整，请查看 Markdown 预览获取完整报告内容。",
        bullets: [] as string[],
      },
    ],
    warnings,
    version: RENDER_HTML_VERSION,
    generatedAt: new Date().toISOString(),
  }
  const parsed = RenderHtmlResponseSchema.safeParse(minimal)
  if (!parsed.success) {
    throw new Error(
      `最小合法报告构造失败：${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    )
  }
  return parsed.data
}

/** LLM 生成 + 校验 + 写缓存。成功返回 null，失败返回面向用户的错误消息。 */
async function generateAndCache(params: RenderHtmlJobParams, cacheKey: string): Promise<string | null> {
  const { workspaceId, synthesis, topic, sourceUrls, language } = params
  const renderModel = resolveRenderModel(params.model)

  const truncated = synthesis.length > SYNTHESIS_TOTAL_LIMIT
  const synthesisExcerpt = truncated
    ? `${synthesis.slice(0, SYNTHESIS_HEAD_LIMIT)}\n\n……（中段内容因篇幅截断）……\n\n${synthesis.slice(-SYNTHESIS_TAIL_LIMIT)}\n\n（原文超长，以上为开头与结尾节选，HTML 仅基于节选生成）`
    : synthesis

  const jobStart = Date.now()
  // Job 级重试：瞬时故障（超时/5xx/网络/解析失败/输出超长）再给一次机会。
  // 后台执行下 2×240s 预算可接受，修复同步版「abort 立即抛出、无第二次机会」的缺陷。
  let lastErr: unknown
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const rawJson = await callLlmJson({
        systemPrompt: RENDER_HTML_SYSTEM_PROMPT,
        userPrompt: buildRenderHtmlUserPrompt(
          topic,
          synthesisExcerpt,
          sourceUrls.length,
          language,
          sourceUrls.slice(0, RENDER_SOURCE_LIST_PROMPT_LIMIT),
        ),
        model: renderModel,
        maxTokens: 16384,
        temperature: 0.3,
        timeoutMs: JOB_CALL_TIMEOUT_MS,
        totalTimeoutMs: JOB_CALL_TOTAL_TIMEOUT_MS,
        stage: "html",
      })

      const extracted = extractStrictJson(rawJson)
      if (extracted.strategy !== "raw") {
        logger.warn("[research/render-html] LLM 输出使用了 fallback 提取策略", {
          strategy: extracted.strategy,
        })
      }
      const normalized = normalizeJsonToContract(extracted.json, "renderHtml")
      // 2026-09-01 第四轮：warnings 装配设防——原始 json.warnings 未经 normalize 清洗，
      // 必须经 sanitizeLlmWarnings 过滤后才能进契约校验。
      const warnings: string[] = sanitizeLlmWarnings(
        (extracted.json as { warnings?: unknown }).warnings,
      )
      if (truncated) {
        warnings.push(
          `原始报告超过 ${SYNTHESIS_TOTAL_LIMIT} 字，已基于开头与结尾节选生成结构化数据。完整内容请查看 Markdown 预览`,
        )
      }

      const candidate = {
        topic,
        // 2026-09-04 报告级标题与执行摘要（normalize 层提取 + 别名回退，缺失则不带此字段）
        ...((normalized as { reportTitle?: string }).reportTitle
          ? { reportTitle: (normalized as { reportTitle: string }).reportTitle }
          : {}),
        ...((normalized as { executiveSummary?: string }).executiveSummary
          ? { executiveSummary: (normalized as { executiveSummary: string }).executiveSummary }
          : {}),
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
        // 2026-09-04 降级兜底：结构化提取不完整 ≠ 报告失败。垫最小合法报告而非直接 failed，
        // 「AI 助手返回内容不符合规范」从用户可见错误降为服务端告警。
        logger.error("[research/render-html] 响应不符合契约，降级为最小合法报告", {
          issues: validated.error.issues,
        })
        warnings.push("AI 结构化提取不完整，本报告为降级版本，完整内容请查看 Markdown 预览")
        const minimal = buildMinimalResponse(topic, warnings)
        await renderHtmlCacheSet(workspaceId, cacheKey, topic, minimal)
        return null
      }

      await renderHtmlCacheSet(workspaceId, cacheKey, topic, validated.data)
      return null
    } catch (err) {
      lastErr = err
      const errMsg = err instanceof Error ? err.message : String(err)
      logger.error(`[research/render-html] 第 ${attempt} 次生成失败`, { err: errMsg })
      const transient =
        errMsg.includes("请求超时") ||
        errMsg.includes("请求失败 (5") ||
        errMsg.includes("fetch failed") ||
        errMsg.includes("ECONNREFUSED") ||
        errMsg.includes("ENOTFOUND") ||
        // 2026-09-04：解析失败/输出超长多由推理 token 波动导致，同配置再生成一次常可解
        errMsg.includes("无法从模型输出中解析出 JSON") ||
        errMsg.includes("输出超长") ||
        errMsg.includes("未返回内容")
      if (!transient) break
      if (Date.now() - jobStart > JOB_RETRY_ELAPSED_THRESHOLD_MS) break
    }
  }
  const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr)
  // 未配置 LLM 时给出可行动的文案（与原同步实现一致）
  if (errMsg.includes("DEEPSEEK_API_KEY") || errMsg.includes("未配置")) {
    return "AI 助手暂不可用：未配置 LLM 服务"
  }
  return `AI 助手调用失败：${errMsg.slice(0, 200)}`
}

/**
 * 启动渲染（幂等）：
 * - 缓存命中 → { status:"done", data }（零 LLM 消耗）；
 * - 同 key Job 进行中 → { status:"running", cacheKey }（in-flight 去重，杜绝重试双倍烧钱）；
 * - 否则启动后台 Job → { status:"running", cacheKey }。
 */
export async function startRenderHtmlJob(
  params: RenderHtmlJobParams,
): Promise<RenderHtmlStartResponse> {
  const workspaceId = params.workspaceId ?? ""
  const renderModel = resolveRenderModel(params.model)
  const cacheKey = renderHtmlCacheKey(workspaceId, params.synthesis, params.language, renderModel)

  gcExpiredJobs(Date.now())

  const cached = await renderHtmlCacheGet(workspaceId, cacheKey)
  if (cached) {
    logger.info("[research/render-html] 命中 DB 渲染缓存，跳过 LLM", { topic: params.topic })
    return { status: "done", data: cached }
  }

  const existing = jobRegistry.get(cacheKey)
  if (existing && existing.status === "running") {
    logger.info("[research/render-html] Job 进行中，去重返回", { topic: params.topic })
    return { status: "running", cacheKey }
  }

  const job: RenderJob = {
    cacheKey,
    workspaceId,
    status: "running",
    startedAt: Date.now(),
  }
  jobRegistry.set(cacheKey, job)

  // 后台执行：生产为 Docker 长驻 Node 进程，响应返回后继续生成。
  // 全量兜底 catch，绝不产生 unhandled rejection。
  void generateAndCache(params, cacheKey)
    .then((error) => {
      if (error) {
        job.status = "failed"
        job.error = error
        job.finishedAt = Date.now()
        logger.warn("[research/render-html] 渲染 Job 失败", { topic: params.topic, error })
      } else {
        // 成功：结果已入 DB，注册表移除（轮询经 DB 判定 done）
        jobRegistry.delete(cacheKey)
        logger.info("[research/render-html] 渲染 Job 完成", {
          topic: params.topic,
          elapsedMs: Date.now() - job.startedAt,
        })
      }
    })
    .catch((err: unknown) => {
      job.status = "failed"
      job.error = `AI 助手调用失败：${err instanceof Error ? err.message.slice(0, 180) : String(err)}`
      job.finishedAt = Date.now()
      logger.error("[research/render-html] 渲染 Job 异常退出", { err })
    })

  return { status: "running", cacheKey }
}

/** 轮询 Job 状态。workspaceId 强隔离：跨租户查询一律 not_found。 */
export async function pollRenderHtmlJob(
  cacheKey: string,
  workspaceId: string,
): Promise<RenderHtmlPollResponse> {
  const job = jobRegistry.get(cacheKey)
  if (job && job.workspaceId === workspaceId) {
    if (job.status === "running") return { status: "running" }
    return { status: "failed", error: job.error ?? "HTML 报告生成失败" }
  }

  // 注册表无记录：可能已完成（成功后即从注册表移除）→ 查 DB；
  // 也可能进程重启 / 键伪造 → DB 亦无则 not_found（客户端重新 POST 自愈）。
  const cached = await renderHtmlCacheGet(workspaceId ?? "", cacheKey)
  if (cached) return { status: "done", data: cached }
  return { status: "not_found" }
}

/** 测试钩子：清空注册表（vitest 各用例间隔离） */
export function _resetRenderHtmlJobsForTest(): void {
  jobRegistry.clear()
}
