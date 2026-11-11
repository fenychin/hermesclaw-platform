/**
 * 部署形态与修复能力门禁（PR-3）
 *
 * 三种形态（与产品形态一一对应）：
 * - cloud      官方通用 web 云端版：多租户共享底座，**默认关闭修复**
 * - enterprise 企业定制 · 独立服务器部署（os.acadai.cn 属此类）
 * - local      企业定制 · 本地安装版
 *
 * 门禁采用**双信号**：
 *   运行期 DEPLOYMENT_PROFILE  +  构建期 BUILD_EDITION（next.config env 内联）
 * 两者必须一致且均属 {enterprise, local}。只改环境变量无法打开修复通道。
 *
 * 另有三条与形态无关的硬校验（执行器最内层，防新增调用方绕过）：
 *   1. 目标 workspaceId === 上下文 workspaceId
 *   2. 拒绝 SYSTEM_WORKSPACE_ID
 *   3. 拒绝全局对象（workspaceId 为空 / Orrix* 契约对象）
 */
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace";

export type DeploymentProfile = "cloud" | "enterprise" | "local";

const REPAIR_ALLOWED_PROFILES: ReadonlySet<DeploymentProfile> = new Set([
  "enterprise",
  "local",
]);

/** 每工作区每日修复次数上限（防抖振与滥用） */
export const REPAIR_DAILY_QUOTA = 5;
/** 推广后自动复检窗口 */
export const REPAIR_POSTCHECK_WINDOW_MS = 15 * 60 * 1000;
/** 连续失败达到该次数后熔断（后续修复直接拒绝） */
export const REPAIR_FAILURE_CIRCUIT_THRESHOLD = 3;
/** 熔断统计窗口 */
export const REPAIR_FAILURE_WINDOW_MS = 60 * 60 * 1000;
/** 沙盒有效期 */
export const SANDBOX_TTL_MS = 2 * 60 * 60 * 1000;
/** beforeSnapshot 保留时长（回滚与审计） */
export const REPAIR_SNAPSHOT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function normalizeProfile(raw: string | undefined): DeploymentProfile {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "enterprise" || value === "local" || value === "cloud") {
    return value;
  }
  // 缺省/非法值一律按 cloud 处理（fail-closed）
  return "cloud";
}

/** 运行期形态（运维可改，因此单独使用不可信） */
export function getDeploymentProfile(): DeploymentProfile {
  return normalizeProfile(process.env.DEPLOYMENT_PROFILE);
}

/**
 * 构建期形态（next.config `env` 内联）。
 *
 * 注意：在 vitest / 脚本环境下该值为运行时读取，测试可覆盖；
 * 在 next build 产物中已被替换为字面量，运行时改环境变量不生效。
 */
export function getBuildEdition(): DeploymentProfile {
  return normalizeProfile(process.env.BUILD_EDITION);
}

/** 全局 kill switch（企业运维一键关停） */
export function isConfigDoctorRepairDisabled(): boolean {
  const raw = (process.env.CONFIG_DOCTOR_DISABLED ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export interface RepairGateResult {
  enabled: boolean;
  /** 关闭原因（结构化返回给调用方，不抛错） */
  reason?:
    | "KILL_SWITCH"
    | "PROFILE_NOT_ALLOWED"
    | "BUILD_SIGNAL_MISMATCH";
  deploymentProfile: DeploymentProfile;
  buildEdition: DeploymentProfile;
}

/**
 * 修复能力总门禁。诊断不受影响（诊断恒可用）。
 */
export function evaluateRepairGate(): RepairGateResult {
  const deploymentProfile = getDeploymentProfile();
  const buildEdition = getBuildEdition();

  if (isConfigDoctorRepairDisabled()) {
    return { enabled: false, reason: "KILL_SWITCH", deploymentProfile, buildEdition };
  }
  if (!REPAIR_ALLOWED_PROFILES.has(deploymentProfile)) {
    return { enabled: false, reason: "PROFILE_NOT_ALLOWED", deploymentProfile, buildEdition };
  }
  // 双信号必须一致：防「云端实例上改一行 env」打开修复通道
  if (deploymentProfile !== buildEdition) {
    return { enabled: false, reason: "BUILD_SIGNAL_MISMATCH", deploymentProfile, buildEdition };
  }
  return { enabled: true, deploymentProfile, buildEdition };
}

export function isRepairEnabled(): boolean {
  return evaluateRepairGate().enabled;
}

export class RepairScopeViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RepairScopeViolationError";
  }
}

/**
 * 作用域硬校验（与部署形态正交，任何形态都生效）。
 *
 * 必须在执行器最内层调用（紧邻写操作），不得只在路由层校验。
 */
export function assertRepairScope(targetWorkspaceId: string, contextWorkspaceId: string): void {
  if (!targetWorkspaceId) {
    throw new RepairScopeViolationError("修复目标缺少 workspaceId（拒绝全局对象）");
  }
  if (targetWorkspaceId === SYSTEM_WORKSPACE_ID) {
    throw new RepairScopeViolationError("禁止修改系统工作区对象");
  }
  if (targetWorkspaceId !== contextWorkspaceId) {
    throw new RepairScopeViolationError("修复目标不属于当前工作区");
  }
}
