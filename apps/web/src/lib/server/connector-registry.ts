import { prisma } from "@/lib/prisma"

export interface ConnectorConfig {
  id: string
  name: string
  description: string
  category: string
  provider: string
  channel?: string
  authType: "none" | "apikey" | "oauth2" | "basic" | "webhook-secret"
  riskLevel: "low" | "medium" | "high"
  automationLevel: string
  requiresApproval?: boolean
  approvalReason?: string
  healthCheckUrl: string | null
  endpointEnvVar?: string
  requiredEnvVars?: string[]
  dataAccess?: {
    read?: string[]
    write?: string[]
  }
  auditFields?: string[]
}

/**
 * 从数据库中读取并解析连接器的原始 YAML 映射配置。
 * 支持直接 ID、带 workspace 前缀的 ID，以及模糊匹配。
 */
export async function getConnectorConfig(
  connectorId: string,
  workspaceId?: string
): Promise<ConnectorConfig | null> {
  // 1. 尝试直接以 connectorId 查找
  let conn = await prisma.connector.findUnique({
    where: { id: connectorId }
  })

  // 2. 如果没找到，且提供了 workspaceId，尝试以 workspaceId:connectorId 查找
  if (!conn && workspaceId) {
    const scopedId = connectorId.startsWith(`${workspaceId}:`)
      ? connectorId
      : `${workspaceId}:${connectorId}`
    conn = await prisma.connector.findUnique({
      where: { id: scopedId }
    })
  }

  // 3. 如果还是没有找到，且提供了 workspaceId 且 connectorId 没有前缀，
  // 尝试在 workspaceId 下根据后缀模糊查找
  if (!conn && workspaceId) {
    conn = await prisma.connector.findFirst({
      where: {
        workspaceId,
        id: {
          endsWith: `:${connectorId}`
        }
      }
    })
  }

  if (!conn) return null

  // 4. 解析 config 字段（因为 mapping.yaml 里的完整配置均被打包存于 config 中）
  //    config 为 DB Json 列：先收窄到 Record<string, unknown>，读取时按字段守卫收窄
  const configObj = conn.config as Record<string, unknown> | null
  if (!configObj) return null

  return {
    id: conn.id,
    name: conn.name,
    description: conn.description,
    category: conn.category,
    provider: typeof configObj.provider === "string" ? configObj.provider : "unknown",
    channel: typeof configObj.channel === "string" ? configObj.channel : undefined,
    authType: (typeof configObj.authType === "string" ? configObj.authType : "none") as ConnectorConfig["authType"],
    riskLevel: (typeof configObj.riskLevel === "string" ? configObj.riskLevel : "low") as ConnectorConfig["riskLevel"],
    automationLevel: typeof configObj.automationLevel === "string" ? configObj.automationLevel : "L1",
    requiresApproval: configObj.requiresApproval === true,
    approvalReason: typeof configObj.approvalReason === "string" ? configObj.approvalReason : undefined,
    healthCheckUrl: typeof configObj.healthCheckUrl === "string" ? configObj.healthCheckUrl : null,
    endpointEnvVar: typeof configObj.endpointEnvVar === "string" ? configObj.endpointEnvVar : undefined,
    requiredEnvVars: Array.isArray(configObj.requiredEnvVars) ? (configObj.requiredEnvVars as string[]) : [],
    dataAccess: typeof configObj.dataAccess === "object" && configObj.dataAccess !== null
      ? (configObj.dataAccess as { read?: string[]; write?: string[] })
      : undefined,
    auditFields: Array.isArray(configObj.auditFields) ? (configObj.auditFields as string[]) : undefined,
  }
}
