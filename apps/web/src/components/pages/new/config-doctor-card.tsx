"use client";

import { useState } from "react";
import {
  Stethoscope,
  X,
  ArrowRight,
  AlertTriangle,
  Info,
  Wrench,
  Loader2,
} from "lucide-react";
import { fetchWithWorkspace } from "@/lib/api-client";
import type {
  ConfigDoctorCardData,
  ConfigDoctorCardFinding,
  ConfigDoctorSeverity,
} from "@/types/config-doctor";

/**
 * 配置体检卡片（PR-1.5 / D-3 + PR-3 修复入口）
 *
 * 数据来自内核 `configDoctorReport` SSE 帧，服务端已按角色裁剪：
 * - detailLevel=full（ADMIN/OWNER）：展示配置键与当前/期望值提示
 * - detailLevel=summary（其他角色）：仅展示问题与建议动作
 *
 * 修复（PR-3）：仅当 finding.repairable=true 时出现入口；
 * 点击后**先提案**（服务端零写沙盒校验），再展示风险清单要求逐项确认，
 * 确认后才调用 apply。不存在「一键静默修复」。
 */

const DOMAIN_LABEL: Record<string, string> = {
  memory: "记忆体",
  knowledge: "知识中心",
  skill: "技能",
  plugin: "插件",
  connector: "连接器",
  industry_pack: "行业包",
};

const SEVERITY_STYLE: Record<ConfigDoctorSeverity, { dot: string; text: string }> = {
  high: { dot: "bg-destructive", text: "text-destructive" },
  medium: { dot: "bg-warning", text: "text-warning" },
  low: { dot: "bg-info", text: "text-info" },
  info: { dot: "bg-muted-foreground", text: "text-muted-foreground" },
};

interface RepairProposal {
  repairId: string;
  summary: string;
  risks: Array<{ code: string; label: string }>;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

function SummaryChip({ label, value, tone }: { label: string; value: number; tone: string }) {
  if (value <= 0) return null;
  return (
    <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs ${tone}`}>
      {label} {value}
    </span>
  );
}

function FindingRow({
  finding,
  onRepair,
  repairing,
}: {
  finding: ConfigDoctorCardFinding;
  onRepair?: (finding: ConfigDoctorCardFinding) => void;
  repairing?: boolean;
}) {
  const style = SEVERITY_STYLE[finding.severity] ?? SEVERITY_STYLE.info;
  const transient = finding.state === "transient";

  return (
    <li className="border-t border-border/50 px-3 py-2.5 first:border-t-0">
      <div className="flex items-start gap-2">
        <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${style.dot}`} aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`text-sm font-medium ${style.text}`}>{finding.title}</span>
            <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
              {DOMAIN_LABEL[finding.domain] ?? finding.domain}
            </span>
            {transient ? (
              <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                观察即可
              </span>
            ) : null}
          </div>

          <p className="text-xs leading-relaxed text-muted-foreground">{finding.detail}</p>

          {/* 技术明细仅 full 档展示（summary 档服务端不下发这些字段） */}
          {finding.configKey ? (
            <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/50 px-2 py-1 text-[11px] text-muted-foreground">
              <code className="font-mono text-foreground/80">{finding.configKey}</code>
              {finding.current ? <span>当前：{finding.current}</span> : null}
              {finding.expected ? (
                <>
                  <ArrowRight className="size-3 shrink-0" aria-hidden="true" />
                  <span>期望：{finding.expected}</span>
                </>
              ) : null}
            </div>
          ) : null}

          {finding.suggestedAction ? (
            <p className="text-xs text-foreground/80">
              <span className="text-muted-foreground">建议：</span>
              {finding.suggestedAction}
            </p>
          ) : null}

