/**
 * 配置医生 → 意见反馈自动回流（PR-2）
 *
 * 只回流「底座系统类」问题（见 classify.ts），并做三层收敛防止告警风暴：
 *   1. 同 (workspace, faultCode) 24h 内只建一条 FeedbackRecord，后续只累加 occurrences；
 *   2. 告警冷却：同 dedupeKey 6h 内不重复推送；
 *   3. 只有 high 严重度 / 探针自身异常 / 重复达到阈值才推送告警。
 *
 * 硬约束：
 * - **绝不抛错、绝不阻断对话**（调用方为 fire-and-forget）；
 * - 写入前经 redactContext 脱敏，正文不含环境变量、路径、表名、凭据；
 * - 不调用 LLM（自动回流不能把成本与延迟加回对话链路）。
 */
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import { logger, redactContext } from "@/lib/logger";
import {
  createWebhookAlarmDispatcher,
  parseNotifyChannels,
} from "@/lib/server/webhook-alarm-dispatcher";
import { selectBaseSystemFindings } from "./classify";
import { CONFIG_FAULT_META } from "./fault-codes";
import type { ConfigFinding } from "./types";

/** 同一故障码的去重窗口：24h 内复用同一条反馈记录 */
export const FEEDBACK_DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 同 dedupeKey 的告警冷却窗口 */
export const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
/** 累计达到该次数后强制告警（即使单次严重度不高） */
export const ALERT_REPEAT_THRESHOLD = 3;
/** FeedbackRecord.source 取值 */
export const FEEDBACK_SOURCE_CONFIG_DOCTOR = "config_doctor";
/** rawContent 前缀（去重检索依据，格式稳定） */
const RAW_PREFIX = (faultCode: string) => `[config-doctor:${faultCode}]`;

export interface AutoFileInput {
  workspaceId: string;
  userId?: string | null;
  runId: string;
  traceId?: string;
  findings: readonly ConfigFinding[];
  /** 探针自身异常（说明体检链路有问题，也属底座缺陷） */
  probeErrors?: string[];
}

export interface AutoFileResult {
  filed: number;
  aggregated: number;
  skipped: number;
  alerted: number;
}

function dedupeKeyOf(workspaceId: string, faultCode: string): string {
  return createHash("sha256").update(`${workspaceId}|${faultCode}`).digest("hex").slice(0, 24);
}

/** 构造完全脱敏的反馈正文：只有域、标题、影响与建议，不含任何配置值 */
function buildRawContent(finding: ConfigFinding): string {
  // faultCode 在运行期可能来自历史数据，做一次宽松查表避免越界
  const meta = (
    CONFIG_FAULT_META as Record<string, { domain?: string } | undefined>
  )[finding.faultCode];
  return [
    RAW_PREFIX(finding.faultCode),
    `[${meta?.domain ?? finding.domain}] ${finding.title}`,
    finding.detail,
    `建议动作：${finding.suggestedAction}`,
  ].join(" ");
}

async function resolveAlertChannels(workspaceId: string): Promise<
  ReturnType<typeof parseNotifyChannels>
> {
  try {
    const settings = await prisma.workspaceSettings.findUnique({
      where: { workspaceId },
      select: { webhookUrl: true },
    });
    const base = parseNotifyChannels(null); // 默认 ["email"]
    return settings?.webhookUrl
      ? Array.from(new Set([...base, "webhook" as const]))
      : base;
  } catch {
    return ["email"];
  }
}

async function dispatchAlerts(
  workspaceId: string,
  dedupeKey: string,
  title: string,
  body: string,
  severity: "low" | "medium" | "high" | "critical",
): Promise<number> {
  try {
    const channels = await resolveAlertChannels(workspaceId);
    if (channels.length === 0) return 0;
    const dispatcher = createWebhookAlarmDispatcher();
    const results = await dispatcher.dispatchToChannels(
      {
        workspaceId,
        severity,
        title,
        body,
        // incidentId 复用 dedupeKey 前缀，便于在告警侧归并同一故障
        incidentId: `config-doctor-${dedupeKey}`,
      },
      channels,
    );
    return results.filter((r) => r.delivered).length;
  } catch (error) {
    logger.warn("[config-doctor] 管理员告警分发失败（已忽略）", {
      workspaceId,
      errorMessage: error instanceof Error ? error.message : "未知错误",
    });
    return 0;
  }
}

/**
 * 把底座类发现回流到意见反馈，并按需通知管理员。
 *
 * 全部为 best-effort：任何一步失败只记日志，不影响诊断结果或对话。
 */
