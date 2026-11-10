"use client";

import type { Connector } from "@/types";
import { cn } from "@/lib/utils";
import { ShieldAlert, CheckCircle2, XCircle, Shield, Lock, Loader2, RefreshCw, Plug, ShieldOff, X, Eye, EyeOff } from "lucide-react";
import { useState, useEffect } from "react";
import { toast } from "sonner";

/**
 * 页面级健康检查缓存 —— v3.44.x 性能优化
 *
 * 痛点：连接器页面一次渲染 N 张卡片，每张卡片 useEffect 都调一次
 *       `/api/connectors/${id}/health`，N 张卡 = N 个并发请求瀑布，
 *       在低带宽/冷启动连接器场景下会让整页明显延迟。
 *
 * 范式：页面级 in-flight Map + result Map；同一 id 只发一次请求，
 *       多个组件订阅同一份结果。
 *
 * 用法：组件 mount 时 subscribeHealth(id, onResult, etag)
 *       卸载时 unsubscribeHealth(id, onResult)
 */
type HealthResult = {
  status: "healthy" | "degraded" | "unreachable" | "unconfigured" | "checking" | "pending_approval";
  latency: number | null;
};

const healthInflight = new Map<string, Promise<HealthResult>>();
const healthCache = new Map<string, { result: HealthResult; cachedAt: number }>();
const healthListeners = new Map<string, Set<(r: HealthResult) => void>>();
const HEALTH_CACHE_TTL_MS = 60_000; // 60s 内同 id 不重发请求

async function fetchHealthOnce(id: string): Promise<HealthResult> {
  // 命中缓存直接返回（不论订阅者几个）
  const cached = healthCache.get(id);
  if (cached && Date.now() - cached.cachedAt < HEALTH_CACHE_TTL_MS) {
    return cached.result;
  }
  // 同一 id 已有 in-flight 请求，复用
  const inflight = healthInflight.get(id);
  if (inflight) return inflight;

  const p = (async () => {
    try {
      const res = await fetch(`/api/connectors/${id}/health`);
      if (res.ok) {
        const data = await res.json();
        const result: HealthResult = {
          status: data.status ?? "healthy",
          latency: data.latency ?? 20,
        };
        healthCache.set(id, { result, cachedAt: Date.now() });
        return result;
      }
      // 404/400 = 未配置；其他 = 不可达
      const result: HealthResult = {
        status: res.status === 404 || res.status === 400 ? "unconfigured" : "unreachable",
        latency: null,
      };
      healthCache.set(id, { result, cachedAt: Date.now() });
      return result;
    } catch {
      const result: HealthResult = { status: "unreachable", latency: null };
      healthCache.set(id, { result, cachedAt: Date.now() });
      return result;
    } finally {
      healthInflight.delete(id);
    }
  })();
  healthInflight.set(id, p);
  return p;
}

function notifyHealth(id: string, result: HealthResult) {
  const set = healthListeners.get(id);
  if (!set) return;
  set.forEach((cb) => cb(result));
}

function subscribeHealth(
  id: string,
  cb: (r: HealthResult) => void,
): () => void {
  let set = healthListeners.get(id);
  if (!set) {
    set = new Set();
    healthListeners.set(id, set);
  }
  set.add(cb);
  // 订阅时如果有缓存直接给到订阅者（避免额外等待）
  const cached = healthCache.get(id);
  if (cached && Date.now() - cached.cachedAt < HEALTH_CACHE_TTL_MS) {
    cb(cached.result);
  } else {
    // 否则启动一次 fetch，结果会通过 notifyHealth 广播
    fetchHealthOnce(id).then((r) => notifyHealth(id, r));
  }
  return () => {
    set!.delete(cb);
    if (set!.size === 0) healthListeners.delete(id);
  };
}

/** 连接器分类中文映射 */
const CATEGORY_LABEL: Record<Connector["category"], string> = {
  email: "邮件",
  im: "即时通讯",
  crm: "CRM",
  erp: "ERP",
  document: "文档",
  data: "数据",
  api: "API",
};

/** 自动化等级中文映射 */
const AUTOMATION_LABEL: Record<string, string> = {
  L1: "L1·自动",
  L2: "L2·半自动",
  L3: "L3·需审批",
  L4: "L4·人工",
};