          {finding.repairable && onRepair ? (
            <button
              type="button"
              onClick={() => onRepair(finding)}
              disabled={repairing}
              className="mt-1 inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-60"
            >
              {repairing ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Wrench className="size-3" />
              )}
              生成修复方案
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export interface ConfigDoctorCardProps {
  report: ConfigDoctorCardData | null;
  onDismiss?: () => void;
}

export function ConfigDoctorCard({ report, onDismiss }: ConfigDoctorCardProps) {
  const [busyFindingId, setBusyFindingId] = useState<string | null>(null);
  const [proposal, setProposal] = useState<RepairProposal | null>(null);
  const [applying, setApplying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (!report) return null;

  const findings = report.findings ?? [];
  const degraded = report.summary?.degraded ?? 0;
  const transient = report.summary?.transient ?? 0;

  const requestProposal = async (finding: ConfigDoctorCardFinding) => {
    setBusyFindingId(finding.findingId);
    setNotice(null);
    try {
      const res = await fetchWithWorkspace("/api/config-doctor/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ findingId: finding.findingId }),
      });
      const json = await res.json();
      if (!json?.ok) {
        setNotice(json?.message || "无法生成修复方案");
        return;
      }
      setProposal({
        repairId: json.data.repairId,
        summary: json.data.summary,
        risks: json.data.risks ?? [],
      });
    } catch {
      setNotice("网络异常，修复方案生成失败");
    } finally {
      setBusyFindingId(null);
    }
  };

  const confirmProposal = async () => {
    if (!proposal) return;
    setApplying(true);
    setNotice(null);
    try {
      const res = await fetchWithWorkspace(
        `/api/config-doctor/repair/${encodeURIComponent(proposal.repairId)}/apply`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirm: true,
            // 逐项确认：把提案声明的全部风险码回传
            acknowledgedRisks: proposal.risks.map((r) => r.code),
          }),
        },
      );
      const json = await res.json();
      if (!json?.ok) {
        setNotice(json?.message || "修复执行失败");
        return;
      }
      setNotice("修复已应用，15 分钟内会自动复检；如复检未通过将自动回滚。");
      setProposal(null);
    } catch {
      setNotice("网络异常，修复未执行");
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="mx-4 md:mx-8 mt-3">
      <div
        className="max-w-2xl mx-auto overflow-hidden rounded-lg border border-border bg-card shadow-sm"
        data-testid="config-doctor-card"
      >
        {/* 头部 */}
        <div className="flex items-center gap-2 px-3 py-2.5">
          <Stethoscope className="size-4 shrink-0 text-info" aria-hidden="true" />
          <span className="text-sm font-semibold">智慧大脑配置体检</span>
          <span className="text-[11px] text-muted-foreground">
            {report.probeSucceeded ?? report.probeTotal ?? 0}/{report.probeTotal ?? 0} 项检查完成
            {formatTime(report.generatedAt) ? ` · ${formatTime(report.generatedAt)}` : ""}
          </span>
          <div className="ml-auto flex items-center gap-1">
            <SummaryChip label="降级" value={degraded} tone="bg-destructive/10 text-destructive" />
            <SummaryChip label="观察" value={transient} tone="bg-info/10 text-info" />
            {onDismiss ? (
              <button
                type="button"
                onClick={onDismiss}
                className="ml-1 rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                aria-label="关闭体检结果"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>
        </div>

        {/* 主体 */}
        {findings.length === 0 ? (
          <div className="flex items-center gap-2 border-t border-border/50 px-3 py-3 text-xs text-muted-foreground">
            <Info className="size-4 shrink-0 text-success" aria-hidden="true" />
            六域体检未发现配置异常。若某能力仍不可用，可在下一轮对话中说明具体操作场景。
          </div>
        ) : (
          <ul className="max-h-80 overflow-y-auto">
            {findings.map((finding, index) => (
              <FindingRow
                key={`${finding.faultCode}-${index}`}
                finding={finding}
                onRepair={
                  report.repairEnabled || finding.repairable ? requestProposal : undefined
                }
                repairing={busyFindingId === finding.findingId}
              />
            ))}
          </ul>
        )}

        {/* 修复提案确认（逐项风险） */}
        {proposal ? (
          <div className="border-t border-border/50 bg-warning/5 px-3 py-2.5" data-testid="config-doctor-proposal">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-xs font-medium text-foreground">{proposal.summary}</p>
                <ul className="space-y-1">
                  {proposal.risks.map((risk) => (
                    <li key={risk.code} className="text-[11px] text-muted-foreground">
                      · {risk.label}
                    </li>
                  ))}
                </ul>
                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={confirmProposal}
                    disabled={applying}
                    className="inline-flex items-center gap-1 rounded-md bg-warning px-2.5 py-1 text-[11px] font-semibold text-warning-foreground transition-colors hover:bg-warning/90 disabled:opacity-60"
                  >
                    {applying ? <Loader2 className="size-3 animate-spin" /> : null}
                    我已知悉上述风险，执行修复
                  </button>
                  <button
                    type="button"
                    onClick={() => setProposal(null)}
                    disabled={applying}
                    className="rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent"
                  >
                    取消
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* 结果提示 */}
        {notice ? (
          <div className="border-t border-border/50 px-3 py-2 text-[11px] text-muted-foreground">
            {notice}
          </div>
        ) : null}

        {/* 尾部：明确"只诊断不自动修复" */}
        <div className="flex items-center gap-1.5 border-t border-border/50 bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground">
          <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
          体检为只读；修复需你逐项确认风险后才会执行，并在 15 分钟内自动复检、失败自动回滚。
          {report.truncated ? <span className="ml-auto">仅显示部分结果</span> : null}
        </div>
      </div>
    </div>
  );
}
