/**
 * config_doctor 对话工具（PR-1）
 *
 * 与 dev_marketplace / load_skill 同口径：接收 args 对象、返回 JSON 字符串、
 * **永不抛错**（错误也以 `{ok:false, errorCode}` 结构返回，由模型转述）。
 *
 * 权限：MEMBER 及以上（诊断只读、仅返回本工作区聚合与配置键，不含凭据与源码细节）。
 * 修复：PR-1 不提供任何修复动作（`repairEnabled:false`），修复闭环在 PR-3 + 审批门禁。
 */
import { logger } from "@/lib/logger";
import { hasMinRole, WORKSPACE_ROLES, type WorkspaceRole } from "@/lib/workspace-roles";
import { runConfigDiagnosis } from "./diagnose";
import { isRepairEnabled } from "./deployment-profile";
import { hasRepairOp } from "./repair-ops";
import type { ConfigFinding } from "./types";

/** 单次返回给模型的最大 finding 数（防止工具结果撑爆上下文） */
const MAX_TOOL_FINDINGS = 15;

/**
 * 技术明细分级（D-3）：
 * - ADMIN / OWNER → full（可看配置键与当前/期望值提示）
 * - 其他角色     → summary（只看问题与建议动作，技术明细收敛到治理控制台）
 */
export type ConfigDoctorDetailLevel = "full" | "summary";

export function resolveDetailLevel(role?: string): ConfigDoctorDetailLevel {
  const normalized = (role ?? "").toUpperCase();
  return normalized === "ADMIN" || normalized === "OWNER" ? "full" : "summary";
}

export interface ConfigDoctorToolContext {
  workspaceId: string;
  role?: string;
  userId?: string | null;
}

/** 工具对外暴露的 finding 投影：只含脱敏字段，不附带内部 id 之外的信息 */
function projectFinding(
  finding: ConfigFinding,
  level: ConfigDoctorDetailLevel,
  repairEnabled: boolean,
) {
  const base = {
    // 修复提案需要 findingId（不透明 ID，不含任何配置信息）
    findingId: finding.findingId,
    domain: finding.domain,
    faultCode: finding.faultCode,
    severity: finding.severity,
    state: finding.state,
    title: finding.title,
    detail: finding.detail,
    suggestedAction: finding.suggestedAction,
    // 只有「存在安全 op」且「部署形态允许修复」时才标记可修复
    repairable: repairEnabled && hasRepairOp(finding.faultCode),
  };
  if (level === "summary") return base;
  return {
    ...base,
    configKey: finding.configKey,
    current: finding.currentHint,
    expected: finding.expectedHint,
  };
}

export async function handleConfigDoctorTool(
  args: Record<string, unknown>,
  ctx: ConfigDoctorToolContext,
  traceId: string,
): Promise<string> {
  const operation = String(args.operation ?? "diagnose").trim() || "diagnose";
  const errorResult = (errorCode: string, message: string) =>
    JSON.stringify({ ok: false, errorCode, message });

  try {
    // RBAC 门禁（与路由 withRBAC(…, "MEMBER") 同口径）
    const normalizedRole: WorkspaceRole = (WORKSPACE_ROLES as readonly string[]).includes(
      ctx.role ?? "",
    )
      ? (ctx.role as WorkspaceRole)
      : "VIEWER";
    if (!hasMinRole(normalizedRole, "MEMBER")) {
      return errorResult("RBAC_DENIED", "配置体检需要 MEMBER 及以上权限");
    }

    if (operation !== "diagnose") {
      return errorResult(
        "UNSUPPORTED_OPERATION",
        `不支持的 operation: ${operation}（当前仅支持 diagnose）`,
      );
    }

    const report = await runConfigDiagnosis({
      workspaceId: ctx.workspaceId,
      userId: ctx.userId ?? null,
      triggerSource: "chat",
      traceId,
    });

    const detailLevel = resolveDetailLevel(ctx.role);
    const repairEnabled = isRepairEnabled();
    const maxFindings = report.findings.slice(0, MAX_TOOL_FINDINGS);
    const findings = maxFindings.map((finding) =>
      projectFinding(finding, detailLevel, repairEnabled),
    );

    return JSON.stringify({
      ok: true,
      operation,
      runId: report.runId,
      generatedAt: report.generatedAt,
      probeTotal: report.probeTotal,
      probeSucceeded: report.probeSucceeded,
      summary: report.summary,
      // PR-1 恒为 false：只诊断，不修复
      repairEnabled,
      findingCount: report.findings.length,
      truncated: report.findings.length > findings.length,
      findings,
      // PR-1.5：结构化卡片投影，由内核转成 configDoctorReport 帧交给前端渲染。
      // 与 findings 字段同源（同一 detailLevel 投影），不额外暴露信息。
      card: {
        runId: report.runId,
        generatedAt: report.generatedAt,
        detailLevel,
        probeTotal: report.probeTotal,
        probeSucceeded: report.probeSucceeded,
        summary: report.summary,
        truncated: report.findings.length > findings.length,
        repairEnabled,
        findings,
      },
      guidance:
        findings.length === 0
          ? "六域体检未发现配置异常。若用户仍反馈某能力不可用，请结合本轮降级提示与具体操作场景进一步确认。"
          : "请按 severity 从高到低向用户解释：哪一项失效、影响什么、建议怎么做。不要编造未列出的配置项；修复能力尚未开放（repairEnabled=false），不要承诺自动修复。",
    });
  } catch (error) {
    logger.warn("[config-doctor] 对话工具执行失败", {
      workspaceId: ctx.workspaceId,
      traceId,
      errorMessage: error instanceof Error ? error.message : "未知错误",
    });
    return errorResult("CONFIG_DOCTOR_FAILED", "配置体检执行失败，请稍后重试");
  }
}