const BRAND_LOGOS: Record<string, string> = {
  'Gmail': '/logos/gmail.svg',
  'Outlook': '/logos/outlook.svg',
  'Slack': '/logos/slack.svg',
  'Discord': '/logos/discord.svg',
  'HubSpot': '/logos/hubspot.svg',
  'SAP Business One': '/logos/sap.svg',
  'Notion': '/logos/notion.svg',
  'Google Drive': '/logos/googledrive.svg',
  'Stripe': '/logos/stripe.svg',
  'GitHub': '/logos/github.svg',
  // 外贸专属
  '外贸邮件群发器': '/logos/sendgrid.svg',
  'WhatsApp Bulk Sender': '/logos/whatsapp.svg',
  '海关数据分析器': '/logos/trade.svg',
  'Alibaba RFQ 同步器': '/logos/alibaba.svg',
  '外贸客户管理(CRM)连接器': '/logos/salesforce.svg',
  '外贸工厂 ERP 同步器': '/logos/odoo.svg',
  '外贸报价计算引擎': '/logos/xe.svg',
  '外贸物流运费跟踪器': '/logos/flexport.svg',
  '外贸多语种合同解析器': '/logos/docusign.svg',
  '外贸海关关税计算器': '/logos/wto.svg',
};

export function ConnectorIcon({ name, emoji, className }: { name: string; emoji: string; className?: string }) {
  const logoUrl = BRAND_LOGOS[name];
  if (logoUrl) {
    return (
      <div className={cn("size-10 rounded-lg bg-white flex items-center justify-center border border-border/80  shrink-0 p-1.5", className)}>
        <img
          src={logoUrl}
          alt={name}
          className="size-7 object-contain rounded"
        />
      </div>
    );
  }
  return (
    <span className={cn("text-3xl leading-none shrink-0", className)} role="img" aria-label={name}>
      {emoji}
    </span>
  );
}

interface ConnectorCardProps {
  connector: Connector;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onStatusChange?: (id: string, nextStatus: "connected" | "available") => void;
}

/**
 * 连接器卡片
 * —— 用于智慧大脑 → 连接器 MCP 页面，展示连接器状态、健康指标与自动化等级
 *
 * 三域归属：OpenClaw Execution Runtime（UI 投影）
 */
