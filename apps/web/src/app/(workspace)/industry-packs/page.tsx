"use client";
import Link from "next/link";
import { GovernanceEvidencePanel } from "@/components/governance/GovernanceEvidencePanel";

import { useState, useEffect, useCallback } from "react";
import {
  Package,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  RefreshCw,
  ChevronRight,
  ChevronDown,
  Boxes,
  Database,
  Zap,
  Sparkles,
  Clock,
  History,
  Shield,
  ArrowLeftRight,
  Search,
  Lock,
  Trash2,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { EmptyState } from "@/components/common/empty-state";
import { PageTransition } from "@/components/common/PageTransition";
import { ConfirmModal as SharedConfirmModal } from "@/components/industry-packs/ConfirmModal";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";

// ============================================================
// 类型定义
// ============================================================

interface PackInstallation {
  id: string;
  installationId: string;
  packId: string;
  packName: string;
  packVersion: string;
  status:
    | "installing"
    | "installed"
    | "uninstalling"
    | "uninstalled"
    | "failed"
    | "deprecated"
    | "paused";
  installedCapabilities: string;
  resolvedDependencies: string;
  manifest?: PackManifestData;
  installedAt?: string | null;
  uninstalledAt?: string | null;
  errorMessage?: string | null;
  createdAt: string;
}

interface AvailablePack {
  packId: string;
  packName: string;
  version: string;
  description: string;
  targetIndustry: string;
  compatibleHermesApi: string;
  compatibleRuntimeApi: string;
  capabilityCount: number;
  agentCount: number;
  /** B11：能力包分类（官方插件 / GICS 行业包） */
  packType?: "official-plugin" | "industry-pack";
  gics?: { sector?: string; sectorName?: string; industryGroup?: string; vertical?: string } | null;
  /** B8：包健康度 */
  operationsCount?: number;
  schemaTableCount?: number;
  signature?: { signed: boolean; valid: boolean; keyId: string | null };
}

interface AuditLogEntry {
  id: string;
  actor: string;
  action: string;
  targetType: string;
  targetId: string;
  detail?: string;
  riskLevel?: string;
  status: string;
  contextSnapshot?: Record<string, unknown> | null;
  createdAt: string;
}

interface PackManifestAgent {
  id: string;
  name?: string;
  displayName?: string;
  role?: string;
  description?: string;
}

interface PackManifestCapability {
  id: string;
  type: string;
  version?: string;
  displayName?: string;
  description?: string;
}

interface PackManifestData {
  description?: string;
  targetIndustry?: string;
  industry?: string;
  compatibleHermesApi?: string | { min?: string; version?: string };
  compatibleRuntimeApi?: string | { min?: string; version?: string };
  agents?: PackManifestAgent[];
  capabilities?: PackManifestCapability[];
}

interface SdkEntry {
  id: string;
  name?: string;
  title?: string;
  version?: string;
  description?: string;
}

// ============================================================
// 工具函数
// ============================================================

function compareVersion(v1: string, v2: string): number {
  const parts1 = v1.split(".").map(Number);
  const parts2 = v2.split(".").map(Number);
  for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
    const p1 = parts1[i] || 0;
    const p2 = parts2[i] || 0;
    if (p1 > p2) return 1;
    if (p1 < p2) return -1;
  }
  return 0;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

/** 从 manifest 原始字段中提取 API 版本字符串（{min, max} 对象 → min 值，字符串 → 原值） */
function extractApiVersion(raw: string | { min?: string; version?: string } | null | undefined): string {
  if (!raw) return "";
  if (typeof raw === "string") return raw;
  if (typeof raw === "object" && raw !== null) {
    return raw.min || raw.version || "";
  }
  return "";
}

function getActionLabel(action: string): { label: string; color: string } {
  if (action.includes("install.started")) return { label: "安装开始", color: "text-info" };
  if (action.includes("install.warning")) return { label: "安装警告", color: "text-warning" };
  if (action.includes("install.failed") || action.includes("installation failed"))
    return { label: "安装失败", color: "text-destructive" };
  if (action.includes("installed") || action.includes("pack.installed"))
    return { label: "安装完成", color: "text-success" };
  if (action.includes("activate.started")) return { label: "激活开始", color: "text-info" };
  if (action.includes("activated") || action.includes("pack.activate"))
    return { label: "激活完成", color: "text-success" };
  if (action.includes("deactivate.started")) return { label: "停用开始", color: "text-warning" };
  if (action.includes("deactivated") || action.includes("pack.deactivate"))
    return { label: "停用完成", color: "text-warning" };
  if (action.includes("rollback.started")) return { label: "回滚开始", color: "text-brand" };
  if (action.includes("rollback.completed")) return { label: "回滚完成", color: "text-success" };
  if (action.includes("rollback.failed") || action.includes("回滚失败"))
    return { label: "回滚失败", color: "text-destructive" };
  if (action.includes("uninstall.started")) return { label: "卸载开始", color: "text-warning" };
  if (action.includes("uninstalled")) return { label: "卸载完成", color: "text-muted-foreground" };
  if (action.includes("capability.registered")) return { label: "能力注册", color: "text-info" };
  if (action.includes("capability.deprecated")) return { label: "能力废弃", color: "text-muted-foreground" };
  if (action.includes("capability.reactivated")) return { label: "能力恢复", color: "text-success" };
  return { label: action, color: "text-muted-foreground" };
}

// ============================================================
// 子组件
// ============================================================

/** 状态徽章 */
function StatusBadge({ status }: { status: PackInstallation["status"] }) {
  const map: Record<
    PackInstallation["status"],
    { label: string; className: string; icon: React.ReactNode }
  > = {
    installing: {
      label: "安装中",
      className: "bg-info/10 text-info border-info/20",
      icon: <Loader2 className="size-3 animate-spin" />,
    },
    installed: {
      label: "已安装",
      className: "bg-success/10 text-success border-success/20",
      icon: <CheckCircle2 className="size-3" />,
    },
    uninstalling: {
      label: "卸载中",
      className: "bg-warning/10 text-warning border-warning/20",
      icon: <Loader2 className="size-3 animate-spin" />,
    },
    uninstalled: {
      label: "已卸载",
      className: "bg-muted/60 text-muted-foreground border-border",
      icon: <XCircle className="size-3" />,
    },
    failed: {
      label: "失败",
      className: "bg-destructive/10 text-destructive border-destructive/20",
      icon: <AlertTriangle className="size-3" />,
    },
    deprecated: {
      label: "已弃用",
      className: "bg-muted/40 text-muted-foreground border-border",
      icon: <XCircle className="size-3" />,
    },
    paused: {
      label: "已停用",
      className: "bg-warning/10 text-warning border-warning/20",
      icon: <XCircle className="size-3" />,
    },
  };
  const { label, className, icon } = map[status];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold",
        className
      )}
    >
      {icon}
      {label}
    </span>
  );
}

