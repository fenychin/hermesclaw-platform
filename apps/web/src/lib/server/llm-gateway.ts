/**
 * B6：LLM Gateway —— Provider 中立端点 + 路由 / 健康 / 回退
 *
 * 数据源：B4 基线 `ModelProviderConfig`（provider/label/baseUrl/modelId/priority/enabled/health）。
 * 调用层仍复用既有 `callLlmText`（各 provider 客户端与超时/计费逻辑不变）；
 * 本模块负责：
 *   1. 端点注册与列表（DB 配置，空时回退到 `selectModel` 的内置路由）
 *   2. 候选排序：priority → health（healthy/degraded/unknown 优先，down 排除）
 *   3. 回退：按候选顺序调用，失败标记 degraded/down 后尝试下一个
 *   4. 健康探测与健康状态回写
 *
 * 说明：预算（BudgetPolicy）与用量记录由上层 `model-router` / `budget-usage` 负责；
 * Gateway 只保证端点级路由与回退，不重复计费逻辑。
 * 依赖懒加载：避免在测试/CLI 环境因 provider SDK 客户端模块级初始化而失败。
 */
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import type { LlmProvider } from "./llm-provider"

export interface GatewayProviderConfig {
  id: string
  workspaceId: string | null
  provider: LlmProvider
  label: string
  baseUrl: string
  modelId: string
  priority: number
  enabled: boolean
  health: "healthy" | "degraded" | "unknown" | "down"
}

export interface GatewayCandidate {
  provider: LlmProvider
  modelId: string
  priority: number
  configId: string
}

export type GatewayTaskType = "chat" | "analysis" | "generation" | "coding" | "research"

export interface GatewayCompleteInput {
  workspaceId: string
  taskType: GatewayTaskType
  riskLevel: "low" | "medium" | "high"
  systemPrompt: string
  userPrompt: string
  maxTokens?: number
  /** 指定 provider/model（显式覆盖路由） */
  provider?: LlmProvider
  model?: string
}

export interface GatewayCompleteResult {
  text: string
  provider: LlmProvider
  model: string
  attempts: Array<{ provider: LlmProvider; model: string; ok: boolean; error?: string }>
  fallbackUsed: boolean
}

type GatewayCallText = (options: {
  provider: LlmProvider
  model: string
  systemPrompt: string
  userPrompt: string
  maxTokens?: number
  workspaceId: string
}) => Promise<string>

export interface LlmGatewayDeps {
  db?: {
    modelProviderConfig: {
      findMany: (args: unknown) => Promise<unknown[]>
      create: (args: unknown) => Promise<unknown>
      update: (args: unknown) => Promise<unknown>
    }
  }
  callText?: GatewayCallText
  isAvailable?: (provider: LlmProvider) => boolean
  route?: (input: {
    taskType: "chat" | "analysis" | "generation"
    riskLevel: "low" | "medium" | "high"
    workspaceId: string
    estimatedTokens: number
  }) => Promise<{ provider: string; model: string }>
}

export const GATEWAY_PROVIDERS: LlmProvider[] = [
  "deepseek",
  "anthropic",
  "openai",
  "gemini",
  "minimax",
  "zai",
  "moonshot",
]

const HEALTH_ORDER: Record<GatewayProviderConfig["health"], number> = {
  healthy: 0,
  degraded: 1,
  unknown: 2,
  down: 3,
}

function asLlmProvider(value: string): LlmProvider | null {
  return GATEWAY_PROVIDERS.includes(value as LlmProvider) ? (value as LlmProvider) : null
}

async function loadProviderUtils() {
  return import("./llm-provider")
}

/** 列表（供 API/UI）：DB 配置 + 每个 provider 的环境可用性。 */
export async function listGatewayProviders(
  workspaceId?: string,
  deps: LlmGatewayDeps = {},
): Promise<Array<GatewayProviderConfig & { envAvailable: boolean }>> {
  const db = deps.db ?? (prisma as unknown as NonNullable<LlmGatewayDeps["db"]>)
  const isAvailable = deps.isAvailable ?? (await loadProviderUtils()).isProviderAvailable
  const rows = (await db.modelProviderConfig.findMany({
    where: { OR: [{ workspaceId: null }, ...(workspaceId ? [{ workspaceId }] : [])] },
    orderBy: [{ priority: "asc" }, { provider: "asc" }],
  })) as Array<{
    id: string
    workspaceId: string | null
    provider: string
    label: string
    baseUrl: string
    modelId: string
    priority: number
    enabled: boolean
    health: GatewayProviderConfig["health"]
  }>
  return rows
    .filter((row) => asLlmProvider(row.provider) !== null)
    .map((row) => ({
      ...row,
      provider: row.provider as LlmProvider,
      envAvailable: isAvailable(row.provider as LlmProvider),
    }))
}

