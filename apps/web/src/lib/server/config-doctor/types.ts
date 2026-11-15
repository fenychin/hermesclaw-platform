/**
 * 配置诊断的数据契约（PR-1）
 *
 * 设计原则（对齐 AGENTS.md §6.7 与 V2 决策 D-3）：
 * - finding 由**探针源侧生成脱敏值**，不含环境变量名 / 文件路径 / 表名 / API 路由；
 * - 字段长度硬上限，防止把原始配置整段塞进对话；
 * - zod `.strict()` 校验：多出字段直接判非法，从结构上封死"顺手带出敏感字段"。
 */
import { z } from "zod";
import type { ConfigFaultDomain } from "./fault-codes";

/** 四态判定（P1-3）：transient 表示瞬时抖动/正常等待，不可当故障修复 */
export const FindingStateSchema = z.enum(["healthy", "degraded", "transient", "unknown"]);
export type FindingState = z.infer<typeof FindingStateSchema>;

export const FindingSeveritySchema = z.enum(["info", "low", "medium", "high"]);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const ConfigDomainSchema = z.enum([
  "memory",
  "knowledge",
  "skill",
  "plugin",
  "connector",
  "industry_pack",
]);

/**
 * 单条诊断发现。
 *
 * `configKey` 只允许"大脑六域配置键"（如 `memoryPolicy.topK`），
 * 不允许表名/字段名直出（那是 Prisma schema 内部细节，§6.7.2 第 2 项）。
 */
export const ConfigFindingSchema = z
  .object({
    findingId: z.string().min(1).max(64),
    domain: ConfigDomainSchema,
    faultCode: z.string().min(1).max(64),
    severity: FindingSeveritySchema,
    state: FindingStateSchema,
    /** PR-1 不提供任何修复能力（修复闭环在 PR-3），一律 false */
    repairable: z.boolean(),
    /** 目标对象类型（如 connector / skill / industry_pack），供 PR-3 绑定 */
    targetKind: z.string().max(32).nullable(),
    targetId: z.string().max(128).nullable(),
    /** 友好标题（≤40 字） */
    title: z.string().min(1).max(40),
    /** 一句话说明（≤160 字，源侧脱敏） */
    detail: z.string().max(160),
    /** 配置键（白名单语义，≤64 字） */
    configKey: z.string().max(64).nullable(),
    /** 当前值提示（已脱敏，≤80 字） */
    currentHint: z.string().max(80).nullable(),
    /** 期望值提示（≤80 字） */
    expectedHint: z.string().max(80).nullable(),
    /** 建议动作（≤120 字） */
    suggestedAction: z.string().max(120),
    observedAt: z.string(),
  })
  .strict();

export type ConfigFinding = z.infer<typeof ConfigFindingSchema>;

/** 单域探针结果。probeError 表示"探针自身跑挂了"，与"发现故障"区分开。 */
export interface ProbeOutcome {
  domain: ConfigFaultDomain;
  findings: ConfigFinding[];
  /** 探针异常时记录（不伪装成业务故障） */
  probeError?: string;
  /** 探针耗时（ms），用于压测与慢探针定位 */
  durationMs: number;
}

/** 一次诊断的完整报告（落库 ConfigDoctorRun.reportJson） */
export interface DiagnoseReport {
  runId: string;
  workspaceId: string;
  generatedAt: string;
  /** 探针总数 / 成功数 */
  probeTotal: number;
  probeSucceeded: number;
  findings: ConfigFinding[];
  summary: Record<FindingState, number>;
  /** PR-1 恒为 false：修复能力未开放（PR-3） */
  repairEnabled: boolean;
}

export const DiagnoseReportSchema = z
  .object({
    runId: z.string().min(1),
    workspaceId: z.string().min(1),
    generatedAt: z.string(),
    probeTotal: z.number().int().nonnegative(),
    probeSucceeded: z.number().int().nonnegative(),
    findings: z.array(ConfigFindingSchema),
    summary: z.record(z.string(), z.number()),
    repairEnabled: z.boolean(),
  })
  .strict();
