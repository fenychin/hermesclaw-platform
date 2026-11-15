/**
 * MCP Server Capability 桥接（B.2 — M12 待办落地）
 *
 * 职责：明确 A 套 MCP Server 注册（OpenClaw 治理面）+ B 套 MCP 执行（Hermes
 *       JSON-RPC 2.0 调用面）的分工边界，通过 §3.1.1 CapabilityRegistry 桥接。
 *
 * 边界定义（docs/mcp-boundary.md，A 套治理 / B 套执行）：
 *   A 套 MCP Server 注册（OpenClaw 翼）：
 *     - 职责：MCP Server 注册、配置、生命周期管理（openclaw mcp add/list/unset）
 *     - 数据源：OpenClaw Gateway CLI（经 MCPRegistryAdapter）
 *     - 治理：API 路由 /api/openclaw/mcp + AuditLog + ExecutionEvent
 *     - 不执行实际工具调用
 *
 *   B 套 MCP 执行（Hermes 翼）：
 *     - 职责：JSON-RPC 2.0 工具调用（initialize / tools/list / tools/call）
 *     - 数据源：自有实现（mcp-client.ts）
 *     - 治理：通过 ActionReceipt + ExecutionEvent
 *     - 不管理 Server 注册
 *
 * 桥接方式：
 *   - A 套注册 MCP Server 成功后，同步注册到 CapabilityRegistry（capabilityType=mcp）
 *   - capabilityId 格式：`mcp:${serverName}`（与路由 connectorId 格式一致）
 *   - B 套执行前，通过 resolveCapability 查找已注册的 MCP 能力
 *   - capabilityType='mcp' 不在 Skill/Connector/Workflow 校验范围内，
 *     无需关联表记录即可注册（Prisma capabilityType 为 String 列，无 migration）
 *
 * UIRR 决策表（§12.7 强制）：
 *   L2 Harness 治理 ✅ CapabilityRegistry 已是治理对象
 *   L5 既有 adapter ✅ MCPRegistryAdapter + mcp-client 均已存在
 *   结论：桥接层复用 L2，不自研
 *
 * @module apps/web
 */

import { registerCapability, reactivateCapability, resolveCapability } from "@/lib/server/capability-registry"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import type { CapabilityDescriptor } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"

// ==============================
// 类型
// ==============================

