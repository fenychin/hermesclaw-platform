/**
 * 修复 op 白名单（PR-3）
 *
 * 设计准则（对应审查报告 P1-8 / P1-9）：
 * 1. **只收语义无歧义的 op**：目标态必须能由服务端确定，不依赖模型自由发挥；
 * 2. **一律委托既有服务**：不在本文件重写业务逻辑（避免 §12.2.3 第三套实现）；
 * 3. **凭据类字段永不出现**：v1 不提供任何触及密钥/密码/Token 的 op；
 * 4. 每个 op 必须声明 `executionMode`：纯 DB 走 transaction，含网络 IO 走 saga。
 *
 * v1 只上线 `memory.policy.repair`（目标态 = DEFAULT_MEMORY_POLICY，语义唯一）。
 * 行业包重试安装需要 loader 对 failed 记录的入口（当前 loadManifest 仅接受
 * status=installed），待补齐后作为独立 op 加入。
 */
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma-v3/client";
import { DEFAULT_MEMORY_POLICY, TOPK_MAX, TOPK_MIN } from "@/lib/server/memory-policy-service";
import { ConfigFaultCode } from "./fault-codes";

export type RepairExecutionMode = "transaction" | "saga";

export interface RepairRisk {
  /** 风险码（客户端回传 acknowledgedRisks 时必须覆盖） */
  code: string;
  label: string;
}

export interface RepairPlan {
  opType: string;
  executionMode: RepairExecutionMode;
  targetKind: string;
  targetId: string;
  /** 计划内最高风险等级（决定审批时效：high=24h，其余=72h） */
  riskLevel: "low" | "medium" | "high";
  beforeSnapshot: Record<string, unknown>;
  afterSnapshot: Record<string, unknown>;
  compensationStrategy: string;
  /** 目标对象指纹（审批时冻结，应用前重算比对） */
  planFingerprint: string;
  risks: RepairRisk[];
  /** 人读摘要（卡片/审批页展示） */
  summary: string;
}

/**
 * 修复上下文中的 finding 引用。
 *
 * 只保留服务端已落库的定位字段——**不接受客户端传入的任意 target**，
 * 防止提示词注入把修复目标改到别的对象（审查报告 P0-6）。
 */
export interface RepairFindingRef {
  findingId: string;
  faultCode: string;
  domain: string;
  severity: string;
  state: string;
  /** 探针定位到的目标对象 ID（如失败的行业包安装记录），由服务端落库 */
  targetId?: string | null;
}

export interface RepairOpContext {
  workspaceId: string;
  userId: string;
  finding: RepairFindingRef;
}

export interface RepairOpDef {
  opType: string;
  /** 该 op 能修复的故障码（必须与 finding.faultCode 严格匹配，防越权） */
  faultCodes: readonly string[];
  label: string;
  buildPlan(ctx: RepairOpContext): Promise<RepairPlan>;
  /** 沙盒零写校验：返回错误列表，空数组=通过 */
  validate(plan: RepairPlan): string[];
  /** 应用（调用方已保证审批通过 + 租约回校验通过） */
  apply(plan: RepairPlan, ctx: RepairOpContext): Promise<void>;
  /** postcheck 复检：返回 true 表示健康 */
  verify(plan: RepairPlan, ctx: RepairOpContext): Promise<boolean>;
  /** 补偿（按逆序回滚） */
  rollback(plan: RepairPlan, ctx: RepairOpContext): Promise<void>;
}

