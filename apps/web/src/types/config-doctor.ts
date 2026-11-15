/**
 * 配置体检卡片的客户端数据结构（PR-1.5 / D-3）
 *
 * 数据全部来自服务端 `config-doctor` 工具结果中的 `card` 投影：
 * 已过 zod strict schema 源侧脱敏，不含环境变量名 / 源码路径 / 表名 / API 路由 / 凭据。
 *
 * detailLevel：
 * - `full`    ADMIN/OWNER：含配置键与当前/期望值提示
 * - `summary` 其他角色：仅保留问题描述与建议动作（技术明细收敛到治理控制台）
 */
export type ConfigDoctorDetailLevel = "full" | "summary";

export type ConfigDoctorSeverity = "info" | "low" | "medium" | "high";
export type ConfigDoctorState = "healthy" | "degraded" | "transient" | "unknown";

export interface ConfigDoctorCardFinding {
  /** 服务端发现 ID（不透明标识，用于发起修复提案） */
  findingId: string;
  domain: string;
  faultCode: string;
  severity: ConfigDoctorSeverity;
  state: ConfigDoctorState;
  title: string;
  detail: string;
  suggestedAction: string;
  /** 是否提供安全修复 op（且当前部署形态允许修复） */
  repairable: boolean;
  /** 仅 detailLevel=full 时存在 */
  configKey?: string | null;
  /** 仅 detailLevel=full 时存在 */
  current?: string | null;
  /** 仅 detailLevel=full 时存在 */
  expected?: string | null;
}

export interface ConfigDoctorCardData {
  runId: string;
  generatedAt: string;
  detailLevel: ConfigDoctorDetailLevel;
  probeTotal?: number;
  probeSucceeded?: number;
  summary: Record<ConfigDoctorState, number>;
  findings: ConfigDoctorCardFinding[];
  truncated?: boolean;
  /** 当前部署形态是否允许修复（cloud 恒为 false） */
  repairEnabled?: boolean;
}
