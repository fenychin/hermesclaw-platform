/**
 * 智能体共享序列化工具
 * —— 将数据库 JSON 字符串字段反序列化为对象/数组，供所有 Agent API 路由复用。
 *
 * 消除 route.ts 与 [id]/route.ts 中的重复 serializeAgent 定义。
 *
 * B15 修复（2026-07-19，审查报告 §六 P2-B15）：
 *   原实现使用 `...agent` 解构，会把数据库记录的所有字段透传到响应中，
 *   存在潜在字段泄露风险（如未来 Prisma 加敏感列、关系字段意外序列化等）。
 *   现改为字段白名单模式，仅输出 Agent 业务类型（types/agent.ts）显式声明的字段，
 *   关系字段（workspace / runLogs / skillBindings）一律剥离。
 */
import { parseJsonField } from "@/lib/api-utils"

/**
 * Agent 序列化字段白名单。
 * 与 types/agent.ts 中 Agent 接口声明的字段一一对应。
 * 任何新增字段需同步更新此白名单与 types/agent.ts。
 */
const AGENT_FIELDS_WHITELIST = [
  // 标识与归属
  "id",
  "workspaceId",
  // 基本信息
  "name",
  "role",
  "description",
  "status",
  "source",
  "category", // JSON 字符串 → 反序列化为数组
  "industryId",
  "templateId",
  // 标准编队主/子层级（2026-10-17 套餐对齐）
  "parentAgentId",
  // 绑定关系
  "bindSkills", // JSON 字符串 → 反序列化为数组
  "bindConnectors", // JSON 字符串 → 反序列化为数组
  // 治理配置
  "memoryPermission",
  "harnessVersion",
  "automationLevel",
  "canDo", // JSON 字符串 → 反序列化为数组
  "cannotDo", // JSON 字符串 → 反序列化为数组
  "statsJson", // JSON 字符串 → 反序列化为对象
  // 时间戳
  "lastActive",
  "createdAt",
  "updatedAt",
  // B16 v3.5 治理派生字段
  "harnessStatus",
  "riskLevel",
  "activeCanaryId",
  "latestProposalId",
  "latestProposalStatus",
  "policySnapshotVersion",
  "auditTraceId",
  "leaseStatus",
  "runtimeHealth",
  "externalPluginHooks",
  "harnessConfigJson",
] as const

/**
 * 序列化 Agent 数据库记录：
 *   1. 仅输出 AGENT_FIELDS_WHITELIST 中声明的字段（白名单脱敏）
 *   2. 将 category / bindSkills / bindConnectors / canDo / cannotDo / statsJson
 *      六个 JSON 字符串字段反序列化为对应的 TS 类型
 *
 * 注意：statsJson（数据库字段名）映射为 stats（前端 Agent 类型字段名），
 * 同时保留 statsJson 以保证列表页等已使用 statsJson 的地方不中断。
 */
export function serializeAgent(agent: Record<string, unknown>) {
  const stats = parseJsonField(agent.statsJson as string, {})

  const picked: Record<string, unknown> = {}
  for (const key of AGENT_FIELDS_WHITELIST) {
    if (key in agent) {
      picked[key] = agent[key]
    }
  }

  return {
    ...picked,
    category: parseJsonField(agent.category as string, []),
    bindSkills: parseJsonField(agent.bindSkills as string, []),
    bindConnectors: parseJsonField(agent.bindConnectors as string, []),
    canDo: parseJsonField(agent.canDo as string, []),
    cannotDo: parseJsonField(agent.cannotDo as string, []),
    statsJson: stats,
    stats,
    externalPluginHooks: parseJsonField(agent.externalPluginHooks as string, []),
    harnessConfig: parseJsonField(agent.harnessConfigJson as string, {}),
  }
}