/** 稳定序列化：对象键排序后 JSON，保证同一配置得到同一指纹 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(",")}}`;
}

export function computePlanFingerprint(input: {
  workspaceId: string;
  opType: string;
  targetId: string;
  beforeSnapshot: unknown;
}): string {
  return createHash("sha256")
    .update(
      [
        input.workspaceId,
        input.opType,
        input.targetId,
        stableStringify(input.beforeSnapshot),
      ].join("|"),
    )
    .digest("hex")
    .slice(0, 32);
}

function isValidTopK(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= TOPK_MIN &&
    value <= TOPK_MAX
  );
}

// ═══════════════════════════════════════════════════════════════
// op: memory.policy.repair
// 目标态：DEFAULT_MEMORY_POLICY（系统默认策略）
// ═══════════════════════════════════════════════════════════════
const memoryPolicyRepair: RepairOpDef = {
  opType: "memory.policy.repair",
  faultCodes: [ConfigFaultCode.MEMORY_POLICY_INVALID],
  label: "重置记忆策略为系统默认",
  async buildPlan(ctx) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { memoryPolicy: true },
    });
    if (!workspace) {
      throw new Error("工作区不存在");
    }
    const before = (workspace.memoryPolicy ?? null) as Record<string, unknown> | null;
    // 目标态完全由服务端决定，不接受任何外部 payload
    const after = { ...DEFAULT_MEMORY_POLICY } as unknown as Record<string, unknown>;

    return {
      opType: this.opType,
      executionMode: "transaction",
      targetKind: "workspace",
      targetId: ctx.workspaceId,
      // 记忆策略属配置层中等风险：影响召回质量但不影响数据完整性
      riskLevel: "medium",
      beforeSnapshot: { memoryPolicy: before },
      afterSnapshot: { memoryPolicy: after },
      compensationStrategy: "restore_before_snapshot",
      planFingerprint: computePlanFingerprint({
        workspaceId: ctx.workspaceId,
        opType: this.opType,
        targetId: ctx.workspaceId,
        beforeSnapshot: { memoryPolicy: before },
      }),
      risks: [
        {
          code: "POLICY_REPLACED",
          label: "当前记忆策略将被整体替换为系统默认值（自定义参数会丢失）",
        },
        {
          code: "TOP_K_RESET",
          label: `记忆召回条数将变为默认值 ${DEFAULT_MEMORY_POLICY.topK}`,
        },
      ],
      summary: "把记忆策略恢复为系统默认参数（召回条数、TTL、检索策略）",
    };
  },
  validate(plan) {
    const errors: string[] = [];
    const after = plan.afterSnapshot.memoryPolicy as Record<string, unknown> | undefined;
    if (!after) {
      errors.push("候选快照缺少 memoryPolicy");
      return errors;
    }
    if (!isValidTopK(after.topK)) {
      errors.push(`topK 必须为 ${TOPK_MIN}-${TOPK_MAX} 的整数`);
    }
    if (typeof after.shortTermTtl !== "number" || after.shortTermTtl <= 0) {
      errors.push("shortTermTtl 必须为正数");
    }
    if (typeof after.midTermTtl !== "number" || after.midTermTtl <= 0) {
      errors.push("midTermTtl 必须为正数");
    }
    return errors;
  },
  async apply(plan, ctx) {
    await prisma.workspace.update({
      where: { id: ctx.workspaceId },
      data: { memoryPolicy: plan.afterSnapshot.memoryPolicy as object },
    });
  },
  async verify(_plan, ctx) {
    const workspace = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { memoryPolicy: true },
    });
    const policy = workspace?.memoryPolicy as Record<string, unknown> | null | undefined;
    if (!policy) return false;
    return isValidTopK(policy.topK);
  },
  async rollback(plan, ctx) {
    const before = plan.beforeSnapshot.memoryPolicy as object | null | undefined;
    await prisma.workspace.update({
      where: { id: ctx.workspaceId },
      // 原本为 NULL 时必须写 DbNull（SQL NULL），不能写 JSON null（含义不同）
      data: { memoryPolicy: before ?? Prisma.DbNull },
    });
  },
};

// ═══════════════════════════════════════════════════════════════
// op: pack.retry_install
// 目标态：重新执行该行业包的安装流水线（复用记录里的 manifest 快照）
// ═══════════════════════════════════════════════════════════════
const packRetryInstall: RepairOpDef = {
  opType: "pack.retry_install",
  faultCodes: [ConfigFaultCode.PACK_INSTALL_FAILED],
  label: "重试行业包安装",
  async buildPlan(ctx) {
    const installationId = ctx.finding.targetId;
    if (!installationId) {
      throw new Error("缺少失败的安装记录 ID，无法定位要重试的行业包");
    }
    const record = await prisma.industryPackInstallation.findUnique({
      where: { id: installationId },
      select: {
        id: true,
        workspaceId: true,
        packId: true,
        packVersion: true,
        status: true,
        errorMessage: true,
        manifest: true,
      },
    });
    if (!record || record.workspaceId !== ctx.workspaceId) {
      throw new Error("安装记录不存在或不属于当前工作区");
    }
    if (record.status !== "failed") {
      throw new Error(`安装记录当前状态为 ${record.status}，仅 failed 可重试`);
    }
    const manifest = record.manifest as Record<string, unknown> | null;
    if (!manifest || typeof manifest !== "object") {
      throw new Error("安装记录缺少 manifest 快照，无法重试");
    }

    const before = {
      installationId: record.id,
      packId: record.packId,
      packVersion: record.packVersion,
      status: record.status,
      errorMessage: record.errorMessage ?? null,
    };

    return {
      opType: this.opType,
      executionMode: "saga",
      targetKind: "industry_pack",
      targetId: record.id,
      // 重跑安装流水线会注册能力/写入组件表，属高影响动作
      riskLevel: "high",
      beforeSnapshot: before,
      // 目标态由安装流水线自身决定；这里只冻结「要安装的 manifest」
      afterSnapshot: { packId: record.packId, packVersion: record.packVersion, manifest },
      compensationStrategy: "restore_installation_status",
      planFingerprint: computePlanFingerprint({
        workspaceId: ctx.workspaceId,
        opType: this.opType,
        targetId: record.id,
        beforeSnapshot: before,
      }),
      risks: [
        {
          code: "PACK_REINSTALL",
          label: "将重新执行安装流水线，期间该行业包能力短暂不可用",
        },
        {
          code: "CAPABILITY_REGISTERED",
          label: "安装成功会注册/启用该包的技能、工作流与连接器映射",
        },
      ],
      summary: `重试安装行业包 ${record.packId}@${record.packVersion}`,
    };
  },
  validate(plan) {
    const errors: string[] = [];
    const after = plan.afterSnapshot as {
      packId?: unknown;
      manifest?: unknown;
    };
    if (!after.packId || typeof after.packId !== "string") {
      errors.push("候选快照缺少 packId");
    }
    const manifest = after.manifest as Record<string, unknown> | undefined;
    if (!manifest || typeof manifest !== "object") {
      errors.push("候选快照缺少 manifest");
    } else if (manifest.packId !== after.packId) {
      errors.push("manifest.packId 与安装记录不一致");
    }
    return errors;
  },
  async apply(plan, ctx) {
    // 委托既有安装流水线（withInstallGate 串行 + 幂等能力注册），不重写安装逻辑
    const { installPack } = await import("@/lib/server/industry-pack-loader");
    const manifest = (plan.afterSnapshot as { manifest: unknown }).manifest;
    await installPack(manifest as never, ctx.workspaceId, ctx.userId);
  },
  async verify(plan, ctx) {
    const before = plan.beforeSnapshot as { packId: string; packVersion: string };
    const record = await prisma.industryPackInstallation.findFirst({
      where: {
        workspaceId: ctx.workspaceId,
        packId: before.packId,
        packVersion: before.packVersion,
      },
      select: { status: true },
      orderBy: { createdAt: "desc" },
    });
    return record?.status === "installed";
  },
  async rollback(plan, _ctx) {
    // 安装流水线自带失败补偿（注册失败时逐个 deprecate）；此处只把记录状态还原，
    // 避免把「重试失败」伪装成「从未尝试」。
    const before = plan.beforeSnapshot as {
      installationId: string;
      status: string;
      errorMessage: string | null;
    };
    await prisma.industryPackInstallation
      .update({
        where: { id: before.installationId },
        data: { status: before.status, errorMessage: before.errorMessage },
      })
      .catch(() => {});
  },
};

// ═══════════════════════════════════════════════════════════════
// 注册表
// ═══════════════════════════════════════════════════════════════

export const REPAIR_OPS: Readonly<Record<string, RepairOpDef>> = {
  [memoryPolicyRepair.opType]: memoryPolicyRepair,
  [packRetryInstall.opType]: packRetryInstall,
};

export function getRepairOp(opType: string): RepairOpDef | undefined {
  return REPAIR_OPS[opType];
}

/** 按故障码反查可用 op（finding → 可修复性判定） */
export function findOpForFaultCode(faultCode: string): RepairOpDef | undefined {
  return Object.values(REPAIR_OPS).find((op) => op.faultCodes.includes(faultCode));
}

export function hasRepairOp(faultCode: string): boolean {
  return Boolean(findOpForFaultCode(faultCode));
}
