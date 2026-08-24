/**
 * Supermemory Adapter Stub —— 第三方 Supermemory 集成适配器（§L.12 批次 C P2.3）
 *
 * 状态：M11.2 仅契约定义 + 状态查询 stub，未集成 Supermemory SDK
 *
 * 责任：
 * - 暴露 getStatus()：返回当前实现阶段
 * - 暴露 ingest() / retrieve()：当前直接返回 unavailable + 降级提示
 * - 集成方必须先 getStatus() 检查 available=false 时降级到本地 MemoryService
 *
 * 三域归属：
 * - 本文件是 Hermes 控制域的"客户端封装"（SDK 调用层）
 * - 实际 HTTP 调用在 M12 通过 packages/openclaw-adapter/src/supermemory-client.ts 暴露
 *
 * M12 升级路径：
 * 1. 实现 packages/openclaw-adapter/src/supermemory-client.ts（OpenClaw 层 HTTP）
 * 2. 在本 adapter 中调用 client
 * 3. 配置 SUPERMEMORY_API_KEY 环境变量
 * 4. 在 MemoryService.createMemory 钩子中触发 ingest
 *
 * @module apps/web
 */

import type {
  SupermemoryAdapterStatus,
  SupermemoryIngestInput,
  SupermemoryIngestResult,
  SupermemoryRetrieveInput,
  SupermemoryRetrieveResult,
} from "@orrix/agent-os/event-contracts"

// ============================================================
// 适配器实现（设计-only）
// ============================================================

/**
 * 获取 Supermemory Adapter 状态
 */
export async function getSupermemoryStatus(): Promise<SupermemoryAdapterStatus> {
  // M11.2 阶段：设计-only，未集成 SDK
  return {
    available: false,
    sdkInstalled: false,
    apiKeyConfigured: Boolean(process.env.SUPERMEMORY_API_KEY),
    version: "0.1.0-draft",
    implementationStage: "design-only",
  }
}

/**
 * 摄入一条记忆到 Supermemory（设计-only 阶段直接返回 unavailable）
 */
export async function ingestToSupermemory(
  _input: SupermemoryIngestInput,
): Promise<SupermemoryIngestResult> {
  return {
    status: "degraded",
    errorCode: "SDK_NOT_INSTALLED",
    reason: "Supermemory SDK 未集成（M11.2 阶段 0%）",
    nextStep: "M12 升级：在 packages/openclaw-adapter/src/supermemory-client.ts 实现 HTTP 调用",
    degradedToLocal: true,
  }
}

/**
 * 从 Supermemory 检索记忆（设计-only 阶段直接返回 local-fallback）
 */
export async function retrieveFromSupermemory(
  _input: SupermemoryRetrieveInput,
): Promise<SupermemoryRetrieveResult> {
  return {
    status: "degraded",
    entries: [],
    mode: "local-fallback",
    reason: "Supermemory SDK 未集成，调用方应降级到本地 MemoryService.retrieveTopK",
    nextStep: "M12 升级：实现 packages/openclaw-adapter/src/supermemory-client.ts",
  }
}

// ============================================================
// 工厂
// ============================================================

export const SupermemoryAdapter = {
  getStatus: getSupermemoryStatus,
  ingest: ingestToSupermemory,
  retrieve: retrieveFromSupermemory,
}
