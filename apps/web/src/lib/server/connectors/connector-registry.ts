/**
 * Connector 统一注册器（U3 — v3.44.10-dev）
 *
 * 职责：将 13 个 connector（6 builtin + 7 OAuth/API Key）按 §3.1.1
 *       CapabilityRegistration 统一注册到 CapabilityRegistry
 *
 * 设计原则：
 *   - 不重写既有 connector 的实现
 *   - 仅注册元数据 + schema 到 CapabilityRegistry
 *   - 各 connector 的具体执行仍由原生函数处理
 *
 * R-04 修复（2026-07-19）：扩展 registerAllConnectors 从 6 到 13
 *   - 7 个 OAuth/API Key connector 注册后可在审批 / 租约 / Harness 链路中统一引用
 *   - 凭据就绪前不会真正执行；CapabilityRegistry 仅声明能力存在
 *
 * UIRR 决策表（§12.7 强制）：
 *   L2 Harness 治理 ✅ CapabilityRegistry 已是治理对象
 *   L5 既有 adapter ✅ 13 个 connector + CapabilityRegistry 均已存在
 *   结论：仅注册，不自研
 *
 * @module apps/web
 */

import { registerCapability } from "@/lib/server/capability-registry"
import {
  CONNECTOR_METADATA,
  buildConnectorInputSchema,
  buildConnectorOutputSchema,
  type ConnectorType,
} from "./connector-schema"
import { logger } from "@/lib/logger"

// ==============================
// 类型
// ==============================

export interface RegisterConnectorResult {
  connectorType: ConnectorType
  capabilityId: string
  version: string
  registered: boolean
  reason?: string
}

// ==============================
// 统一注册
// ==============================

/**
 * 将单个 connector 注册到 CapabilityRegistry
 *
 * 幂等：同 capabilityId + version 已存在则跳过
 */
export async function registerConnectorToCapability(
  connectorType: ConnectorType,
  workspaceId: string,
  publishedBy = "system",
): Promise<RegisterConnectorResult> {
  const meta = CONNECTOR_METADATA[connectorType]
  if (!meta) {
    return {
      connectorType,
      capabilityId: "",
      version: "",
      registered: false,
      reason: `未知 connectorType: ${connectorType}`,
    }
  }

  // capabilityId 使用 connectorType 作为命名空间前缀
  const capabilityId = `connector:${connectorType}`

  try {
    await registerCapability({
      capabilityId,
      capabilityType: meta.capabilityType,
      version: meta.defaultVersion,
      workspaceId,
      displayName: meta.displayName,
      description: meta.description,
      inputSchema: buildConnectorInputSchema(connectorType),
      outputSchema: buildConnectorOutputSchema(),
      tags: meta.tags,
      changelog: `Unified registration based on §3.1.1 CapabilityRegistration — ${meta.description}`,
      publishedBy,
    })

    logger.info("[connector-registry] Connector 已注册到 CapabilityRegistry", {
      connectorType,
      capabilityId,
      workspaceId,
      version: meta.defaultVersion,
    })

    return {
      connectorType,
      capabilityId,
      version: meta.defaultVersion,
      registered: true,
    }
  } catch (err) {
    // err 为 unknown：仅读取 name 判断「已注册 / 未建表」（ErrorLike 最小字段）
    const errName =
      typeof err === "object" && err !== null && "name" in err && typeof err.name === "string"
        ? err.name
        : undefined
    // 幂等：已注册则跳过
    if (errName === "CapabilityAlreadyRegisteredError") {
      return {
        connectorType,
        capabilityId,
        version: meta.defaultVersion,
        registered: false,
        reason: "已注册（幂等跳过）",
      }
    }

    // CapabilityNotFoundError：需要先在 Connector 表创建记录
    if (errName === "CapabilityNotFoundError") {
      return {
        connectorType,
        capabilityId,
        version: meta.defaultVersion,
        registered: false,
        reason: `需先在 Connector 表创建记录（capabilityId=${capabilityId}）`,
      }
    }

    logger.warn("[connector-registry] 注册到 CapabilityRegistry 失败", {
      connectorType,
      capabilityId,
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })

    return {
      connectorType,
      capabilityId,
      version: meta.defaultVersion,
      registered: false,
      reason: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * 批量注册所有 13 个 connector 到 CapabilityRegistry
 *
 * 幂等：已注册的跳过
 *
 * R-04 修复（2026-07-19）：从 6 扩展到 13
 *   - builtin：直接注册
 *   - OAuth/API Key：注册后仅在凭据就绪时才能被实际调用
 *
 * 2026-10-30 清理：code-executor（无执行路由 + spawnSync 最高风险面）与
 * stripe（无业务调用链 + L4 真实扣款风险）registryType 下线，保持 13 个。
 */
export async function registerAllConnectors(
  workspaceId: string,
  publishedBy = "system",
): Promise<RegisterConnectorResult[]> {
  const connectorTypes: ConnectorType[] = [
    // 5 builtin
    "email",
    "http",
    "openclaw-gateway",
    "github",
    "openclaw-chat",
    // OAuth/API Key（R-04 修复 2026-07-19）
    "gmail",
    "outlook",
    "slack",
    "notion",
    "sendgrid",
    "hubspot",
    // 2026-10-05 Zoho 接入（CRM / 企业邮箱，OAuth2 一键授权）
    "zoho-crm",
    "zoho-mail",
  ]

  const results = await Promise.all(
    connectorTypes.map((ct) => registerConnectorToCapability(ct, workspaceId, publishedBy)),
  )

  const registeredCount = results.filter((r) => r.registered).length
  const skippedCount = results.length - registeredCount

  logger.info("[connector-registry] 批量注册完成", {
    workspaceId,
    total: results.length,
    registered: registeredCount,
    skipped: skippedCount,
  })

  return results
}
