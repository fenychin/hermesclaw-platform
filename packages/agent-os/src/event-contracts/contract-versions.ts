/**
 * 契约版本集中注册表（MVP 发布前修复）
 *
 * 三域归属：event-contracts（跨域共享底层）
 *
 * 设计意图：
 *   - 所有契约版本常量在此单源注册，便于审计与版本升级
 *   - 提供版本清单查询接口，支持运行时兼容性检查
 *   - 统一版本号格式为 semver（X.Y.Z），修复历史 "1.0" / "2.0" 等非规范版本
 *
 * AGENTS.md §3.1 核心契约对象 / CLAUDE.md §2.2 Contract-First
 */

/**
 * 契约版本清单 — 所有跨域契约对象的当前版本。
 *
 * 维护规则：
 *   - 修改任意契约 schema 字段时，必须同步递增对应版本号
 *   - 新增契约对象时，必须在此注册
 *   - 版本号必须为 semver 格式（X.Y.Z），符合 VersionSchema
 */
export const CONTRACT_VERSIONS = {
  // 基础
  CONTRACT: "1.0.0",
  RUNTIME_POOL: "1.0.0",
  // ORRIX OS 版本口径与兼容门禁（B2）
  OS_API: "1.0.0",
  OS_VERSION: "0.1.0",
  API_ERROR: "1.0.0",
  RELIABILITY: "1.0.0",
  // 包运行时契约（B3.1；v1.1.0 增加 BigInt/Decimal/Bytes 列类型）
  PACK_RUNTIME: "1.1.0",

  // 核心运行时契约（AGENTS §3.1）
  TASK_ENVELOPE: "1.0.0",
  EXECUTION_EVENT: "1.0.0",
  ACTION_RECEIPT: "1.0.0",
  EXECUTION_SUMMARY: "1.0.0",
  CAPABILITY_REGISTRATION: "1.0.0",
  CONNECTOR_LEASE: "1.0.0",
  HUMAN_APPROVAL_CHECKPOINT: "1.0.0",

  // Harness 进化闭环
  HARNESS_PROPOSAL: "1.0.0",
  HARNESS_BUNDLE: "1.0.0",
  EVOLUTION_PROPOSAL: "1.0.0",
  EVALUATION_REPORT: "1.0.0",
  EXECUTION_PROPOSAL: "1.0.0",

  // 行业包（B2 起 manifest schema 升至 1.3.0：compatibleOsVersion 双读）
  INDUSTRY_MANIFEST: "1.3.0",
  INDUSTRY_INTEL_SNAPSHOT: "1.0.0",
  // MANIFEST_SCHEMA_VERSION 保持 "1.0"（与现有 manifest.yaml 数据兼容，validateManifest 使用 !== 比较）
  MANIFEST_SCHEMA: "1.0",

  // 沙盒与场景
  SANDBOX_SCENARIO_REQUEST: "1.0.0",
  SCENARIO_RESULT: "1.0.0",

  // SSE / 流式
  INTEL_SSE_EVENT: "1.0.0",
  ANSWER_COMPOSITION: "1.0.0",
  ANSWER_STREAM: "1.0.0",

  // 可观测性
  PERF_EVENT: "1.0.0",
  CHANNEL_METADATA: "1.0.0",
  DASHBOARD_CONFIG: "1.0.0",

  // 搜索 / 研究
  SEARCH_CONTRACT: "1.0.0",
  // RESEARCH_REPORT_V2_VERSION 保持 "2.0"（作为 z.literal 数据字段值使用，不改以兼容历史数据）
  RESEARCH_REPORT_V2: "2.0",

  // 投影
  RESEARCH_PROJECTION: "1.0.0",
  CONVERSATION_PROJECTION: "1.5.0",

  // 记忆与技能
  SKILL_DRAFT: "0.1.0",
  MEMORY_REVISION: "0.1.0",
  SUPERMEMORY: "0.1.0",
  // M11 Phase 1 记忆域五契约（HERMES_ADAPTER_CONTRACT 1.0.0 → 1.1.0）
  MEMORY_CAPTURE: "1.0.0",
  MEMORY_SEARCH: "1.0.0",
  MEMORY_DISTILL: "0.1.0",
  SKILL_FORGE: "0.1.0",
  CRON_CONTINUITY: "0.1.0",

  // Artifact
  // ARTIFACT_*_EVENT_VERSION 保持 "1.0"（作为 z.literal 数据字段值使用，不改以兼容历史数据）
  ARTIFACT_CREATED_EVENT: "1.0",
  ARTIFACT_FAILED_EVENT: "1.0",

  // Agent 通信
  AGENT_MESSAGE_PROTOCOL: "1.0.0",

  // 上下文安全
  CONTEXT_SECURITY: "1.1.0",
} as const

/**
 * 获取所有契约版本的只读快照。
 * 用于运行时兼容性检查、健康度上报、版本对齐审计。
 */
export function listContractVersions(): Record<string, string> {
  return { ...CONTRACT_VERSIONS }
}

/**
 * 校验指定契约的版本号是否符合 semver 格式。
 * 用于部署前自检。
 */
export function validateContractVersion(name: keyof typeof CONTRACT_VERSIONS): boolean {
  const v = CONTRACT_VERSIONS[name]
  return /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(v)
}

/**
 * 全量校验所有契约版本号。
 * @returns 不符合 semver 的契约名列表（空数组表示全部通过）
 */
export function validateAllContractVersions(): string[] {
  const invalid: string[] = []
  for (const [name, version] of Object.entries(CONTRACT_VERSIONS)) {
    if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(version)) {
      invalid.push(`${name}=${version}`)
    }
  }
  return invalid
}
