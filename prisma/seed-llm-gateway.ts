/**
 * B6：LLM Gateway 默认端点种子（幂等）
 *
 * 以环境变量/内置默认值注册 Provider 中立端点；模型与 baseUrl 可由运营在
 * `/api/llm-gateway/providers` 覆盖（DB 记录优先于内置 selectModel 回退）。
 * 无 API Key 的 provider 仍注册但 health=down（健康探测时回写），不影响其他候选。
 */
import type { PrismaClient } from "../apps/web/src/generated/prisma-v3/client"

interface GatewayDefault {
  provider: string
  label: string
  baseUrl: string
  modelId: string
  priority: number
  enabled: boolean
}

function defaults(): GatewayDefault[] {
  return [
    {
      provider: "deepseek",
      label: "DeepSeek",
      baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com/v1",
      modelId: process.env.DEFAULT_DEEPSEEK_MODEL || "deepseek-flash",
      priority: 10,
      enabled: true,
    },
    {
      provider: "anthropic",
      label: "Anthropic",
      baseUrl: process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com",
      modelId: process.env.DEFAULT_ANTHROPIC_MODEL || "claude-sonnet-4-6",
      priority: 20,
      enabled: true,
    },
    {
      provider: "openai",
      label: "OpenAI",
      baseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      modelId: process.env.DEFAULT_OPENAI_MODEL || "gpt-4o-mini",
      priority: 30,
      enabled: true,
    },
    {
      provider: "zai",
      label: "智谱 GLM",
      baseUrl: process.env.ZHIPU_BASE_URL || "https://open.bigmodel.cn/api/paas/v4",
      modelId: process.env.DEFAULT_ZAI_MODEL || "glm-5.3-flash",
      priority: 40,
      enabled: true,
    },
    {
      provider: "moonshot",
      label: "Moonshot Kimi",
      baseUrl: process.env.MOONSHOT_BASE_URL || "https://api.moonshot.cn/v1",
      modelId: process.env.DEFAULT_MOONSHOT_MODEL || "kimi-k3",
      priority: 50,
      enabled: true,
    },
    {
      provider: "minimax",
      label: "MiniMax",
      baseUrl: process.env.MINIMAX_BASE_URL || "https://api.minimax.chat/v1",
      modelId: process.env.DEFAULT_MINIMAX_MODEL || "MiniMax-M3",
      priority: 60,
      enabled: true,
    },
  ]
}

export async function seedLlmGateway(prisma: PrismaClient): Promise<number> {
  let count = 0
  for (const item of defaults()) {
    const id = `mpc-${item.provider}`
    await prisma.modelProviderConfig.upsert({
      where: { id },
      update: {
        label: item.label,
        baseUrl: item.baseUrl,
        modelId: item.modelId,
        priority: item.priority,
        enabled: item.enabled,
      },
      create: {
        id,
        workspaceId: null,
        provider: item.provider,
        label: item.label,
        baseUrl: item.baseUrl,
        modelId: item.modelId,
        priority: item.priority,
        enabled: item.enabled,
        health: "unknown",
      },
    })
    count += 1
  }
  return count
}
