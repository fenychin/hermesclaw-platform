/**
 * 契约版本常量集中管理（P1-6 修复）
 *
 * 版本格式：统一采用语义化版本字符串 "MAJOR.MINOR.PATCH"
 * 变更规则：
 *   - MAJOR：破坏性契约变更（字段删除/类型变更）
 *   - MINOR：向后兼容的功能新增（新增可选字段）
 *   - PATCH：向后兼容的修复
 *
 * 变更记录：
 *   - v0.1.0：初始草稿
 *   - v0.2.0：ConnectorLease 新增 traceId / approvalSnapshotId / policySnapshotVersion
 *   - v1.0.0：MVP 发布版本
 *   - v1.1.0：M11 Phase 1 记忆域五契约新增（MEMORY_CAPTURE / MEMORY_SEARCH /
 *     MEMORY_DISTILL / SKILL_FORGE / CRON_CONTINUITY，MINOR 纯新增零破坏）
 */

/** ConnectorLease 契约版本（含 traceId/approvalSnapshotId/policySnapshotVersion） */
export const CONNECTOR_LEASE_CONTRACT_VERSION = "0.2.0"

/** TaskEnvelope 契约版本 */
export const TASK_ENVELOPE_CONTRACT_VERSION = "1.0.0"

/** Capability Registry 契约版本 */
export const CAPABILITY_REGISTRY_CONTRACT_VERSION = "1.0.0"

/** Email Connector 契约版本 */
export const EMAIL_CONNECTOR_CONTRACT_VERSION = "1.0.0"

/** OpenClaw Adapter 契约版本 */
export const OPENCLAW_ADAPTER_CONTRACT_VERSION = "1.0.0"

/** Hermes Adapter 契约版本（M11 Phase 1：记忆域五契约新增，MINOR 纯新增零破坏） */
export const HERMES_ADAPTER_CONTRACT_VERSION = "1.1.0"

/** Industry Pack Loader 契约版本 */
export const PACK_LOADER_CONTRACT_VERSION = "2.0.0"

/** Orchestrator 契约版本 */
export const ORCHESTRATOR_CONTRACT_VERSION = "1.0.0"

/** Runtime Engine 契约版本 */
export const RUNTIME_ENGINE_CONTRACT_VERSION = "1.0.0"

/** Runtime Lease 契约版本 */
export const RUNTIME_LEASE_CONTRACT_VERSION = "1.0.0"

/** Provider 默认版本 */
export const DEFAULT_PROVIDER_VERSION = "1.0.0"