export async function fileConfigDoctorFeedback(input: AutoFileInput): Promise<AutoFileResult> {
  const result: AutoFileResult = { filed: 0, aggregated: 0, skipped: 0, alerted: 0 };

  try {
    const findings = selectBaseSystemFindings(input.findings);
    const probeErrors = input.probeErrors ?? [];
    if (findings.length === 0 && probeErrors.length === 0) return result;

    const now = Date.now();
    const dedupeCutoff = new Date(now - FEEDBACK_DEDUPE_WINDOW_MS);
    const alertCutoff = new Date(now - ALERT_COOLDOWN_MS);

    // ── 1. 探针自身异常：作为一条独立底座缺陷回流 ──
    if (probeErrors.length > 0) {
      const dedupeKey = dedupeKeyOf(input.workspaceId, "PROBE_ERROR");
      const prefix = RAW_PREFIX("CONFIG_DOCTOR_PROBE_ERROR");
      const existing = await prisma.feedbackRecord.findFirst({
        where: {
          workspaceId: input.workspaceId,
          source: FEEDBACK_SOURCE_CONFIG_DOCTOR,
          status: "new",
          rawContent: { startsWith: prefix },
          createdAt: { gte: dedupeCutoff },
        },
        select: { feedbackId: true, llmAnalysis: true, createdAt: true },
      });

      if (existing) {
        result.aggregated += 1;
        await bumpOccurrences(existing.feedbackId, existing.llmAnalysis);
      } else {
        await prisma.feedbackRecord.create({
          data: {
            userId: input.userId ?? "system",
            workspaceId: input.workspaceId,
            intent: "bug",
            rawContent: `${prefix} [runtime] 配置体检探针执行失败：${probeErrors.join(" / ").slice(0, 200)}`,
            clarifiedContent: `${prefix} 配置体检探针执行失败`,
            llmAnalysis: redactContext({
              source: FEEDBACK_SOURCE_CONFIG_DOCTOR,
              dedupeKey,
              runId: input.runId,
              faultCode: "CONFIG_DOCTOR_PROBE_ERROR",
              occurrences: 1,
              probeErrors: probeErrors.slice(0, 5),
            }) as unknown as object,
            source: FEEDBACK_SOURCE_CONFIG_DOCTOR,
          },
        });
        result.filed += 1;
      }

      if (!existing || existing.createdAt < alertCutoff) {
        const delivered = await dispatchAlerts(
          input.workspaceId,
          dedupeKey,
          "配置体检探针异常",
          `工作区 ${input.workspaceId} 的配置体检有 ${probeErrors.length} 个探针执行失败，请查看意见反馈详情。`,
          "medium",
        );
        if (delivered > 0) result.alerted += 1;
      }
    }

    // ── 2. 底座类发现 ──
    for (const finding of findings) {
      const dedupeKey = dedupeKeyOf(input.workspaceId, finding.faultCode);
      const prefix = RAW_PREFIX(finding.faultCode);

      const existing = await prisma.feedbackRecord.findFirst({
        where: {
          workspaceId: input.workspaceId,
          source: FEEDBACK_SOURCE_CONFIG_DOCTOR,
          status: "new",
          rawContent: { startsWith: prefix },
          createdAt: { gte: dedupeCutoff },
        },
        select: { feedbackId: true, llmAnalysis: true, createdAt: true },
      });

      let occurrences = 1;
      if (existing) {
        result.aggregated += 1;
        occurrences = await bumpOccurrences(existing.feedbackId, existing.llmAnalysis);
      } else {
        await prisma.feedbackRecord.create({
          data: {
            userId: input.userId ?? "system",
            workspaceId: input.workspaceId,
            intent: "bug",
            rawContent: buildRawContent(finding),
            clarifiedContent: `${prefix} ${finding.title}`,
            llmAnalysis: redactContext({
              source: FEEDBACK_SOURCE_CONFIG_DOCTOR,
              dedupeKey,
              runId: input.runId,
              faultCode: finding.faultCode,
              domain: finding.domain,
              severity: finding.severity,
              occurrences: 1,
            }) as unknown as object,
            source: FEEDBACK_SOURCE_CONFIG_DOCTOR,
          },
        });
        result.filed += 1;
      }

      const shouldAlert =
        finding.severity === "high" ||
        occurrences >= ALERT_REPEAT_THRESHOLD ||
        (!existing && finding.severity === "medium");
      const cooledDown = !existing || existing.createdAt < alertCutoff;

      if (shouldAlert && cooledDown) {
        const delivered = await dispatchAlerts(
          input.workspaceId,
          dedupeKey,
          `配置体检发现底座问题：${finding.title}`,
          [
            `工作区：${input.workspaceId}`,
            `影响：${finding.detail}`,
            `累计出现：${occurrences} 次`,
            "说明：该问题无法通过工作区配置自行修复，已自动记录到意见反馈。",
          ].join("\n"),
          finding.severity === "high" ? "high" : "medium",
        );
        if (delivered > 0) result.alerted += 1;
      }
    }
  } catch (error) {
    logger.warn("[config-doctor] 反馈回流失败（已忽略）", {
      workspaceId: input.workspaceId,
      runId: input.runId,
      errorMessage: error instanceof Error ? error.message : "未知错误",
    });
  }

  return result;
}

/** 累加出现次数（读-改-写，失败不影响主流程） */
async function bumpOccurrences(feedbackId: string, analysis: unknown): Promise<number> {
  try {
    const current =
      analysis && typeof analysis === "object"
        ? ((analysis as Record<string, unknown>).occurrences as number | undefined)
        : undefined;
    const next = (typeof current === "number" ? current : 1) + 1;
    const merged = {
      ...(analysis && typeof analysis === "object" ? (analysis as Record<string, unknown>) : {}),
      occurrences: next,
    };
    await prisma.feedbackRecord.update({
      where: { feedbackId },
      data: { llmAnalysis: merged as unknown as object },
    });
    return next;
  } catch {
    return 2;
  }
}
