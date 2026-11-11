/**
 * 配置诊断编排器（PR-1）
 *
 * 职责：跑六域只读探针 → 组装脱敏报告 → best-effort 落库 → 写审计。
 *
 * 设计约束：
 * 1. **诊断本身绝不因落库/审计失败而失败**：持久化与审计都是 best-effort，
 *    否则一次数据库抖动就会让"体检"不可用。
 * 2. 报告只含探针产出的结构化 finding（源侧已脱敏），不做二次拼接。
 * 3. 落库数据同时服务两个目的：PR-2 的缺陷回流聚合、PR-1 的止损点指标
 *    （诊断后 24h 内该配置是否被人工修改）。
 */
import { createHash, randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { runAllProbes } from "./probes";
import { fileConfigDoctorFeedback } from "./feedback-autofile";
import type { ConfigFinding, DiagnoseReport, FindingState } from "./types";

/** 报告内 finding 上限：防止极端情况下报告体积失控 */
const MAX_FINDINGS = 50;

export interface DiagnoseOptions {
  workspaceId: string;
  userId?: string | null;
  triggerSource?: "chat" | "api" | "cron";
  traceId?: string;
}

function buildContextKey(finding: ConfigFinding): string {
  return createHash("sha256")
    .update(`${finding.domain}|${finding.faultCode}|${finding.targetId ?? ""}`)
    .digest("hex")
    .slice(0, 32);
}

function summarize(findings: ConfigFinding[]): Record<FindingState, number> {
  const summary: Record<FindingState, number> = {
    healthy: 0,
    degraded: 0,
    transient: 0,
    unknown: 0,
  };
  for (const finding of findings) summary[finding.state] += 1;
  return summary;
}

/**
 * 执行一次完整诊断。
 *
 * 返回值即落库报告（同一对象），调用方无需再次查询。
 */
export async function runConfigDiagnosis(opts: DiagnoseOptions): Promise<DiagnoseReport> {
  const runId = `cf-run-${randomUUID()}`;
  const outcomes = await runAllProbes(opts.workspaceId);

  const findings = outcomes
    .flatMap((o) => o.findings)
    // 高严重度优先，便于模型/用户先看关键项
    .sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
    .slice(0, MAX_FINDINGS);

  const probeSucceeded = outcomes.filter((o) => !o.probeError).length;
  const report: DiagnoseReport = {
    runId,
    workspaceId: opts.workspaceId,
    generatedAt: new Date().toISOString(),
    probeTotal: outcomes.length,
    probeSucceeded,
    findings,
    summary: summarize(findings),
    // PR-1 只诊断不修复；PR-3 才开放受控修复
    repairEnabled: false,
  };

  // ── best-effort 落库（失败不影响诊断结果） ──
  try {
    await prisma.configDoctorRun.create({
      data: {
        runId,
        workspaceId: opts.workspaceId,
        userId: opts.userId ?? null,
        triggerSource: opts.triggerSource ?? "chat",
        status: probeSucceeded === outcomes.length ? "completed" : "partial",
        probeTotal: outcomes.length,
        probeSucceeded,
        findingCount: findings.length,
        degradedCount: findings.filter((f) => f.state === "degraded").length,
        reportJson: report as unknown as object,
        traceId: opts.traceId ?? null,
      },
    });

    if (findings.length > 0) {
      await prisma.configDoctorFinding.createMany({
        data: findings.map((f) => ({
          findingId: f.findingId,
          runId,
          workspaceId: opts.workspaceId,
          domain: f.domain,
          faultCode: f.faultCode,
          severity: f.severity,
          state: f.state,
          targetKind: f.targetKind,
          targetId: f.targetId,
          contextKey: buildContextKey(f),
        })),
      });
    }
  } catch (error) {
    logger.warn("[config-doctor] 诊断报告落库失败（不影响诊断结果）", {
      runId,
      workspaceId: opts.workspaceId,
      errorMessage: error instanceof Error ? error.message : "未知错误",
    });
  }

  // ── best-effort 审计（只读诊断，低风险） ──
  try {
    await writeAuditLog({
      actor: opts.userId ?? "system",
      action: AuditAction.CONFIG_DOCTOR_DIAGNOSED,
      targetType: "workspace",
      targetId: opts.workspaceId,
      detail: `配置体检完成：发现 ${findings.length} 项（降级 ${report.summary.degraded} / 瞬时 ${report.summary.transient}）`,
      riskLevel: "low",
      workspaceId: opts.workspaceId,
      traceId: opts.traceId,
      contextSnapshot: {
        runId,
        probeTotal: report.probeTotal,
        probeSucceeded: report.probeSucceeded,
        summary: report.summary,
      },
    });
  } catch (error) {
    logger.warn("[config-doctor] 诊断审计写入失败（已忽略）", {
      runId,
      errorMessage: error instanceof Error ? error.message : "未知错误",
    });
  }

  // ── PR-2：底座类问题自动回流意见反馈（fire-and-forget，不拖慢对话） ──
  // 探针自身异常也作为底座缺陷上报（说明体检链路有 bug）。
  const probeErrors = outcomes
    .filter((o) => o.probeError)
    .map((o) => `${o.domain}: ${o.probeError}`);
  void fileConfigDoctorFeedback({
    workspaceId: opts.workspaceId,
    userId: opts.userId ?? null,
    runId,
    traceId: opts.traceId,
    findings,
    probeErrors,
  });

  return report;
}

function severityRank(severity: ConfigFinding["severity"]): number {
  switch (severity) {
    case "high":
      return 3;
    case "medium":
      return 2;
    case "low":
      return 1;
    default:
      return 0;
  }
}
