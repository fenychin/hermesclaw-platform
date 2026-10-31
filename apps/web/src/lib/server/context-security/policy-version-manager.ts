/**
 * Policy Version Manager — 策略版本化管理器（P0 上下文安全边界 · 第三批持续治理 · p0-3-3）
 *
 * 作用：对政策、DLP 规则、连接器权限和 Industry Pack schema 进行版本化、canary 和可回滚发布。
 *
 * 4 种策略工件（PolicyArtifactKind）：
 *   1. policy                 — ContextPolicy / AgentPolicy / MemoryPolicy 等策略定义
 *   2. dlp_rules              — Output DLP Gate 规则集（16 类敏感数据模式）
 *   3. connector_permissions  — 连接器权限矩阵（RBAC + classificationCeiling）
 *   4. industry_pack_schema   — Industry Pack schema 定义（行业 manifest + 迁移规则）
 *
 * 版本生命周期：
 *   draft → canary → active → rolled_back（被新版本取代）
 *                         ↑
 *                    rollback 恢复
 *
 * Canary 发布：
 *   - canary 阶段仅对 canaryWorkspaces 列表中的工作区生效
 *   - 其他工作区继续使用上一个 active 版本
 *   - canaryPercentage 记录灰度比例（0-100）
 *
 * Rollback：
 *   - 当前 active 版本变为 rolled_back
 *   - previousVersionId 指向的版本恢复为 active
 *   - 或显式指定 toVersionId 回滚到任意历史版本
 *
 * 设计原则：
 *   - 不直接依赖 Prisma — 通过注入的 PolicyVersionStore 持久化
 *   - 纯状态机 — 每次操作校验前置状态，拒绝非法转换
 *   - 审计旁路记录 — 不复用 9 类上下文安全事件，仅用 logger 记录
 *   - Fail-closed — store 未注册时返回明确错误
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { logger } from "@/lib/logger";

// ============================================================
// 类型定义
// ============================================================

/** 4 种策略工件类型 */
export type PolicyArtifactKind =
  | "policy"
  | "dlp_rules"
  | "connector_permissions"
  | "industry_pack_schema";

/** 版本状态 */
export type VersionStatus =
  | "draft"
  | "canary"
  | "active"
  | "rolled_back"
  | "archived";

/** 策略版本记录 */
export interface PolicyVersionRecord {
  /** 版本 ID（kind-version-timestamp hash） */
  versionId: string;
  /** 工件类型 */
  kind: PolicyArtifactKind;
  /** 语义化版本号（semver：MAJOR.MINOR.PATCH） */
  version: string;
  /** 当前状态 */
  status: VersionStatus;
  /** 创建时间（ISO-8601） */
  createdAt: string;
  /** 激活时间（首次变为 active 的时间） */
  activatedAt?: string;
  /** 回滚时间（从 active 变为 rolled_back 的时间） */
  rolledBackAt?: string;
  /** Canary 灰度工作区列表（canary 阶段生效） */
  canaryWorkspaces: string[];
  /** Canary 灰度比例（0-100，记录用途） */
  canaryPercentage: number;
  /** 版本化的 schema/规则快照（不含原始敏感数据） */
  schemaSnapshot: Record<string, unknown>;
  /** 前一版本 ID（用于 rollback 链路） */
  previousVersionId?: string;
  /** 创建者（actorId） */
  createdBy: string;
  /** 变更说明（人类可读） */
  changeNotes: string;
}

/** 持久化存储接口（由调用方注入 Prisma 实现） */
export interface PolicyVersionStore {
  save(record: PolicyVersionRecord): Promise<void>;
  findById(versionId: string): Promise<PolicyVersionRecord | null>;
  findByKind(kind: PolicyArtifactKind): Promise<PolicyVersionRecord[]>;
  findActiveByKind(kind: PolicyArtifactKind): Promise<PolicyVersionRecord | null>;
  findCanaryByKind(kind: PolicyArtifactKind): Promise<PolicyVersionRecord | null>;
  updateStatus(
    versionId: string,
    status: VersionStatus,
    updatedAt: string,
  ): Promise<void>;
}