/** 单个包的安装/回滚事件时间线 */
function PackTimeline({ packId }: { packId: string }) {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchTimeline = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/audit?targetType=industry-pack&targetId=${encodeURIComponent(packId)}&limit=30`
      );
      if (!res.ok) return;
      const data = await res.json();
      setLogs((data?.logs || data?.data?.logs || []).slice(0, 30));
    } catch {
      // 静默失败
    } finally {
      setLoading(false);
    }
  }, [packId]);

  useEffect(() => {
    fetchTimeline();
    // 每 10 秒轮询一次
    const interval = setInterval(fetchTimeline, 10_000);
    return () => clearInterval(interval);
  }, [fetchTimeline]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
        <Loader2 className="size-3 animate-spin" />
        加载事件时间线...
      </div>
    );
  }

  if (logs.length === 0) {
    return (
      <div className="text-xs text-hint py-2 flex items-center gap-1.5">
        <History className="size-3" />
        暂无安装事件记录
      </div>
    );
  }

  return (
    <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">
      {logs.map((log) => {
        const { label, color } = getActionLabel(log.action);
        return (
          <div
            key={log.id}
            className="flex items-start gap-2 text-[11px] py-1.5 border-b border-border/30 last:border-0"
          >
            {/* 状态指示 */}
            <span
              className={cn(
                "mt-0.5 size-1.5 rounded-full shrink-0",
                log.status === "success"
                  ? "bg-success"
                  : log.status === "failed"
                    ? "bg-destructive"
                    : "bg-warning"
              )}
            />
            <span className={cn("font-medium shrink-0 min-w-[64px]", color)}>
              {label}
            </span>
            <span className="text-muted-foreground flex-1 line-clamp-1">
              {log.detail || "-"}
            </span>
            <span className="text-hint shrink-0 text-[10px]">
              {formatTime(log.createdAt)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** 展开能力明细面板 */
function CapabilityPanel({ manifest, packId }: { manifest?: PackManifestData; packId: string }) {
  const agents = manifest?.agents || [];
  const capabilities = manifest?.capabilities || [];
  const skills = capabilities.filter((c) => c.type === "skill");
  const workflows = capabilities.filter((c) => c.type === "workflow");
  const connectors = capabilities.filter((c) => c.type === "connector");

  // 降级策略：如果 manifest 数据为空，从 SDK API 实时拉取
  const [sdkData, setSdkData] = useState<{
    workflows?: SdkEntry[]
    agents?: PackManifestAgent[]
    skills?: SdkEntry[]
    connectors?: SdkEntry[]
  } | null>(null)
  const needsFallback = capabilities.length === 0 && agents.length === 0

  useEffect(() => {
    if (!needsFallback || !packId) return
    let active = true
    fetchWithWorkspace(`/api/industry-packs/${packId}/capabilities`)
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (active && data) setSdkData(data) })
      .catch(() => {})
    return () => { active = false }
  }, [needsFallback, packId])

  // 降级数据优先使用 SDK 实时结果
  const displayAgents = (agents.length > 0 ? agents : sdkData?.agents) || []
  const displaySkills: PackManifestCapability[] = skills.length > 0
    ? skills
    : (sdkData?.skills || []).map((s) => ({ ...s, type: 'skill', displayName: s.name || s.title }))
  const displayWorkflows: PackManifestCapability[] = workflows.length > 0
    ? workflows
    : (sdkData?.workflows || []).map((w) => ({ ...w, type: 'workflow', displayName: w.name || w.title }))
  const displayConnectors: PackManifestCapability[] = connectors.length > 0
    ? connectors
    : (sdkData?.connectors || []).flat().map((c) => ({ ...c, type: 'connector', displayName: c.name || c.title }))

  return (
    <div className="border-t border-border/30 pt-3 mt-1 grid grid-cols-1 md:grid-cols-2 gap-4 animate-in fade-in slide-in-from-top-1 duration-200">
      {/* 数字员工模板 */}
      <div className="bg-card border border-border/40 rounded-lg p-3 flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground/80 border-b border-border/30 pb-1.5">
          <Sparkles className="size-3.5 text-brand" />
          <span>数字员工模板</span>
          <span className="ml-auto text-[10px] bg-brand/10 text-brand px-1.5 py-0.2 rounded-full font-mono font-semibold">
            {displayAgents.length}
          </span>
        </div>
        <div className="flex flex-col gap-1.5 max-h-[150px] overflow-y-auto pr-1">
          {displayAgents.length > 0 ? (
            displayAgents.map((agent) => (
              <div
                key={agent.id}
                className="flex flex-col gap-0.5 rounded-lg bg-accent/30 px-2.5 py-1.5 border border-border/20"
              >
                <span className="text-[11px] font-medium text-foreground">
                  {agent.name || agent.displayName}
                </span>
                <span className="text-[9px] text-muted-foreground leading-normal line-clamp-1">
                  {agent.role || agent.description}
                </span>
                <span className="text-[8px] text-hint font-mono">
                  {agent.id}
                </span>
              </div>
            ))
          ) : (
            <span className="text-[10px] text-hint py-2 text-center">暂无智能体</span>
          )}
        </div>
      </div>

      {/* 技能组件 */}
      <div className="bg-card border border-border/40 rounded-lg p-3 flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground/80 border-b border-border/30 pb-1.5">
          <Zap className="size-3.5 text-warning" />
          <span>技能组件</span>
          <span className="ml-auto text-[10px] bg-warning/10 text-warning px-1.5 py-0.2 rounded-full font-mono font-semibold">
            {displaySkills.length}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5 max-h-[150px] overflow-y-auto pr-1">
          {displaySkills.length > 0 ? (
            displaySkills.map((cap) => (
              <span
                key={cap.id}
                title={`${cap.id}@v${cap.version} — ${cap.description || ""}`}
                className="inline-flex items-center gap-1 rounded-lg bg-warning/5 border border-warning/10 text-[10px] text-warning font-medium px-2 py-1"
              >
                <span>{cap.displayName || cap.id}</span>
                <span className="text-[8px] text-warning/70 font-mono">v{cap.version}</span>
              </span>
            ))
          ) : (
            <span className="text-[10px] text-hint py-2 w-full text-center">暂无技能</span>
          )}
        </div>
      </div>

      {/* 工作流模板 */}
      <div className="bg-card border border-border/40 rounded-lg p-3 flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground/80 border-b border-border/30 pb-1.5">
          <Boxes className="size-3.5 text-success" />
          <span>工作流模板</span>
          <span className="ml-auto text-[10px] bg-success/10 text-success px-1.5 py-0.2 rounded-full font-mono font-semibold">
            {displayWorkflows.length}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5 max-h-[150px] overflow-y-auto pr-1">
          {displayWorkflows.length > 0 ? (
            displayWorkflows.map((cap) => (
              <span
                key={cap.id}
                title={`${cap.id}@v${cap.version} — ${cap.description || ""}`}
                className="inline-flex items-center gap-1 rounded-lg bg-success/5 border border-success/10 text-[10px] text-success font-medium px-2 py-1"
              >
                <span>{cap.displayName || cap.id}</span>
                <span className="text-[8px] text-success/70 font-mono">v{cap.version}</span>
              </span>
            ))
          ) : (
            <span className="text-[10px] text-hint py-2 w-full text-center">暂无工作流</span>
          )}
        </div>
      </div>

      {/* 系统连接器 */}
      <div className="bg-card border border-border/40 rounded-lg p-3 flex flex-col gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground/80 border-b border-border/30 pb-1.5">
          <Package className="size-3.5 text-info" />
          <span>系统连接器</span>
          <span className="ml-auto text-[10px] bg-info/10 text-info px-1.5 py-0.2 rounded-full font-mono font-semibold">
            {displayConnectors.length}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5 max-h-[150px] overflow-y-auto pr-1">
          {displayConnectors.length > 0 ? (
            displayConnectors.map((cap) => (
              <span
                key={cap.id}
                title={`${cap.id}@v${cap.version} — ${cap.description || ""}`}
                className="inline-flex items-center gap-1 rounded-lg bg-info/5 border border-info/10 text-[10px] text-info font-medium px-2 py-1"
              >
                <span>{cap.displayName || cap.id}</span>
                <span className="text-[8px] text-info/70 font-mono">v{cap.version}</span>
              </span>
            ))
          ) : (
            <span className="text-[10px] text-hint py-2 w-full text-center">暂无连接器</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// 行业包卡片（核心组件）
// ============================================================

function PackCard({
  available,
  installation,
  allInstallations,
  onInstall,
  onActivate,
  onDeactivate,
  onRollback,
  onUninstall,
  operating,
}: {
  available: AvailablePack;
  installation?: PackInstallation;
  allInstallations: PackInstallation[];
  onInstall: (packId: string) => void;
  onActivate: (packId: string) => void;
  onDeactivate: (packId: string) => void;
  onRollback: (packId: string) => void;
  onUninstall: (packId: string, version: string) => void;
  operating: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [timelineExpanded, setTimelineExpanded] = useState(false);

  const isInstalled = installation?.status === "installed";
  const isPaused = installation?.status === "paused";
  const isFailed = installation?.status === "failed";
  const isDeprecated = installation?.status === "deprecated";
  const isTransitioning =
    installation?.status === "installing" || installation?.status === "uninstalling";

  // 能力计数
  let capCount = 0;
  try {
    capCount = JSON.parse(installation?.installedCapabilities || "[]").length;
  } catch {
    capCount = 0;
  }

  // 可用升级检测
  const hasUpgrade =
    isInstalled && compareVersion(installation!.packVersion, available.version) < 0;

  // 可回滚检测：存在历史 deprecated 版本或 paused 版本
  const hasRollbackTarget = allInstallations.some(
    (i) =>
      i.packId === available.packId &&
      i.id !== installation?.id &&
      (i.status === "deprecated" || i.status === "paused") &&
      i.packVersion !== installation?.packVersion
  );

  // 从 manifest 中提取 compatibleHermesApi（可能是 {min, max} 对象或字符串）
  const compatibleHermesApi =
    extractApiVersion(installation?.manifest?.compatibleHermesApi) ||
    available.compatibleHermesApi;

  return (
    <div
      className={cn(
        "bg-card border-border rounded-lg border p-5 flex flex-col gap-4 transition-all duration-200",
        isInstalled && "border-success/20 ring-1 ring-success/10"
      )}
    >
      {/* 顶部：名称 + 版本 + 状态 + 兼容性 */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="text-2xl">
            {available.gics?.sector ? "🏭" : "📦"}
          </span>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-foreground font-semibold text-sm leading-tight">
                {available.packName}
              </h3>
              <Link href={"/industry-packs/" + available.packId} className="text-[10px] text-brand hover:underline" title="打开通用包控制台">控制台 →</Link>
              {installation && <StatusBadge status={installation.status} />}
            </div>
            <div className="flex items-center gap-2 text-[10px] text-muted-foreground mt-0.5 flex-wrap">
              <span className="font-mono">
                v{isInstalled ? installation?.packVersion : available.version}
              </span>
              <span className="text-hint">·</span>
              <span className="font-mono text-hint">{available.packId}</span>
              <span
                className={
                  available.packType === "official-plugin"
                    ? "rounded-full border border-brand/20 bg-brand/10 px-1.5 py-0.5 text-[9px] text-brand"
                    : "rounded-full border border-info/20 bg-info/10 px-1.5 py-0.5 text-[9px] text-info"
                }
              >
                {available.packType === "official-plugin"
                  ? "官方插件"
                  : "行业包" + (available.gics?.sectorName ? " · " + available.gics.sectorName : "")}
              </span>
              {isInstalled && installation?.installationId && (
                <>
                  <span className="text-hint">·</span>
                  <span
                    className="font-mono text-[9px] text-hint select-all"
                    title={`installationId: ${installation.installationId}`}
                  >
                    {installation.installationId.length > 16
                      ? `${installation.installationId.slice(0, 8)}…${installation.installationId.slice(-6)}`
                      : installation.installationId}
                  </span>
                </>
              )}
              {isInstalled && compatibleHermesApi && (
                <>
                  <span className="text-hint">·</span>
                  <span className="inline-flex items-center gap-1 text-[9px] bg-info/5 border border-info/10 rounded px-1.5 py-0.5 font-mono text-info">
                    <Shield className="size-2.5" />
                    ORRIX API {compatibleHermesApi}
                  </span>
                </>
              )}
              {hasUpgrade && (
                <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 border border-brand/20 px-1.5 py-0.5 text-[9px] font-medium text-brand animate-pulse">
                  <Sparkles className="size-2 shrink-0" />
                  可升级到 v{available.version}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 操作按钮组 */}
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
          {/* 升级 */}
          {hasUpgrade && (
            <button
              type="button"
              onClick={() => onInstall(available.packId)}
              disabled={operating || isTransitioning}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
            >
              <Sparkles className="size-3" />
              升级
            </button>
          )}

          {/* 启用（paused 时可见） */}
          {isPaused && (
            <button
              type="button"
              onClick={() => onActivate(available.packId)}
              disabled={operating || isTransitioning}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
            >
              <Zap className="size-3" />
              启用
            </button>
          )}

          {/* 停用（installed 时可见） */}
          {isInstalled && (
            <button
              type="button"
              onClick={() => onDeactivate(available.packId)}
              disabled={operating || isTransitioning}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-warning hover:bg-warning/10 transition-colors disabled:opacity-50"
            >
              <XCircle className="size-3" />
              停用
            </button>
          )}

          {/* 回滚 */}
          {isInstalled && hasRollbackTarget && (
            <button
              type="button"
              onClick={() => onRollback(available.packId)}
              disabled={operating || isTransitioning}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-brand hover:bg-brand/10 transition-colors disabled:opacity-50"
            >
              <ArrowLeftRight className="size-3" />
              回滚
            </button>
          )}

          {/* 卸载 */}
          {(isInstalled || isPaused) && (
            <button
              type="button"
              onClick={() => onUninstall(available.packId, installation!.packVersion)}
              disabled={operating || isTransitioning}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors disabled:opacity-50"
            >
              <Trash2 className="size-3" />
              卸载
            </button>
          )}

          {/* 安装（未安装、失败、已卸载、已弃用时可见） */}
          {(!installation ||
            isFailed ||
            installation.status === "uninstalled" ||
            isDeprecated) && (
            <button
              type="button"
              onClick={() => onInstall(available.packId)}
              disabled={operating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground hover:bg-brand/90 transition-colors disabled:opacity-50"
            >
              {operating ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Package className="size-3" />
              )}
              {isFailed ? "重试安装" : isDeprecated ? "重新安装" : "安装"}
            </button>
          )}

          {isTransitioning && (
            <Loader2 className="size-4 animate-spin text-info" />
          )}
        </div>
      </div>

      {/* 描述 */}
      <p className="text-muted-foreground text-xs leading-relaxed">
        {available.description}
      </p>

      {/* 底部：能力统计 + 时间线 */}
      <div className="flex items-center justify-between border-t border-border/50 pt-3">
        <div className="flex items-center gap-4">
          {/* 智能体数 */}
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <Sparkles className="size-3 text-brand" />
            <span>{available.agentCount} 智能体</span>
          </div>
          {/* 能力数 */}
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <Boxes className="size-3" />
            <span>
              {isInstalled
                ? `${capCount} 项能力已注册`
                : `${available.capabilityCount} 项能力`}
            </span>
          </div>
          {/* B8：operations / schema / 签名健康度 */}
          {typeof available.operationsCount === "number" && (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Boxes className="size-3" />
              {available.operationsCount} operations
            </span>
          )}
          {typeof available.schemaTableCount === "number" && (
            <span className="text-xs text-muted-foreground flex items-center gap-1">
              <Database className="size-3" />
              {available.schemaTableCount} 张包表
            </span>
          )}
          {available.signature && (
            <span
              className={
                available.signature.valid
                  ? "text-xs text-success flex items-center gap-1"
                  : available.signature.signed
                    ? "text-xs text-destructive flex items-center gap-1"
                    : "text-xs text-hint flex items-center gap-1"
              }
              title={available.signature.keyId ? `签名公钥：${available.signature.keyId}` : "未签名"}
            >
              {available.signature.valid ? "✓ 签名有效" : available.signature.signed ? "签名异常" : "未签名"}
            </span>
          )}
          {/* 安装时间 */}
          {installation?.installedAt && (
            <span className="text-xs text-hint flex items-center gap-1">
              <Clock className="size-3" />
              {new Date(installation.installedAt).toLocaleDateString("zh-CN")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3">
          {/* 事件时间线按钮 */}
          {installation && (
            <button
              type="button"
              onClick={() => setTimelineExpanded(!timelineExpanded)}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-brand transition-colors"
            >
              <History className="size-3.5" />
              <span>事件时间线</span>
              <ChevronDown
                className={cn(
                  "size-3 transition-transform duration-200",
                  timelineExpanded && "rotate-180"
                )}
              />
            </button>
          )}

          {/* 展开能力明细 */}
          {isInstalled && installation?.manifest && (
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              className="flex items-center gap-1 text-xs text-muted-foreground hover:text-brand transition-colors"
            >
              <span>{expanded ? "收起明细" : "能力明细"}</span>
              <ChevronDown
                className={cn(
                  "size-3 transition-transform duration-200",
                  expanded && "rotate-180"
                )}
              />
            </button>
          )}
        </div>
      </div>

      {/* 事件时间线面板 */}
      {timelineExpanded && (
        <div className="border-t border-border/30 pt-3 animate-in fade-in slide-in-from-top-1 duration-200">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground/80 mb-2">
            <History className="size-3.5 text-brand" />
            <span>安装 / 激活 / 回滚事件</span>
          </div>
          <PackTimeline packId={available.packId} />
        </div>
      )}

      {/* 能力明细面板 */}
      {expanded && isInstalled && installation?.manifest && (
        <CapabilityPanel manifest={installation.manifest} packId={available.packId} />
      )}

      {/* 错误消息 */}
      {isFailed && installation?.errorMessage && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <div>
            <span className="font-semibold">安装失败：</span>
            <span>{installation.errorMessage}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================
// 主页面组件
// ============================================================

export default function IndustryPacksPage() {
  const [available, setAvailable] = useState<AvailablePack[]>([]);
  const [installations, setInstallations] = useState<PackInstallation[]>([]);
  const [loading, setLoading] = useState(true);
  // P3-2：新增 fetchError state，用于初始加载失败时展示用户可见反馈
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [operatingPackId, setOperatingPackId] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    type: "success" | "error" | "info";
    message: string;
  } | null>(null);

  // 搜索关键词
  const [searchQuery, setSearchQuery] = useState("");

  // 二次确认弹窗状态
  const [confirmModal, setConfirmModal] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    danger: boolean;
    onConfirm: () => void;
  } | null>(null);

  // ============================================================
  // 数据拉取
  // ============================================================

  const fetchAll = useCallback(async () => {
    try {
      const [instRes, availRes] = await Promise.all([
        fetchWithWorkspace("/api/industry-packs?pageSize=50"),
        fetchWithWorkspace("/api/industry-packs/available"),
      ]);

      // P3-2：HTTP 错误也需设置 fetchError（原实现仅 catch 网络错误）
      if (!instRes.ok && !availRes.ok) {
        throw new Error(`安装列表与可用列表均加载失败（HTTP ${instRes.status}/${availRes.status}）`);
      }

      let allInstalls: any[] = [];
      let allAvailable: any[] = [];
      if (instRes.ok) {
        const data = await instRes.json();
        allInstalls = Array.isArray(data?.data?.packs) ? data.data.packs : [];
      }
      if (availRes.ok) {
        const data = await availRes.json();
        allAvailable = data?.data?.available || data?.available || [];
      }

      // B11 分类：官方插件归属「插件」页；本页只管理 GICS 行业包，二者不交叉展示。
      // 2026-10-28 修复：分类主依据改为安装列表 API 附带的源真相 packType
      // （安装快照 manifest 是裁剪形态无 packType；此前按可用目录反推，库包被
      // available 过滤后官方插件安装记录漏进本页，误触多包激活警告），目录集合作兜底。
      const officialPluginIds = new Set(
        allAvailable
          .filter((p: any) => p?.packType === "official-plugin")
          .map((p: any) => String(p.packId)),
      );
      const isOfficialInstall = (i: any) => {
        if (typeof i?.packType === "string" && i.packType !== "unknown") {
          return i.packType === "official-plugin";
        }
        return officialPluginIds.has(String(i.packId));
      };
      const installedIds = new Set(
        allInstalls
          .filter((i: any) => i?.status === "installed")
          .map((i: any) => String(i.packId)),
      );
      setAvailable(
        allAvailable.filter(
          (p: any) =>
            p?.packType !== "official-plugin" && !installedIds.has(String(p?.packId)),
        ),
      );
      setInstallations(allInstalls.filter((i: any) => !isOfficialInstall(i)));

      // P3-2：成功时清除错误
      setFetchError(null);
    } catch (err) {
      console.error("[IndustryPacks] fetchAll error:", err);
      // P3-2：设置用户可见错误反馈（替代原仅 console.error 的静默失败）
      setFetchError(err instanceof Error ? err.message : "行业包数据加载失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // ============================================================
  // Toast
  // ============================================================

  const showToast = (type: "success" | "error" | "info", message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 5000);
  };

  // ============================================================
  // 操作处理
  // ============================================================

  const handleInstall = async (packId: string) => {
    setConfirmModal({
      title: "确认安装",
      message: `即将安装「${packId}」行业包。此操作需 L3 授权，安装后将注册所有能力组件（智能体、技能、工作流、连接器）并写入审计日志。确认继续？`,
      confirmLabel: "确认安装",
      danger: false,
      onConfirm: async () => {
        setConfirmModal(null);
        setOperatingPackId(packId);
        try {
          const res = await fetchWithWorkspace("/api/industry-packs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ packId, confirm: true }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "安装失败");
          showToast("success", `行业包 ${packId} 安装成功，能力组件已注册`);
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("orrix:pack-changed"));
          }
          await fetchAll();
        } catch (err: unknown) {
          showToast(
            "error",
            `安装失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setOperatingPackId(null);
        }
      },
    });
  };

  const handleActivate = async (packId: string) => {
    // P2-2-1 修复：activate 增加 confirm modal（与 deactivate 对称）
    // 行业包激活会改写能力注册表，影响在线智能体行为
    setConfirmModal({
      title: "确认激活",
      message: `确认激活「${packId}」行业包？激活后将注册其能力组件，可能影响在线智能体行为。`,
      confirmLabel: "确认激活",
      danger: false,
      onConfirm: async () => {
        setConfirmModal(null);
        setOperatingPackId(packId);
        try {
          const res = await fetchWithWorkspace(`/api/industry-packs/${packId}/activate`, {
            method: "POST",
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "激活失败");
          showToast("success", `行业包 ${packId} 已启用`);
          await fetchAll();
        } catch (err: unknown) {
          showToast(
            "error",
            `激活失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setOperatingPackId(null);
        }
      },
    });
  };

  const handleDeactivate = async (packId: string) => {
    setConfirmModal({
      title: "确认停用",
      message: `确认停用「${packId}」行业包？系统将软下线其所有能力组件。能力注册表将标记为 deprecated，不会物理删除数据。`,
      confirmLabel: "确认停用",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setOperatingPackId(packId);
        try {
          const res = await fetchWithWorkspace(`/api/industry-packs/${packId}/deactivate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ confirm: true }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "停用失败");
          showToast("success", `行业包 ${packId} 已停用，能力组件已软下线`);
          await fetchAll();
        } catch (err: unknown) {
          showToast(
            "error",
            `停用失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setOperatingPackId(null);
        }
      },
    });
  };

  const handleRollback = async (packId: string) => {
    const currentInst = installations.find(
      (i) => i.packId === packId && i.status === "installed"
    );
    const targetInst = installations.find(
      (i) =>
        i.packId === packId &&
        i.id !== currentInst?.id &&
        (i.status === "deprecated" || i.status === "paused")
    );

    const fromVer = currentInst?.packVersion || "?";
    const toVer = targetInst?.packVersion || "?";

    setConfirmModal({
      title: "⚠️ 确认回滚",
      message: `即将回滚「${packId}」行业包：v${fromVer} → v${toVer}。\n\n该操作将：\n• 废弃当前版本 (v${fromVer}) 的所有已注册能力\n• 恢复上一版本 (v${toVer}) 的全部能力与智能体\n• 写入高危审计日志\n\n此操作为 HIGH risk，需要 confirmationToken 确认。`,
      confirmLabel: `确认回滚到 v${toVer}`,
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setOperatingPackId(packId);
        try {
          const res = await fetchWithWorkspace(`/api/industry-packs/${packId}/rollback`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // P2-3：移除硬编码 token，改用 confirm 信号；后端从 env 读取真实 token 自行校验
            body: JSON.stringify({
              confirm: true,
              targetVersion: targetInst?.packVersion || undefined,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "回滚失败");
          showToast(
            "success",
            `回滚完成：v${data.rolledBackFrom} → v${data.rolledBackTo}`
          );
          await fetchAll();
        } catch (err: unknown) {
          showToast(
            "error",
            `回滚失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setOperatingPackId(null);
        }
      },
    });
  };

  const handleUninstall = async (packId: string, version: string) => {
    setConfirmModal({
      title: "确认卸载",
      message: `确认卸载「${packId}」v${version}？系统将以 Graceful Deprecation 方式废弃所有已注册能力，不会物理删除数据。`,
      confirmLabel: "确认卸载",
      danger: true,
      onConfirm: async () => {
        setConfirmModal(null);
        setOperatingPackId(packId);
        try {
          const res = await fetchWithWorkspace(`/api/industry-packs/${packId}/${version}`, {
            method: "DELETE",
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "卸载失败");
          showToast("success", `行业包 ${packId} 已卸载`);
          await fetchAll();
        } catch (err: unknown) {
          showToast(
            "error",
            `卸载失败：${err instanceof Error ? err.message : "未知错误"}`
          );
        } finally {
          setOperatingPackId(null);
        }
      },
    });
  };

  // ============================================================
  // 多 pack 激活警告
  // ============================================================

  const activeIndustryPacks = installations.filter((i) => {
    if (i.status !== "installed") return false;
    const targetInd =
      i.manifest?.targetIndustry || i.manifest?.industry;
    return targetInd && targetInd !== "general";
  });

  // ============================================================
  // 分段 / 搜索 派生数据
  // ============================================================

  const q = searchQuery.trim().toLowerCase();

  // 已安装分区（内部）：status === installed / paused
  const installedPacks = installations.filter(
    (i) => i.status === "installed" || i.status === "paused"
  );

  // 内部"可用行业包"列表（available 优先，安装记录反向派生兜底）
  const internalCatalog: AvailablePack[] =
    available.length > 0
      ? available
      : (installations
          .filter((i, idx, arr) => arr.findIndex((x) => x.packId === i.packId) === idx)
          .map((i) => ({
            packId: i.packId,
            packName: i.packName || i.packId,
            version: i.packVersion,
            description: i.manifest?.description || "",
            targetIndustry:
              i.manifest?.targetIndustry || i.manifest?.industry || "general",
            compatibleHermesApi: extractApiVersion(i.manifest?.compatibleHermesApi),
            compatibleRuntimeApi: extractApiVersion(i.manifest?.compatibleRuntimeApi),
            capabilityCount: JSON.parse(i.installedCapabilities || "[]").length,
            agentCount: (i.manifest?.agents || []).length,
          })) as AvailablePack[]);

  // 内部搜索过滤
  const filteredInternal = q
    ? internalCatalog.filter(
        (p) =>
          p.packName.toLowerCase().includes(q) ||
          p.packId.toLowerCase().includes(q) ||
          (p.description || "").toLowerCase().includes(q)
      )
    : internalCatalog;

  // ============================================================
  // 内部插件卡片渲染（PackCard 包装：解析激活安装记录）
  // ============================================================

  function renderInternalCard(pack: AvailablePack) {
    // 取该 packId 下最新的 installed 或 paused 记录
    const relevantInstallations = installations
      .filter((i) => i.packId === pack.packId)
      .sort(
        (a, b) =>
          new Date(b.installedAt || b.createdAt).getTime() -
          new Date(a.installedAt || a.createdAt).getTime()
      );

    const activeInstallation =
      relevantInstallations.find(
        (i) => i.status === "installed" || i.status === "paused"
      ) || relevantInstallations[0];

    return (
      <PackCard
        key={pack.packId}
        available={pack}
        installation={activeInstallation}
        allInstallations={installations}
        onInstall={handleInstall}
        onActivate={handleActivate}
        onDeactivate={handleDeactivate}
        onRollback={handleRollback}
        onUninstall={handleUninstall}
        operating={operatingPackId === pack.packId}
      />
    );
  }

  // ============================================================
  // 渲染
  // ============================================================

  return (
    <PageTransition>
      <div className="p-6 max-w-7xl mx-auto space-y-6 pb-12">
        {installations.find((i) => i.status === "installed") && (
          <GovernanceEvidencePanel
            proposalId={installations.find((i) => i.status === "installed")?.packId}
            compact
          />
        )}
        <PageHeader
          title="行业包"
          description="GICS 行业包（绑定具体行业垂直）：安装、激活、回滚与能力查看。跨行业官方插件请前往「插件」页安装与管理。"
          actions={
            <button
              type="button"
              onClick={fetchAll}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent transition-colors disabled:opacity-50"
            >
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
              刷新
            </button>
          }
        />

        {/* 搜索框 */}
        <div className="relative">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索行业包"
            aria-label="搜索行业包"
            className="w-full rounded-lg border border-border bg-card pl-10 pr-4 py-2.5 text-sm text-foreground placeholder:text-hint focus:outline-none focus:ring-2 focus:ring-brand/40 transition-shadow"
          />
        </div>

        {/* P3-2：初始加载错误反馈（原实现仅 console.error，用户无可见反馈） */}
        {fetchError && (
          <div className="w-full p-4 border border-destructive/20 bg-destructive/5 rounded-lg flex items-start gap-2.5 text-sm text-destructive">
            <AlertTriangle className="size-5 shrink-0 mt-0.5" />
            <div className="flex-1">
              <span className="font-semibold">数据加载失败：</span>
              <span className="text-destructive/80 ml-1">{fetchError}</span>
              <button
                type="button"
                onClick={() => fetchAll()}
                className="ml-3 underline text-xs text-destructive hover:text-destructive"
              >
                重试
              </button>
            </div>
          </div>
        )}

        {/* 多 pack 同时激活警告 */}
        {activeIndustryPacks.length > 1 && (
          <div className="w-full p-4 border border-destructive/20 bg-destructive/5 rounded-lg flex items-center gap-2.5 text-sm text-destructive">
            <AlertTriangle className="size-5 shrink-0" />
            <div>
              <span className="font-semibold">系统警告：</span>
              检测到同时激活了 {activeIndustryPacks.length} 个行业包（
              {activeIndustryPacks.map((p) => p.packId).join("、")}
              ），可能导致智能体职责冲突。建议停用无关行业包以防止数据交叉污染。
            </div>
          </div>
        )}

        {/* Toast 通知 */}
        {toast && (
          <div
            className={cn(
              "flex items-center gap-2 rounded-lg border px-4 py-3 text-sm animate-in fade-in slide-in-from-top-2 duration-200",
              toast.type === "success" &&
                "border-success/20 bg-success/10 text-success",
              toast.type === "error" &&
                "border-destructive/20 bg-destructive/5 text-destructive",
              toast.type === "info" &&
                "border-info/20 bg-info/5 text-info"
            )}
          >
            {toast.type === "success" ? (
              <CheckCircle2 className="size-4 shrink-0" />
            ) : toast.type === "error" ? (
              <AlertTriangle className="size-4 shrink-0" />
            ) : (
              <Loader2 className="size-4 shrink-0 animate-spin" />
            )}
            {toast.message}
          </div>
        )}

        {/* 加载骨架 */}
        {loading ? (
          <div className="grid gap-4">
            {[1, 2].map((i) => (
              <div
                key={i}
                className="bg-card border-border animate-pulse rounded-lg border p-5 h-40"
              />
            ))}
          </div>
        ) : internalCatalog.length === 0 && installations.length === 0 ? (
          <EmptyState
            icon={Package}
            title="尚未启用任何数字员工岗位包"
            description="当前工作空间尚未激活行业包。您可以点击右上角“刷新”重新扫描本地资产，或联系您的系统管理员部署行业包资源。"
          />
        ) : (
          <div className="space-y-8">
            {/* 已安装分区 */}
            {installedPacks.length > 0 && !q && (
              <div className="space-y-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
                  <ChevronRight className="size-3" />
                  已安装
                  <span className="text-hint ml-auto">{installedPacks.length}</span>
                </div>
                <div className="grid gap-4">
                  {internalCatalog
                    .filter((p) =>
                      installedPacks.some((i) => i.packId === p.packId)
                    )
                    .map((pack) => renderInternalCard(pack))}
                </div>
              </div>
            )}

            {/* 可用行业包分区（搜索时包含已安装项，便于命中展示） */}
            <div className="space-y-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
                <ChevronRight className="size-3" />
                可用行业包
                <span className="text-hint ml-auto">{filteredInternal.length}</span>
              </div>
              <div className="grid gap-4">
                {filteredInternal.length > 0 ? (
                  filteredInternal.map((pack) => renderInternalCard(pack))
                ) : (
                  <EmptyState
                    icon={Search}
                    title="未找到匹配的行业包"
                    description={`没有与「${searchQuery}」匹配的行业包，请更换关键词。`}
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {/* 二次确认弹窗 —— P3 修复：使用共享 ConfirmModal 组件 */}
        {confirmModal && (
          <SharedConfirmModal
            open={true}
            title={confirmModal.title}
            message={confirmModal.message}
            confirmLabel={confirmModal.confirmLabel}
            danger={confirmModal.danger}
            onConfirm={confirmModal.onConfirm}
            onCancel={() => setConfirmModal(null)}
          />
        )}
      </div>
    </PageTransition>
  );
}