export function ConnectorCard({
  connector,
  onConnect,
  onDisconnect,
  onStatusChange,
}: ConnectorCardProps) {
  const successRate = connector.successRate;
  const failureRate = connector.failureRate;
  const autoLevel = connector.requiredAutomationLevel || "L1";
  const isHighRisk = autoLevel === "L3" || autoLevel === "L4";

  // 后端富化时注入的扩展字段（未在 Connector 类型中声明的可选字段）
  const conn: Connector & {
    requiredEnvVars?: string[];
    dataAccess?: string[];
    envVars?: Array<{
      key: string;
      label?: string;
      required?: boolean;
      placeholder?: string;
      /** 2026-11-10：服务端已注入同名环境变量（只下发布尔） */
      envConfigured?: boolean;
    }>;
  } = connector;

  /** 快速接入向导字段：优先结构化 envVars（有标签/占位），且只列必填项；
   *  可选项（WhatsApp 号码/WABA ID）由系统自动发现，不再塞进向导。 */
  const wizardVars = (() => {
    const structured = conn.envVars?.filter((v) => v.required !== false) ?? [];
    if (structured.length > 0) return structured;
    return (conn.requiredEnvVars ?? []).map((key) => ({
      key,
      label: key,
      required: true,
      placeholder: `请输入 ${key} 的值`,
      envConfigured: false,
    }));
  })();
  // 服务端 env 零输入仅对 WhatsApp 开放（与 Drawer.Config / setup 服务端一致）
  const envFallbackSupported =
    (connector as { registryType?: string | null }).registryType === "whatsapp";
  const wizardEnvReady =
    envFallbackSupported &&
    wizardVars.length > 0 &&
    wizardVars.every((v) => v.envConfigured);

  // 状态管理
  const [healthStatus, setHealthStatus] = useState<
    "checking" | "healthy" | "degraded" | "unreachable" | "unconfigured" | "pending_approval"
  >("unconfigured");
  const [latency, setLatency] = useState<number | null>(null);

  // Modal 控制
  const [showSetupWizard, setShowSetupWizard] = useState(false);
  const [showDisconnectConfirm, setShowDisconnectConfirm] = useState(false);

  // 向导表单字段
  const [wizardCredentials, setWizardCredentials] = useState<Record<string, string>>({});
  const [showPassword, setShowPassword] = useState<Record<string, boolean>>({});
  const [confirmRiskAcknowledged, setConfirmRiskAcknowledged] = useState(false);
  const [testBeforeSave, setTestBeforeSave] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);

  // 加载时自适应触发健康检测
  useEffect(() => {
    if ((connector.status as string) === "pending_approval") {
      setHealthStatus("pending_approval");
      return;
    }
    if (connector.status !== "connected") {
      setHealthStatus("unconfigured");
      return;
    }
    // 仅 connected 状态才订阅健康检查 —— 走页面级缓存，N 张卡片共用 1 次请求
    setHealthStatus("checking");
    const unsubscribe = subscribeHealth(connector.id, (r) => {
      setHealthStatus(r.status);
      setLatency(r.latency);
    });
    return unsubscribe;
  }, [connector.id, connector.status]);

  // 健康检测触发器（用户手动点 "检测" 时调用）—— 走同一个缓存，强制刷新
  const runHealthCheck = async (id: string) => {
    setHealthStatus("checking");
    healthCache.delete(id); // 让缓存失效，强制重新拉一次
    const r = await fetchHealthOnce(id);
    notifyHealth(id, r);
    setHealthStatus(r.status);
    setLatency(r.latency);
  };

  // 快速向导配置打开时初始化表单
  const openSetupWizard = (id: string) => {
    const initialCreds: Record<string, string> = {};
    wizardVars.forEach((v) => {
      initialCreds[v.key] = "";
    });
    setWizardCredentials(initialCreds);
    setConfirmRiskAcknowledged(false);
    setWizardError(null);
    setShowSetupWizard(true);
  };

  // 快速向导配置提交
  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmRiskAcknowledged) {
      setWizardError("必须勾选并确认已了解连接器数据访问范围");
      return;
    }

    // 服务端已有环境变量时允许留空（与 Drawer.Config 及 setup 服务端语义一致）
    const missing = wizardVars
      .filter(
        (v) =>
          !wizardCredentials[v.key]?.trim() &&
          !(envFallbackSupported && v.envConfigured),
      )
      .map((v) => v.label || v.key);
    if (missing.length > 0) {
      setWizardError(`请填写所有必需凭证字段：${missing.join("、")}`);
      return;
    }

    setIsSubmitting(true);
    setWizardError(null);

    try {
      const res = await fetch(`/api/connectors/${connector.id}/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          credentials: wizardCredentials,
          confirmRiskAcknowledged: true,
          testBeforeSave,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "配置保存失败");
      }

      toast.success(data.message || "连接器配置成功！");
      setShowSetupWizard(false);

      if (data.status === "pending_approval") {
        setHealthStatus("pending_approval");
      } else {
        setHealthStatus("healthy");
        runHealthCheck(connector.id);
      }

      // 通知列表页刷新数据
      if (onConnect) onConnect();
      if (onStatusChange) onStatusChange(connector.id, "connected");
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  // 切换密码可见性
  const togglePasswordVisibility = (key: string) => {
    setShowPassword((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // 断开连接逻辑
  const toggleConnection = (id: string) => {
    const nextStatus = connector.status === "connected" ? "available" : "connected";
    if (nextStatus === "available") {
      if (onDisconnect) onDisconnect();
      if (onStatusChange) onStatusChange(id, "available");
      setHealthStatus("unconfigured");
      toast.success("已成功断开连接");
    }
  };

  const confirmDisconnect = (id: string) => {
    setShowDisconnectConfirm(true);
  };

  const handleDisconnectConfirm = () => {
    setShowDisconnectConfirm(false);
    if (onDisconnect) onDisconnect();
    if (onStatusChange) onStatusChange(connector.id, "available");
    setHealthStatus("unconfigured");
    toast.success("高风险连接器已安全断开，安全审计日志已写入");
  };

  const reconnect = (id: string) => {
    runHealthCheck(id);
    if (onConnect) onConnect();
    if (onStatusChange) onStatusChange(id, "connected");
  };

  return (
    <div className="bg-card border-border rounded-card border p-5 flex flex-col justify-between min-h-[180px] text-left">
      {/* 顶部：iconEmoji + 名称 + category badge */}
      <div>
        <div className="flex items-start gap-3">
          <ConnectorIcon name={connector.name} emoji={connector.iconEmoji} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-foreground truncate text-sm font-semibold">
                {connector.name}
              </h3>
              {/* 分类 badge — 灰底白字（视觉降噪）*/}
              <span className="bg-accent text-foreground/80 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide">
                {CATEGORY_LABEL[connector.category]}
              </span>
              {connector.packId && (
                <span className="bg-accent text-foreground/80 shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium">
                  {connector.packId}
                </span>
              )}

              {/* 授权范围小标签 — 统一白字 */}
              {connector.authScope && (
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-[9px] font-semibold tracking-wide",
                    connector.authScope === "readwrite"
                      ? "bg-accent text-foreground/80"
                      : "bg-accent text-foreground/60",
                  )}
                >
                  {connector.authScope === "readwrite" ? "读写" : "只读"}
                </span>
              )}

              {/* 自动化等级 badge — 仅高风险保留红色，低风险统一白字 */}
              <span
                className={cn(
                  "shrink-0 rounded-full px-2 py-0.5 text-[9px] font-semibold tracking-wide",
                  isHighRisk
                    ? "bg-danger/10 text-danger"
                    : "bg-accent text-foreground/80",
                )}
                title={`调用此连接器需要 ${autoLevel} 级别授权`}
              >
                {isHighRisk && (
                  <ShieldAlert className="size-2.5 inline mr-0.5 -mt-px" />
                )}
                {AUTOMATION_LABEL[autoLevel] || autoLevel}
              </span>
            </div>

            {/* ── 安全状态指示层（核心新增）─────────────── */}
            <div className="flex items-center gap-2 flex-wrap mt-1.5">
              {/* 认证类型徽章 — 统一白字（视觉降噪）*/}
              <span className="text-[9px] px-1.5 py-0.5 rounded font-mono border border-border/60 bg-accent text-foreground/70">
                {conn.authType ?? "无认证"}
              </span>

              {/* 风险等级徽章 — 仅"高风险"保留红色；中风险保留浅红警示；低风险统一灰白 */}
              <span className={cn(
                "text-[9px] px-1.5 py-0.5 rounded border flex items-center gap-0.5",
                conn.riskLevel === "high"
                  ? "bg-danger/10 border-danger/30 text-danger"
                  : conn.riskLevel === "medium"
                    ? "bg-warning/10 border-warning/30 text-warning"
                    : "bg-accent border-border/60 text-foreground/70"
              )}>
                <Shield size={8} />
                {conn.riskLevel === "high" ? "高风险" : conn.riskLevel === "medium" ? "中风险" : "低风险"}
              </span>

              {/* 审批门禁（仅高风险且需要审批的连接器显示 —— 保留红色警示）*/}
              {conn.requiresApproval && (
                <span className="text-[9px] px-1.5 py-0.5 rounded border bg-danger/10 border-danger/30 text-danger flex items-center gap-0.5">
                  <Lock size={8} />
                  需管理员审批
                </span>
              )}
            </div>

            {/* 描述：白字（视觉降噪）*/}
            <p className="text-foreground/80 mt-2 line-clamp-2 text-xs leading-relaxed">
              {connector.description}
            </p>

            {/* 健康指标行 — 成功率仅在异常时显示红字，其它白字 */}
            <div className="mt-2 flex items-center gap-3 text-[11px]">
              {successRate != null && (
                <span
                  className={cn(
                    "inline-flex items-center gap-1 font-medium",
                    successRate >= 95
                      ? "text-foreground/80"
                      : successRate >= 80
                        ? "text-foreground/80"
                        : "text-danger",
                  )}
                >
                  <CheckCircle2 className="size-3" />
                  {successRate}%
                </span>
              )}
              {failureRate != null && failureRate > 0 && (
                <span className="text-danger inline-flex items-center gap-1 font-medium">
                  <XCircle className="size-3" />
                  {failureRate}%
                </span>
              )}
              {connector.lastReceiptAt && (
                <span className="text-foreground/60">
                  {formatRelativeTime(connector.lastReceiptAt)}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── 健康状态实时指示（替换原底端状态栏）─── */}
      <div className="flex items-center justify-between mt-3 pt-3 border-t border-border" onClick={(e) => e.stopPropagation()}>
        {/* 实时健康状态 — 仅保留风险色，其余白字 */}
        <div className="flex items-center gap-1.5">
          {healthStatus === "checking" && (
            <Loader2 size={12} className="animate-spin text-muted-foreground" />
          )}
          {healthStatus === "healthy" && (
            <div className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full bg-success animate-pulse" />
              <span className="text-xs text-foreground/80">
                已连接
                {latency && <span className="text-foreground/60 ml-1">{latency}ms</span>}
              </span>
            </div>
          )}
          {healthStatus === "degraded" && (
            <div className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full bg-warning animate-pulse" />
              <span className="text-xs text-warning">性能下降</span>
            </div>
          )}
          {healthStatus === "unreachable" && (
            <div className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full bg-danger animate-pulse" />
              <span className="text-xs text-danger">连接中断</span>
            </div>
          )}
          {healthStatus === "unconfigured" && (
            <div className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full bg-border" />
              <span className="text-xs text-foreground/70">待配置</span>
            </div>
          )}
          {healthStatus === "pending_approval" && (
            <div className="flex items-center gap-1.5">
              <div className="w-2 h-2 rounded-full bg-warning animate-pulse" />
              <span className="text-xs text-warning">待管理员审批</span>
            </div>
          )}
          {/* v3.44.10-dev 上线标识：区分「已接入（绿）」与「申请中（灰）」 */}
          {connector.status === "connected" && healthStatus !== "healthy" && healthStatus !== "pending_approval" && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold bg-success/10 text-success border border-success/30">
              已接入
            </span>
          )}
          {connector.status !== "connected" && (connector as { registryType?: string | null }).registryType && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold bg-accent text-foreground/70 border border-border/60">
              待配置
            </span>
          )}
          {!(connector as { registryType?: string | null }).registryType && (connector as { applyUrl?: string | null }).applyUrl && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full font-semibold bg-warning/10 text-warning border border-warning/30">
              申请中
            </span>
          )}
        </div>

        {/* 操作按钮 */}
        <div className="flex items-center gap-2">
          {/* 健康检测按钮（已配置的连接器）*/}
          {healthStatus !== "unconfigured" && (
            <button
              onClick={() => runHealthCheck(connector.id)}
              className="text-[11px] text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
            >
              <RefreshCw size={10} />
              检测
            </button>
          )}

          {/* 快速接入向导（未配置的连接器）—— 紫色按钮保留不动（用户要求例外）*/}
          {healthStatus === "unconfigured" && (
            <button
              onClick={() => openSetupWizard(connector.id)}
              className="text-[11px] px-3 py-1 bg-brand/10 border border-brand/20 text-brand rounded-lg hover:bg-brand/20 transition-all flex items-center gap-1"
            >
              <Plug size={10} />
              快速接入
            </button>
          )}

          {/* 高风险：断开按钮 */}
          {healthStatus === "healthy" && conn.riskLevel === "high" && (
            <button
              onClick={() => confirmDisconnect(connector.id)}
              className="text-[11px] text-danger/80 hover:text-danger transition-colors flex items-center gap-1"
            >
              <ShieldOff size={10} />
              断开
            </button>
          )}

          {/* 普通：断开/重连 */}
          {healthStatus === "healthy" && conn.riskLevel !== "high" && (
            <button
              onClick={() => toggleConnection(connector.id)}
              className="text-[11px] text-danger/80 hover:text-danger transition-colors"
            >
              断开
            </button>
          )}
          {(healthStatus === "unreachable" || healthStatus === "degraded") && (
            <button
              onClick={() => reconnect(connector.id)}
              className="text-[11px] px-3 py-1 bg-accent border border-border text-foreground rounded-lg hover:bg-accent/70 transition-all"
            >
              重连
            </button>
          )}
        </div>
      </div>

      {/* ── 快速配置向导弹窗 Modal ─────────────── */}
      {showSetupWizard && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in" onClick={(e) => e.stopPropagation()}>
          <div className="bg-background border border-border rounded-lg shadow-lg w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ConnectorIcon name={connector.name} emoji={connector.iconEmoji} className="size-8" />
                <div>
                  <h3 className="font-semibold text-foreground text-sm">配置连接器: {connector.name}</h3>
                  <p className="text-[10px] text-muted-foreground mt-0.5">三域架构 · 安全执行现场隔离设置</p>
                </div>
              </div>
              <button onClick={() => setShowSetupWizard(false)} className="text-muted-foreground hover:text-foreground transition-colors p-1.5 rounded-lg hover:bg-accent">
                <X size={16} />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleSetupSubmit} className="flex-1 overflow-y-auto px-6 py-4 flex flex-col gap-4 text-xs">
              {wizardError && (
                <div className="bg-danger/10 border border-danger/20 text-danger p-3 rounded-lg flex items-start gap-2">
                  <ShieldAlert className="size-4 shrink-0 mt-0.5" />
                  <span>{wizardError}</span>
                </div>
              )}

              {/* 环境变量敏感项列表（2026-11-10：只列必填项 + 友好标签；
                  服务端已配置的字段可留空，与 Drawer.Config 语义一致） */}
              {wizardVars.length > 0 && (
                <div className="flex flex-col gap-3">
                  <h4 className="font-medium text-foreground border-b border-border pb-1.5">
                    运行必需凭证 (Encrypted API Credentials)
                  </h4>
                  {wizardEnvReady && (
                    <div className="bg-success/5 border border-success/20 text-success rounded-lg p-2.5 text-[10px] leading-relaxed">
                      已检测到服务器环境变量：{wizardVars.map((v) => v.key).join("、")}
                      ，无需重复填写，直接提交即可。
                    </div>
                  )}
                  {wizardVars.map((v) => (
                    <div key={v.key} className="flex flex-col gap-1.5">
                      <label className="text-[10px] text-muted-foreground flex flex-wrap items-center gap-1.5">
                        <Lock size={9} />
                        <span className="text-foreground font-medium">
                          {v.label && v.label !== v.key ? v.label : v.key}
                        </span>
                        {envFallbackSupported && v.envConfigured && (
                          <span className="bg-success/10 text-success rounded px-1.5 py-0.5 text-[9px] font-semibold">
                            服务器已配置
                          </span>
                        )}
                      </label>
                      {v.label && v.label !== v.key && (
                        <span className="font-mono text-[9px] text-muted-foreground/70">
                          {v.key}
                        </span>
                      )}
                      <div className="relative">
                        <input
                          type={showPassword[v.key] ? "text" : "password"}
                          value={wizardCredentials[v.key] || ""}
                          onChange={(e) =>
                            setWizardCredentials({
                              ...wizardCredentials,
                              [v.key]: e.target.value,
                            })
                          }
                          className="w-full bg-accent border border-border rounded-lg pl-3 pr-10 py-2 font-mono text-[11px] placeholder-muted-foreground focus:outline-none focus:border-brand transition-colors text-foreground"
                          placeholder={
                            envFallbackSupported && v.envConfigured
                              ? "已检测到服务器环境变量，可留空"
                              : v.placeholder || `请输入 ${v.key} 的值`
                          }
                          autoComplete="new-password"
                          required={!(envFallbackSupported && v.envConfigured)}
                        />
                        <button
                          type="button"
                          onClick={() => togglePasswordVisibility(v.key)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                        >
                          {showPassword[v.key] ? <EyeOff size={13} /> : <Eye size={13} />}
                        </button>
                      </div>
                    </div>
                  ))}
                  {(connector as { registryType?: string | null }).registryType ===
                    "whatsapp" && (
                    <p className="text-[10px] text-muted-foreground leading-relaxed">
                      保存时会真实校验 Token，并自动发现电话号码 ID / WABA ID；校验通过才激活。
                    </p>
                  )}
                </div>
              )}

              {/* 权限审查范围 */}
              <div className="bg-accent/50 border border-border p-3.5 rounded-lg flex flex-col gap-2">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <Shield size={12} className="text-brand" />
                  <span>数据访问审查 (Data Access Boundary)</span>
                </div>
                <div className="text-[11px] text-muted-foreground leading-relaxed pl-4 list-disc flex flex-col gap-1">
                  {(conn.dataAccess ?? []).length > 0 ? (
                    (conn.dataAccess ?? []).map((access: string, i: number) => (
                      <span key={i} className="flex items-center gap-1.5">
                        <span className="w-1 h-1 rounded-full bg-brand" />
                        {access}
                      </span>
                    ))
                  ) : (
                    <span>该连接器具有基本的读写和执行权限。</span>
                  )}
                </div>
              </div>

              {/* 安全复选框 */}
              <div className="flex flex-col gap-2.5 mt-2">
                <label className="flex items-start gap-2 cursor-pointer text-muted-foreground hover:text-foreground select-none">
                  <input
                    type="checkbox"
                    checked={confirmRiskAcknowledged}
                    onChange={(e) => setConfirmRiskAcknowledged(e.target.checked)}
                    className="mt-0.5 rounded border-border text-brand focus:ring-brand size-3.5 bg-accent"
                  />
                  <span>我确认已了解该连接器的授权边界，允许其依照上述访问范围读写我的数据。</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-muted-foreground hover:text-foreground select-none">
                  <input
                    type="checkbox"
                    checked={testBeforeSave}
                    onChange={(e) => setTestBeforeSave(e.target.checked)}
                    className="rounded border-border text-brand focus:ring-brand size-3.5 bg-accent"
                  />
                  <span>保存前执行连通性自检（推荐，阻断错误配置）</span>
                </label>
              </div>

              {/* Modal Footer */}
              <div className="border-t border-border pt-4 mt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowSetupWizard(false)}
                  className="px-4 py-2 border border-border rounded-lg hover:bg-accent text-foreground transition-colors font-medium"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 bg-brand text-brand-foreground rounded-lg hover:bg-brand/90 transition-colors font-medium flex items-center gap-2 disabled:opacity-50"
                >
                  {isSubmitting && <Loader2 size={13} className="animate-spin" />}
                  {isHighRisk && conn.requiresApproval ? "保存并提交审批" : "保存并激活"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── 高风险断连二次确认 Modal ─────────────── */}
      {showDisconnectConfirm && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in" onClick={(e) => e.stopPropagation()}>
          <div className="bg-background border border-border rounded-lg shadow-lg w-full max-w-md overflow-hidden">
            <div className="px-6 py-5 border-b border-border flex items-center gap-3">
              <div className="size-10 rounded-full bg-danger/10 flex items-center justify-center text-danger">
                <ShieldAlert size={20} />
              </div>
              <div>
                <h3 className="font-semibold text-foreground text-sm">高风险断开操作确认</h3>
                <p className="text-[10px] text-muted-foreground">三域安全 · 安全审计级断连拦截</p>
              </div>
            </div>
            <div className="p-6 text-xs text-muted-foreground leading-relaxed flex flex-col gap-4">
              <p>
                您正在尝试断开连接器 <strong className="text-foreground">{connector.name}</strong>。该连接器被标识为 <strong className="text-danger">L3/L4 高风险连接器</strong>。
              </p>
              <div className="bg-danger/10 border border-danger/20 text-danger p-3 rounded-lg flex flex-col gap-1.5">
                <span className="font-medium flex items-center gap-1">
                  <ShieldOff size={11} />
                  断开将产生以下影响：
                </span>
                <ul className="list-disc pl-4 flex flex-col gap-1 text-[11px]">
                  <li>立刻吊销该连接器在执行域的全部物理会话与租约。</li>
                  <li>挂起并停止所有正在依赖此连接器的 Agent 和工作流任务。</li>
                  <li>此次阻断性断连动作将被记录入系统高风险审计日志。</li>
                </ul>
              </div>
              <p>请确认您是否了解此操作带来的业务中断风险？</p>

              <div className="border-t border-border pt-4 mt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowDisconnectConfirm(false)}
                  className="px-4 py-2 border border-border rounded-lg hover:bg-accent text-foreground transition-colors font-medium"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleDisconnectConfirm}
                  className="px-4 py-2 bg-danger text-destructive-foreground rounded-lg hover:bg-danger/90 transition-colors font-medium flex items-center gap-1.5"
                >
                  <ShieldOff size={12} />
                  确认安全断开
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** 将 ISO 时间戳转化为相对时间 */
function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}小时前`;
  const days = Math.floor(hours / 24);
  return `${days}天前`;
}