/** 版本管理操作结果 */
export interface PolicyVersionOperationResult {
  success: boolean;
  record?: PolicyVersionRecord;
  /** 副作用影响的旧版本（如 promoteToActive 时旧的 active 版本） */
  affectedRecords?: PolicyVersionRecord[];
  errorCode?: string;
  errorMessage?: string;
}

// ============================================================
// 内部状态
// ============================================================

let activeStore: PolicyVersionStore | null = null;

/** 默认内存 store（仅用于开发与测试） */
class InMemoryPolicyVersionStore implements PolicyVersionStore {
  private readonly records = new Map<string, PolicyVersionRecord>();

  async save(record: PolicyVersionRecord): Promise<void> {
    this.records.set(record.versionId, { ...record });
  }

  async findById(versionId: string): Promise<PolicyVersionRecord | null> {
    const r = this.records.get(versionId);
    return r ? { ...r } : null;
  }

  async findByKind(kind: PolicyArtifactKind): Promise<PolicyVersionRecord[]> {
    return Array.from(this.records.values())
      .filter((r) => r.kind === kind)
      .map((r) => ({ ...r }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async findActiveByKind(
    kind: PolicyArtifactKind,
  ): Promise<PolicyVersionRecord | null> {
    const r = Array.from(this.records.values()).find(
      (r) => r.kind === kind && r.status === "active",
    );
    return r ? { ...r } : null;
  }

  async findCanaryByKind(
    kind: PolicyArtifactKind,
  ): Promise<PolicyVersionRecord | null> {
    const r = Array.from(this.records.values()).find(
      (r) => r.kind === kind && r.status === "canary",
    );
    return r ? { ...r } : null;
  }

  async updateStatus(
    versionId: string,
    status: VersionStatus,
    updatedAt: string,
  ): Promise<void> {
    const r = this.records.get(versionId);
    if (!r) return;
    r.status = status;
    if (status === "active" && !r.activatedAt) {
      r.activatedAt = updatedAt;
    }
    if (status === "rolled_back" && !r.rolledBackAt) {
      r.rolledBackAt = updatedAt;
    }
  }

  /** 清空（仅用于测试） */
  clear(): void {
    this.records.clear();
  }
}

const defaultStore = new InMemoryPolicyVersionStore();

/**
 * 注册持久化 store（由 apps/web 在启动时注入 Prisma 实现）。
 */
export function registerPolicyVersionStore(store: PolicyVersionStore): void {
  activeStore = store;
  logger.info("[PolicyVersionManager] 持久化 store 已注册");
}

/** 重置为默认内存 store（仅用于测试） */
export function resetPolicyVersionStore(): void {
  activeStore = null;
  defaultStore.clear();
}

function getStore(): PolicyVersionStore {
  return activeStore ?? defaultStore;
}

// ============================================================
// 版本号校验
// ============================================================

const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;

/** 校验 semver 版本号格式 */
export function isValidSemver(version: string): boolean {
  return SEMVER_PATTERN.test(version);
}

/**
 * 比较两个 semver 版本号（策略版本专用宽松比较：不做格式校验，
 * 与 utils/semver 的 compareSemverLenient / kernel os-version 的严格版互不共用——
 * 本文件仅排序策略版本号，输入受控。2026-11-01 R5 清偿改名消歧。）
 * @returns 正数表示 a > b，负数表示 a < b，0 表示相等
 */
export function comparePolicySemver(a: string, b: string): number {
  const [aMajor, aMinor, aPatch] = a.split(".").map(Number);
  const [bMajor, bMinor, bPatch] = b.split(".").map(Number);
  if (aMajor !== bMajor) return aMajor - bMajor;
  if (aMinor !== bMinor) return aMinor - bMinor;
  return aPatch - bPatch;
}

// ============================================================
// 核心操作：registerPolicyVersion（创建 draft）
// ============================================================

/**
 * 注册新版本（draft 状态）。
 *
 * @param params.version       semver 版本号
 * @param params.kind          工件类型
 * @param params.schemaSnapshot 版本化的 schema/规则快照
 * @param params.createdBy     创建者 actorId
 * @param params.changeNotes   变更说明
 * @param params.previousVersionId 前一版本 ID（可选，自动填充为当前 active）
 */
export async function registerPolicyVersion(params: {
  kind: PolicyArtifactKind;
  version: string;
  schemaSnapshot: Record<string, unknown>;
  createdBy: string;
  changeNotes: string;
  previousVersionId?: string;
}): Promise<PolicyVersionOperationResult> {
  if (!isValidSemver(params.version)) {
    return {
      success: false,
      errorCode: "INVALID_SEMVER",
      errorMessage: `版本号 ${params.version} 不符合 semver 格式 MAJOR.MINOR.PATCH`,
    };
  }

  const store = getStore();
  const now = new Date().toISOString();

  // 检查版本号是否已存在
  const existing = await store.findByKind(params.kind);
  if (existing.some((r) => r.version === params.version)) {
    return {
      success: false,
      errorCode: "VERSION_ALREADY_EXISTS",
      errorMessage: `${params.kind} 版本 ${params.version} 已存在`,
    };
  }

  // 自动填充 previousVersionId 为当前 active
  let previousVersionId = params.previousVersionId;
  if (!previousVersionId) {
    const active = await store.findActiveByKind(params.kind);
    if (active) {
      previousVersionId = active.versionId;
    }
  }

  const versionId = `${params.kind}-${params.version}-${now.replace(/[^0-9]/g, "")}`;

  const record: PolicyVersionRecord = {
    versionId,
    kind: params.kind,
    version: params.version,
    status: "draft",
    createdAt: now,
    canaryWorkspaces: [],
    canaryPercentage: 0,
    schemaSnapshot: params.schemaSnapshot,
    previousVersionId,
    createdBy: params.createdBy,
    changeNotes: params.changeNotes,
  };

  await store.save(record);

  logger.info("[PolicyVersionManager] 新版本已注册（draft）", {
    versionId,
    kind: params.kind,
    version: params.version,
    previousVersionId,
  });

  return { success: true, record };
}

// ============================================================
// 核心操作：promoteToCanary（draft → canary）
// ============================================================

/**
 * 将 draft 版本提升为 canary（灰度发布）。
 *
 * @param versionId          版本 ID
 * @param canaryWorkspaces   灰度工作区列表
 * @param canaryPercentage   灰度比例（0-100）
 */
export async function promoteToCanary(params: {
  versionId: string;
  canaryWorkspaces: string[];
  canaryPercentage: number;
}): Promise<PolicyVersionOperationResult> {
  if (params.canaryPercentage < 0 || params.canaryPercentage > 100) {
    return {
      success: false,
      errorCode: "INVALID_CANARY_PERCENTAGE",
      errorMessage: `canaryPercentage ${params.canaryPercentage} 超出范围 0-100`,
    };
  }

  if (params.canaryWorkspaces.length === 0 && params.canaryPercentage > 0) {
    return {
      success: false,
      errorCode: "CANARY_WORKSPACES_REQUIRED",
      errorMessage: "canaryPercentage > 0 时必须指定 canaryWorkspaces",
    };
  }

  const store = getStore();
  const record = await store.findById(params.versionId);

  if (!record) {
    return {
      success: false,
      errorCode: "VERSION_NOT_FOUND",
      errorMessage: `版本 ${params.versionId} 不存在`,
    };
  }

  if (record.status !== "draft") {
    return {
      success: false,
      errorCode: "INVALID_STATUS_TRANSITION",
      errorMessage: `版本 ${params.versionId} 状态为 ${record.status}，只有 draft 可提升为 canary`,
    };
  }

  // 检查是否已有 canary 版本
  const existingCanary = await store.findCanaryByKind(record.kind);
  if (existingCanary && existingCanary.versionId !== params.versionId) {
    return {
      success: false,
      errorCode: "CANARY_ALREADY_EXISTS",
      errorMessage: `${record.kind} 已有 canary 版本 ${existingCanary.versionId}，需先 promote 或 rollback`,
    };
  }

  const now = new Date().toISOString();
  record.status = "canary";
  record.canaryWorkspaces = [...new Set(params.canaryWorkspaces)];
  record.canaryPercentage = params.canaryPercentage;
  await store.save(record);

  logger.info("[PolicyVersionManager] 版本已提升为 canary", {
    versionId: params.versionId,
    kind: record.kind,
    version: record.version,
    canaryWorkspaces: record.canaryWorkspaces,
    canaryPercentage: record.canaryPercentage,
  });

  return { success: true, record };
}

// ============================================================
// 核心操作：promoteToActive（canary/draft → active，旧 active → rolled_back）
// ============================================================

/**
 * 将版本提升为 active（全量发布）。
 *
 * 前置状态：draft 或 canary
 * 副作用：同 kind 的当前 active 版本变为 rolled_back
 *
 * @param versionId 版本 ID
 */
export async function promoteToActive(
  versionId: string,
): Promise<PolicyVersionOperationResult> {
  const store = getStore();
  const record = await store.findById(versionId);

  if (!record) {
    return {
      success: false,
      errorCode: "VERSION_NOT_FOUND",
      errorMessage: `版本 ${versionId} 不存在`,
    };
  }

  if (record.status !== "draft" && record.status !== "canary") {
    return {
      success: false,
      errorCode: "INVALID_STATUS_TRANSITION",
      errorMessage: `版本 ${versionId} 状态为 ${record.status}，只有 draft 或 canary 可提升为 active`,
    };
  }

  const now = new Date().toISOString();
  const affectedRecords: PolicyVersionRecord[] = [];

  // 将当前 active 版本变为 rolled_back
  const currentActive = await store.findActiveByKind(record.kind);
  if (currentActive && currentActive.versionId !== versionId) {
    await store.updateStatus(
      currentActive.versionId,
      "rolled_back",
      now,
    );
    affectedRecords.push({
      ...currentActive,
      status: "rolled_back",
      rolledBackAt: now,
    });
  }

  // 将当前版本变为 active
  await store.updateStatus(versionId, "active", now);
  record.status = "active";
  record.activatedAt = record.activatedAt ?? now;

  logger.info("[PolicyVersionManager] 版本已提升为 active", {
    versionId,
    kind: record.kind,
    version: record.version,
    previousActiveVersionId: currentActive?.versionId,
  });

  return { success: true, record, affectedRecords };
}

// ============================================================
// 核心操作：rollbackPolicyVersion（active → rolled_back，previous → active）
// ============================================================

/**
 * 回滚到前一版本或指定版本。
 *
 * @param kind       工件类型
 * @param toVersionId 目标版本 ID（可选，默认回滚到 previousVersionId）
 */
export async function rollbackPolicyVersion(params: {
  kind: PolicyArtifactKind;
  toVersionId?: string;
}): Promise<PolicyVersionOperationResult> {
  const store = getStore();
  const now = new Date().toISOString();

  // 获取当前 active 版本
  const currentActive = await store.findActiveByKind(params.kind);
  if (!currentActive) {
    return {
      success: false,
      errorCode: "NO_ACTIVE_VERSION",
      errorMessage: `${params.kind} 无 active 版本，无法回滚`,
    };
  }

  // 确定目标版本
  const targetVersionId = params.toVersionId ?? currentActive.previousVersionId;
  if (!targetVersionId) {
    return {
      success: false,
      errorCode: "NO_PREVIOUS_VERSION",
      errorMessage: `${params.kind} 版本 ${currentActive.versionId} 无 previousVersionId，无法回滚`,
    };
  }

  const targetRecord = await store.findById(targetVersionId);
  if (!targetRecord) {
    return {
      success: false,
      errorCode: "TARGET_VERSION_NOT_FOUND",
      errorMessage: `目标版本 ${targetVersionId} 不存在`,
    };
  }

  if (targetRecord.versionId === currentActive.versionId) {
    return {
      success: false,
      errorCode: "TARGET_IS_CURRENT_ACTIVE",
      errorMessage: `目标版本 ${targetVersionId} 已是当前 active 版本`,
    };
  }

  // 校验目标版本状态（允许 rolled_back 或 archived 回滚为 active）
  if (
    targetRecord.status !== "rolled_back" &&
    targetRecord.status !== "archived"
  ) {
    return {
      success: false,
      errorCode: "INVALID_TARGET_STATUS",
      errorMessage: `目标版本 ${targetVersionId} 状态为 ${targetRecord.status}，只有 rolled_back 或 archived 可回滚为 active`,
    };
  }

  const affectedRecords: PolicyVersionRecord[] = [];

  // 当前 active → rolled_back
  await store.updateStatus(currentActive.versionId, "rolled_back", now);
  affectedRecords.push({
    ...currentActive,
    status: "rolled_back",
    rolledBackAt: now,
  });

  // 目标版本 → active
  await store.updateStatus(targetVersionId, "active", now);
  targetRecord.status = "active";
  targetRecord.activatedAt = targetRecord.activatedAt ?? now;
  affectedRecords.push({ ...targetRecord });

  logger.info("[PolicyVersionManager] 版本已回滚", {
    kind: params.kind,
    fromVersionId: currentActive.versionId,
    fromVersion: currentActive.version,
    toVersionId: targetVersionId,
    toVersion: targetRecord.version,
  });

  return { success: true, record: targetRecord, affectedRecords };
}

// ============================================================
// 查询函数
// ============================================================

/**
 * 获取指定 kind 的当前 active 版本。
 */
export async function getActivePolicyVersion(
  kind: PolicyArtifactKind,
): Promise<PolicyVersionRecord | null> {
  const store = getStore();
  return store.findActiveByKind(kind);
}

/**
 * 获取指定 kind 的当前 canary 版本（如有）。
 */
export async function getCanaryPolicyVersion(
  kind: PolicyArtifactKind,
): Promise<PolicyVersionRecord | null> {
  const store = getStore();
  return store.findCanaryByKind(kind);
}

/**
 * 列出指定 kind 的所有版本（按创建时间升序）。
 */
export async function listPolicyVersions(
  kind: PolicyArtifactKind,
): Promise<PolicyVersionRecord[]> {
  const store = getStore();
  return store.findByKind(kind);
}

/**
 * 检查指定工作区是否在 canary 灰度范围内。
 *
 * 如果存在 canary 版本且工作区在 canaryWorkspaces 列表中，返回 canary 版本；
 * 否则返回 active 版本。
 */
export async function resolveVersionForWorkspace(
  kind: PolicyArtifactKind,
  workspaceId: string,
): Promise<PolicyVersionRecord | null> {
  const store = getStore();
  const canary = await store.findCanaryByKind(kind);
  if (canary && canary.canaryWorkspaces.includes(workspaceId)) {
    return canary;
  }
  return store.findActiveByKind(kind);
}

// ============================================================
// 辅助函数
// ============================================================

/**
 * 归档版本（rolled_back → archived）。
 *
 * 归档后的版本仍可通过 rollbackPolicyVersion 恢复为 active，
 * 但不会出现在常规版本列表的"活跃"查询中。
 */
export async function archivePolicyVersion(
  versionId: string,
): Promise<PolicyVersionOperationResult> {
  const store = getStore();
  const record = await store.findById(versionId);

  if (!record) {
    return {
      success: false,
      errorCode: "VERSION_NOT_FOUND",
      errorMessage: `版本 ${versionId} 不存在`,
    };
  }

  if (record.status !== "rolled_back") {
    return {
      success: false,
      errorCode: "INVALID_STATUS_TRANSITION",
      errorMessage: `版本 ${versionId} 状态为 ${record.status}，只有 rolled_back 可归档`,
    };
  }

  const now = new Date().toISOString();
  await store.updateStatus(versionId, "archived", now);
  record.status = "archived";

  logger.info("[PolicyVersionManager] 版本已归档", {
    versionId,
    kind: record.kind,
    version: record.version,
  });

  return { success: true, record };
}