/** 解析候选路由：DB 配置优先；无配置时回退内置 selectModel。 */
export async function resolveGatewayCandidates(
  input: Pick<
    GatewayCompleteInput,
    "workspaceId" | "taskType" | "riskLevel" | "provider" | "model" | "maxTokens"
  >,
  deps: LlmGatewayDeps = {},
): Promise<{ candidates: GatewayCandidate[]; source: "db" | "builtin" }> {
  const db = deps.db ?? (prisma as unknown as NonNullable<LlmGatewayDeps["db"]>)

  if (input.provider) {
    return {
      candidates: [
        {
          provider: input.provider,
          modelId: input.model || "default",
          priority: 0,
          configId: "explicit",
        },
      ],
      source: "builtin",
    }
  }

  const rows = (await db.modelProviderConfig.findMany({
    where: {
      enabled: true,
      health: { not: "down" },
      OR: [{ workspaceId: null }, { workspaceId: input.workspaceId }],
    },
    orderBy: [{ priority: "asc" }],
  })) as Array<{
    id: string
    provider: string
    modelId: string
    priority: number
    health: GatewayProviderConfig["health"]
  }>

  const dbCandidates: GatewayCandidate[] = rows
    .filter((row) => asLlmProvider(row.provider) !== null)
    .sort((a, b) => a.priority - b.priority || HEALTH_ORDER[a.health] - HEALTH_ORDER[b.health])
    .map((row) => ({
      provider: row.provider as LlmProvider,
      modelId: row.modelId,
      priority: row.priority,
      configId: row.id,
    }))

  if (dbCandidates.length > 0) return { candidates: dbCandidates, source: "db" }

  // 回退：内置路由（单候选）
  const routeTaskType =
    input.taskType === "coding" ? "generation" : input.taskType === "research" ? "analysis" : input.taskType
  const route =
    deps.route ??
    (async (routeInput: {
      taskType: "chat" | "analysis" | "generation"
      riskLevel: "low" | "medium" | "high"
      workspaceId: string
      estimatedTokens: number
    }) => {
      const { selectModel } = await import("./model-router")
      const decision = await selectModel(routeInput)
      return { provider: decision.provider, model: decision.model }
    })
  const decision = await route({
    taskType: routeTaskType,
    riskLevel: input.riskLevel,
    workspaceId: input.workspaceId,
    estimatedTokens: input.maxTokens ?? 1000,
  })
  return {
    candidates: [
      {
        provider: decision.provider as LlmProvider,
        modelId: decision.model,
        priority: 100,
        configId: "builtin",
      },
    ],
    source: "builtin",
  }
}

async function updateHealth(
  configId: string,
  health: GatewayProviderConfig["health"],
  deps: LlmGatewayDeps,
): Promise<void> {
  if (configId === "builtin" || configId === "explicit") return
  const db = deps.db ?? (prisma as unknown as NonNullable<LlmGatewayDeps["db"]>)
  try {
    await db.modelProviderConfig.update({ where: { id: configId }, data: { health } })
  } catch (error) {
    logger.warn("[llm-gateway] 健康状态回写失败", {
      configId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** 统一补全入口：按候选顺序调用，失败回退并回写健康状态。 */
export async function gatewayComplete(
  input: GatewayCompleteInput,
  deps: LlmGatewayDeps = {},
): Promise<GatewayCompleteResult> {
  const callText: GatewayCallText =
    deps.callText ?? ((await loadProviderUtils()).callLlmText as unknown as GatewayCallText)
  const { candidates } = await resolveGatewayCandidates(input, deps)
  if (candidates.length === 0) {
    throw new Error("LLM Gateway：没有可用 provider 候选")
  }

  const attempts: GatewayCompleteResult["attempts"] = []
  for (const candidate of candidates) {
    try {
      const text = await callText({
        provider: candidate.provider,
        model: candidate.modelId,
        systemPrompt: input.systemPrompt,
        userPrompt: input.userPrompt,
        maxTokens: input.maxTokens,
        workspaceId: input.workspaceId,
      })
      attempts.push({ provider: candidate.provider, model: candidate.modelId, ok: true })
      await updateHealth(candidate.configId, "healthy", deps)
      return {
        text,
        provider: candidate.provider,
        model: candidate.modelId,
        attempts,
        fallbackUsed: attempts.length > 1,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      attempts.push({ provider: candidate.provider, model: candidate.modelId, ok: false, error: message })
      logger.warn("[llm-gateway] provider 调用失败，尝试回退", {
        provider: candidate.provider,
        model: candidate.modelId,
        error: message,
      })
      await updateHealth(candidate.configId, "degraded", deps)
    }
  }

  throw new Error(
    `LLM Gateway：全部候选失败（${candidates.map((c) => `${c.provider}/${c.modelId}`).join(", ")}）`,
  )
}

/** 健康探测：基于 provider 环境可用性回写 DB 健康状态。 */
export async function probeGatewayProviders(
  deps: LlmGatewayDeps = {},
): Promise<Array<{ provider: LlmProvider; health: GatewayProviderConfig["health"]; envAvailable: boolean }>> {
  const isAvailable = deps.isAvailable ?? (await loadProviderUtils()).isProviderAvailable
  const providers = await listGatewayProviders(undefined, deps)
  const results: Array<{ provider: LlmProvider; health: GatewayProviderConfig["health"]; envAvailable: boolean }> = []
  for (const provider of providers) {
    const envAvailable = isAvailable(provider.provider)
    const health: GatewayProviderConfig["health"] = envAvailable ? "healthy" : "down"
    await updateHealth(provider.id, health, deps)
    results.push({ provider: provider.provider, health, envAvailable })
  }
  return results
}