/** A 套 MCP Server 注册成功后同步到 CapabilityRegistry 的输入 */
export interface BridgeMcpToCapabilityInput {
  /** MCP Server 名称（capabilityId = `mcp:${serverName}`） */
  serverName: string
  /** 传输方式（stdio/sse/streamableHttp） */
  transport: string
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

/** B 套执行前查找 MCP 能力的结果 */
export interface ResolveMcpCapabilityResult {
  /** 是否找到已注册的 MCP 能力 */
  found: boolean
  /** 能力 ID（= `mcp:${serverName}`） */
  capabilityId: string
  /** 版本 */
  version?: string
  /** 原因（未找到时） */
  reason?: string
}

/** A 套 MCP Server 删除后撤销桥接的结果 */
export interface UnbridgeMcpCapabilityResult {
  /** 是否发生了撤销 */
  unbridged: boolean
  /** 能力 ID（= `mcp:${serverName}`） */
  capabilityId: string
  /** 被撤销（status→yanked）的版本列表 */
  revokedVersions: string[]
  /** 原因（未撤销时） */
  reason?: string
}

// ==============================
// 桥接核心：A 套注册 → 同步到 CapabilityRegistry
// ==============================

/**
 * A 套 MCP Server 注册成功后，同步注册到 CapabilityRegistry
 *
 * 设计：幂等 — capabilityId + version 已存在则跳过（不抛错）
 * 失败不阻断 A 套主链路：仅记日志（addServer 已成功，桥接是治理面同步）
 */
export async function bridgeMcpToCapability(
  input: BridgeMcpToCapabilityInput,
): Promise<{ bridged: boolean; capabilityId: string; reason?: string }> {
  const {
    serverName,
    transport,
    workspaceId,
    displayName,
    description,
    publishedBy = "system",
    version = "1.0.0",
  } = input
  const capabilityId = `mcp:${serverName}`

  try {
    await registerCapability({
      capabilityId,
      capabilityType: "mcp",
      version,
      workspaceId,
      displayName: displayName || `MCP Server: ${serverName}`,
      description:
        description ||
        `A 套 MCP Server 桥接到 CapabilityRegistry — transport=${transport}`,
      inputSchema: {
        type: "object",
        properties: {
          tool: { type: "string", description: "MCP 工具名（不含 server 前缀）" },
          arguments: { type: "object", description: "工具调用参数" },
        },
        required: ["tool"],
      },
      outputSchema: {
        type: "object",
        properties: {
          content: { type: "array", description: "MCP 工具返回的 content 数组" },
          isError: { type: "boolean" },
        },
      },
      tags: ["mcp", transport, "A-registry"],
      changelog: `Bridge from OpenClaw MCP registry (A 套) — transport=${transport}`,
      publishedBy,
    })

    logger.info("[mcp-bridge] A 套 MCP Server 已桥接到 CapabilityRegistry", {
      serverName,
      capabilityId,
      transport,
      workspaceId,
      version,
    })

    return { bridged: true, capabilityId }
  } catch (err) {
    // 幂等：已注册则跳过
    if (err instanceof Error && err.name === "CapabilityAlreadyRegisteredError") {
      // 2026-11-15：卸载后重装时同版本行可能仍为 deprecated —— 恢复 active，
      // 否则对话框「+ 插件」菜单（只列 active）与 agent 能力解析查不到。
      await reactivateCapability(
        capabilityId,
        version,
        publishedBy,
        undefined,
        workspaceId,
      ).catch((reactivateErr) => {
        logger.warn("[mcp-bridge] 幂等分支恢复 active 失败（不阻断安装）", {
          serverName,
          capabilityId,
          workspaceId,
          error: reactivateErr instanceof Error ? reactivateErr.message : String(reactivateErr),
        })
      })
      return { bridged: false, capabilityId, reason: "已注册（幂等跳过）" }
    }

    // 其他错误不阻断 A 套主链路
    logger.warn("[mcp-bridge] 桥接到 CapabilityRegistry 失败（不阻断 A 套主链路）", {
      serverName,
      capabilityId,
      transport,
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })

    return {
      bridged: false,
      capabilityId,
      reason: err instanceof Error ? err.message : String(err),
    }
  }
}

// ==============================
// 桥接核心：B 套执行前查找 MCP 能力
// ==============================

/**
 * B 套执行前查找已注册的 MCP 能力
 *
 * 设计：
 *   - 找到 → B 套（mcp-client）可据此执行 JSON-RPC 2.0 调用
 *   - 未找到 → found=false，B 套可拒绝或走 A 套降级路径
 */
export async function resolveMcpCapability(
  serverName: string,
  workspaceId: string,
  version?: string,
): Promise<ResolveMcpCapabilityResult> {
  const capabilityId = `mcp:${serverName}`
  try {
    const descriptor: CapabilityDescriptor = {
      capabilityId,
      capabilityType: "mcp",
      workspaceId,
      version,
    }

    const resolved = await resolveCapability(descriptor)

    return {
      found: true,
      capabilityId,
      version: resolved.registration.version,
    }
  } catch (err) {
    // 未找到能力：B 套可降级
    return {
      found: false,
      capabilityId,
      reason: (err instanceof Error ? err.message : undefined) || "capability not found",
    }
  }
}

// ==============================
// 桥接撤销：A 套删除 → 撤销 CapabilityRegistry 注册
// ==============================

/**
 * A 套 MCP Server 删除成功后，撤销其在 CapabilityRegistry 的注册
 *
 * 设计：
 *   - 撤销该 capabilityId 在工作区内所有 active 版本（status→yanked）
 *   - 幂等 — 无 active 版本（从未桥接或已撤销）时直接返回
 *   - 失败不阻断 A 套主链路：DELETE 已成功，撤销失败仅记日志 + 返回原因
 *   - 写专属审计 action='mcp.server.unbridged'（与 yank 的 emergency 语义区分）
 */
export async function unbridgeMcpCapability(
  serverName: string,
  workspaceId: string,
  actor: string = "system",
): Promise<UnbridgeMcpCapabilityResult> {
  const capabilityId = `mcp:${serverName}`

  try {
    const actives = await prisma.capabilityVersion.findMany({
      where: { capabilityId, workspaceId, status: "active" },
      select: { version: true },
    })

    if (actives.length === 0) {
      return {
        unbridged: false,
        capabilityId,
        revokedVersions: [],
        reason: "无 active 版本（幂等跳过或从未桥接）",
      }
    }

    const revokedVersions = actives.map((r) => r.version)

    await prisma.capabilityVersion.updateMany({
      where: { capabilityId, workspaceId, status: "active" },
      data: {
        status: "yanked",
        deprecatedAt: new Date(),
        deprecatedBy: actor,
        deprecationReason: `A 套 MCP Server「${serverName}」已删除，桥接撤销`,
      },
    })

    try {
      await writeAuditLog({
        actor,
        action: "mcp.server.unbridged",
        targetType: "capability",
        targetId: capabilityId,
        detail: `撤销 MCP Server 桥接 ${capabilityId}（yanked 版本: ${revokedVersions.join(", ")}）`,
        riskLevel: "medium",
        workspaceId,
      })
    } catch { /* 审计非致命 */ }

    logger.info("[mcp-bridge] A 套 MCP Server 桥接已撤销", {
      serverName,
      capabilityId,
      workspaceId,
      revokedVersions,
    })

    return { unbridged: true, capabilityId, revokedVersions }
  } catch (err) {
    // 撤销失败不阻断 A 套主链路（DELETE 已成功）
    logger.warn("[mcp-bridge] 撤销桥接失败（不阻断 A 套主链路）", {
      serverName,
      capabilityId,
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })

    return {
      unbridged: false,
      capabilityId,
      revokedVersions: [],
      reason: err instanceof Error ? err.message : String(err),
    }
  }
}
