/**
 * 多渠道 Capability 桥接（U1 — v3.44.10-dev）
 *
 * 职责：明确 A 套 channel-config（registry 配置面）+ B 套 connector（executor 执行面）
 *       的分工边界，通过 §3.1.1 CapabilityRegistry 桥接，不删任何一套。
 *
 * 边界定义：
 *   A 套 channel-config（OpenClaw 翼）：
 *     - 职责：渠道注册、配置、生命周期管理（registerChannelConfig）
 *     - 数据源：OpenClaw Gateway CLI（openclaw channels add/list/remove）
 *     - 治理：通过 TaskEnvelope + WorkflowRun + ApprovalCheckpoint
 *     - 不执行实际消息发送
 *
 *   B 套 connector（HermesClaw 执行面）：
 *     - 职责：消息执行（email/http/openclaw-gateway 三类连接器）
 *     - 数据源：自有实现（SMTP/HTTP/OpenClaw Gateway call）
 *     - 治理：通过 ActionReceipt + ExecutionEvent
 *     - 不管理渠道注册
 *
 * 桥接方式：
 *   - A 套注册渠道时，同步注册到 CapabilityRegistry（capabilityType=connector）
 *   - B 套执行时，通过 resolveCapability 查找已注册的渠道能力
 *   - 两者通过 capabilityId 关联（capabilityId = channelId）
 *
 * UIRR 决策表（§12.7 强制）：
 *   L2 Harness 治理 ✅ CapabilityRegistry 已是治理对象
 *   L5 既有 adapter ✅ channel-config + email/http-connector 均已存在
 *   结论：桥接层复用 L2，不自研
 *
 * @module apps/web
 */

import { registerCapability, resolveCapability } from "@/lib/server/capability-registry"
import type { CapabilityDescriptor } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"

// ==============================
// 类型
// ==============================

/** A 套渠道注册时同步到 CapabilityRegistry 的输入 */
export interface BridgeChannelToCapabilityInput {
  /** 渠道 ID（作为 capabilityId） */
  channelId: string
  /** 渠道类型（email/http/openclaw-gateway/feishu/wecom 等） */
  channelType: string
  /** 工作区 ID */
  workspaceId: string
  /** 展示名称 */
  displayName?: string
  /** 描述 */
  description?: string
  /** 注册者 */
  publishedBy?: string
  /** 版本（默认 1.0.0） */
  version?: string
}

/** B 套执行前查找渠道能力的结果 */
export interface ResolveChannelCapabilityResult {
  /** 是否找到已注册的渠道能力 */
  found: boolean
  /** 能力 ID（= channelId） */
  capabilityId: string
  /** 版本 */
  version?: string
  /** 端点（来自 Connector 表） */
  endpoint?: string
  /** 执行器类型（用于路由到 B 套的具体 connector） */
  executorType?: "email" | "http" | "openclaw-gateway" | "unknown"
  /** 原因（未找到时） */
  reason?: string
}

// ==============================
// 渠道类型 → 执行器类型 映射
// ==============================

/** A 套渠道类型 → B 套执行器类型的映射表 */
const CHANNEL_TYPE_TO_EXECUTOR: Record<string, "email" | "http" | "openclaw-gateway"> = {
  email: "email",
  smtp: "email",
  http: "http",
  webhook: "http",
  "openclaw-gateway": "openclaw-gateway",
  "openclaw-chat": "openclaw-gateway",
  feishu: "openclaw-gateway",
  wecom: "openclaw-gateway",
  dingtalk: "openclaw-gateway",
}

/**
 * 根据渠道类型推断 B 套执行器类型
 */
export function inferExecutorType(channelType: string): "email" | "http" | "openclaw-gateway" | "unknown" {
  return CHANNEL_TYPE_TO_EXECUTOR[channelType] ?? "unknown"
}

// ==============================
// 桥接核心：A 套注册 → 同步到 CapabilityRegistry
// ==============================

/**
 * A 套渠道注册成功后，同步注册到 CapabilityRegistry
 *
 * 设计：幂等 — 同 channelId + version 已存在则跳过（不抛错）
 * 失败不阻断 A 套主链路：仅记日志
 */
export async function bridgeChannelToCapability(
  input: BridgeChannelToCapabilityInput,
): Promise<{ bridged: boolean; capabilityId: string; reason?: string }> {
  const {
    channelId,
    channelType,
    workspaceId,
    displayName,
    description,
    publishedBy = "system",
    version = "1.0.0",
  } = input

  try {
    await registerCapability({
      capabilityId: channelId,
      capabilityType: "connector",
      version,
      workspaceId,
      displayName: displayName || `Channel: ${channelType} (${channelId})`,
      description: description || `A 套渠道注册桥接到 CapabilityRegistry — channelType=${channelType}`,
      inputSchema: {
        type: "object",
        properties: {
          channelId: { type: "string" },
          channelType: { type: "string" },
          message: { type: "string" },
        },
        required: ["channelId", "message"],
      },
      outputSchema: {
        type: "object",
        properties: {
          sent: { type: "boolean" },
          receiptId: { type: "string" },
        },
      },
      tags: ["channel", channelType, "A-registry"],
      changelog: `Bridge from channel-config (A 套) — channelType=${channelType}`,
      publishedBy,
    })

    logger.info("[channel-bridge] A 套渠道已桥接到 CapabilityRegistry", {
      channelId,
      channelType,
      workspaceId,
      version,
    })

    return { bridged: true, capabilityId: channelId }
  } catch (err) {
    // 幂等：已注册则跳过
    if (err instanceof Error && err.name === "CapabilityAlreadyRegisteredError") {
      return { bridged: false, capabilityId: channelId, reason: "已注册（幂等跳过）" }
    }

    // 其他错误不阻断 A 套主链路
    logger.warn("[channel-bridge] 桥接到 CapabilityRegistry 失败（不阻断 A 套主链路）", {
      channelId,
      channelType,
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })

    return {
      bridged: false,
      capabilityId: channelId,
      reason: err instanceof Error ? err.message : String(err),
    }
  }
}

// ==============================
// 桥接核心：B 套执行前查找渠道能力
// ==============================

/**
 * B 套执行前查找已注册的渠道能力
 *
 * 设计：
 *   - 找到 → 返回 executorType，B 套据此路由到具体 connector
 *   - 未找到 → found=false，B 套可降级到默认执行器或拒绝
 */
export async function resolveChannelCapability(
  channelId: string,
  workspaceId: string,
  version?: string,
): Promise<ResolveChannelCapabilityResult> {
  try {
    const descriptor: CapabilityDescriptor = {
      capabilityId: channelId,
      capabilityType: "connector",
      workspaceId,
      version,
    }

    const resolved = await resolveCapability(descriptor)
    const executorType = inferExecutorType(
      // 从 displayName 反推 channelType（格式: "Channel: <channelType> (<channelId>)"）
      extractChannelTypeFromDisplayName(resolved.registration.displayName) || "unknown",
    )

    return {
      found: true,
      capabilityId: channelId,
      version: resolved.registration.version,
      endpoint: resolved.endpoint,
      executorType,
    }
  } catch (err) {
    // 未找到能力：B 套可降级
    return {
      found: false,
      capabilityId: channelId,
      reason: (err instanceof Error ? err.message : undefined) || "capability not found",
    }
  }
}

/** 从 displayName 反推 channelType */
function extractChannelTypeFromDisplayName(displayName?: string): string | null {
  if (!displayName) return null
  const match = displayName.match(/^Channel:\s*(\S+)\s*\(/)
  return match ? match[1] : null
}
