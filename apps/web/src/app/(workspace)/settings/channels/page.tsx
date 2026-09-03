"use client";

import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import {
  Plug,
  Loader2,
  AlertCircle,
  CheckCircle2,
  XCircle,
  RefreshCw,
  X,
  Monitor,
  Activity,
  Clock,
  Trash2,
  ShieldCheck,
  Send,
  MessageCircle,
  Gamepad2,
  Hash,
  Phone,
  Mail,
  Users,
  Smartphone,
  Bot,
  MessageSquare,
  Webhook,
  Boxes,
  Building2,
  QrCode,
  KeyRound,
  Copy,
  Check,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { Button } from "@/components/ui/button";
import { MetricCard } from "@/components/ui/metric-card";
import { StatusPill } from "@/components/ui/status-pill";
import { PageHeader } from "@/components/common/page-header";
import { QRPlaceholder } from "../../workspace/automations/_components/qr-placeholder";

// ============================================================
// 渠道类型与元数据（对齐 ChannelConfigAdapter ChannelType）
// ============================================================

type ChannelType =
  | "telegram" | "whatsapp" | "discord" | "slack" | "signal"
  | "imessage" | "googlechat" | "irc" | "msteams" | "matrix"
  | "line" | "zalo" | "sms" | "email" | "webhook"
  | "feishu" | "wecom";

type ChannelHealth = "healthy" | "degraded" | "down" | "unconfigured" | "unknown";

interface ChannelStatus {
  channel: string;
  name?: string;
  health: ChannelHealth;
  lastHeartbeat?: string;
  connectedSince?: string;
  error?: string;
  deviceStatus?: string;
  deviceOnline?: boolean;
  activeSessions?: number;
  lastDeliveryAt?: string;
  secretId?: string;
}

/** 渠道中文标签 */
const CHANNEL_LABELS: Record<ChannelType, string> = {
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  discord: "Discord",
  slack: "Slack",
  signal: "Signal",
  imessage: "iMessage",
  googlechat: "Google Chat",
  irc: "IRC",
  msteams: "Microsoft Teams",
  matrix: "Matrix",
  line: "LINE",
  zalo: "Zalo",
  sms: "SMS",
  email: "Email",
  webhook: "Webhook",
  feishu: "飞书",
  wecom: "企业微信",
};

/** 渠道注册元数据（图标 + 主题 + 凭据提示） */
const CHANNEL_META: Record<ChannelType, { icon: React.ComponentType<{ className?: string }>; accent: string; hint: string }> = {
  telegram: { icon: Send, accent: "bg-sky-500/10 text-sky-500", hint: "机器人 Bot Token" },
  whatsapp: { icon: MessageCircle, accent: "bg-green-500/10 text-green-500", hint: "WhatsApp Cloud API Token" },
  discord: { icon: Gamepad2, accent: "bg-indigo-500/10 text-indigo-500", hint: "Bot Token" },
  slack: { icon: Hash, accent: "bg-purple-500/10 text-purple-500", hint: "Bot User OAuth Token" },
  signal: { icon: Phone, accent: "bg-blue-500/10 text-blue-500", hint: "Signal CLI 凭据" },
  imessage: { icon: MessageSquare, accent: "bg-green-500/10 text-green-500", hint: "Apple ID / 设备凭据" },
  googlechat: { icon: Bot, accent: "bg-blue-500/10 text-blue-500", hint: "Google Chat Webhook / Service Account" },
  irc: { icon: Hash, accent: "bg-slate-500/10 text-slate-500", hint: "IRC 服务器密码" },
  msteams: { icon: Users, accent: "bg-violet-500/10 text-violet-500", hint: "Teams Bot Token" },
  matrix: { icon: Boxes, accent: "bg-cyan-500/10 text-cyan-500", hint: "Matrix Access Token" },
  line: { icon: MessageCircle, accent: "bg-green-500/10 text-green-500", hint: "Channel Access Token" },
  zalo: { icon: MessageSquare, accent: "bg-blue-500/10 text-blue-500", hint: "Zalo OA Token" },
  sms: { icon: Smartphone, accent: "bg-amber-500/10 text-amber-500", hint: "Twilio / SMS Provider Token" },
  email: { icon: Mail, accent: "bg-orange-500/10 text-orange-500", hint: "SMTP / SendGrid API Key" },
  webhook: { icon: Webhook, accent: "bg-slate-500/10 text-slate-500", hint: "Webhook 目标 URL" },
  feishu: { icon: MessageSquare, accent: "bg-blue-500/10 text-blue-500", hint: "飞书 App 凭据" },
  wecom: { icon: Building2, accent: "bg-green-500/10 text-green-500", hint: "企业微信应用凭据" },
};

/** 主流渠道分组 */
const MAINSTREAM_CHANNELS: ChannelType[] = [
  "telegram", "whatsapp", "discord", "slack", "signal",
  "imessage", "googlechat", "irc", "msteams", "matrix",
  "line", "zalo", "sms", "email", "webhook",
];
const DOMESTIC_CHANNELS: ChannelType[] = ["feishu", "wecom"];
const ALL_CHANNELS: ChannelType[] = [...MAINSTREAM_CHANNELS, ...DOMESTIC_CHANNELS];

/** 健康状态徽章 */
function HealthBadge({ health }: { health: ChannelHealth }) {
  const meta: Record<ChannelHealth, { label: string; className: string; icon: React.ComponentType<{ className?: string }> }> = {
    healthy: { label: "健康", className: "bg-success/10 text-success border-success/20", icon: CheckCircle2 },
    degraded: { label: "降级", className: "bg-warning/10 text-warning border-warning/20", icon: AlertCircle },
    down: { label: "离线", className: "bg-danger/10 text-danger border-danger/20", icon: XCircle },
    unconfigured: { label: "未配置", className: "bg-muted/50 text-muted-foreground border-border", icon: Plug },
    unknown: { label: "未知", className: "bg-muted/50 text-muted-foreground border-border", icon: AlertCircle },
  };
  const m = meta[health] ?? meta.unknown;
  const Icon = m.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium", m.className)}>
      <Icon className="size-2.5" />
      {m.label}
    </span>
  );
}

// ============================================================
// 渠道类型卡片（常驻网格内）
// ============================================================

function ChannelTypeCard({
  channel,
  configured,
  onClick,
}: {
  channel: ChannelType;
  configured: boolean;
  onClick: () => void;
}) {
  const meta = CHANNEL_META[channel];
  const Icon = meta?.icon ?? Plug;
  const label = CHANNEL_LABELS[channel];
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col items-start gap-2.5 rounded-lg border border-border bg-card p-4 text-left transition-all hover:border-primary/50 hover:shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/40"
    >
      <div className="flex w-full items-center justify-between gap-2">
        <div className={cn("flex size-9 items-center justify-center rounded-lg", meta?.accent ?? "bg-primary/10 text-primary")}>
          <Icon className="size-4.5" />
        </div>
        {configured ? (
          <span className="inline-flex items-center gap-1 rounded-md border border-success/20 bg-success/10 px-1.5 py-0.5 text-[10px] font-medium text-success">
            <CheckCircle2 className="size-2.5" />
            已配置
          </span>
        ) : (
          <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            未配置
          </span>
        )}
      </div>
      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{label}</p>
        <p className="text-[10px] text-hint truncate">{meta?.hint ?? "连接该渠道"}</p>
      </div>
      <span className="mt-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors group-hover:text-primary">
        {configured ? "重新配置" : "去配置"}
        <QrCode className="size-3" />
      </span>
    </button>
  );
}

// ============================================================
// 扫码授权（复用 notification-channels 的 connect / poll 流程）
// ============================================================

function QrAuthSection({
  channel,
  onAuthorized,
}: {
  channel: "feishu" | "wecom";
  onAuthorized: () => void;
}) {
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // 发起连接
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (qrPayload) return;
    setIsLoading(true);
    setError(null);
    fetchWithWorkspace(`/api/notification-channels/${channel}/connect`, {
      method: "POST",
    })
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message ?? `HTTP ${r.status}`);
        return r.json();
      })
      .then((body) => {
        setQrPayload(body.data?.qrPayload ?? null);
      })
      .catch((err) => setError(err?.message ?? "发起连接失败"))
      .finally(() => setIsLoading(false));
  }, [channel, qrPayload]);

  // 轮询（每 3 秒）
  useEffect(() => {
    if (!qrPayload) return;
    const interval = setInterval(async () => {
      try {
        const r = await fetchWithWorkspace(`/api/notification-channels/${channel}/poll`, {
          method: "POST",
        });
        if (!r.ok) return;
        const body = await r.json();
        if (body.data?.status === "connected") {
          onAuthorized();
          clearInterval(interval);
        }
      } catch {
        // 静默继续轮询
      }
    }, 3000);
    return () => clearInterval(interval);
  }, [channel, qrPayload, onAuthorized]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleCopy = async () => {
    if (!qrPayload) return;
    try {
      await navigator.clipboard.writeText(qrPayload);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-3">
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-3">
          <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
          <p className="text-xs text-danger">{error}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setQrPayload(null);
            setError(null);
          }}
        >
          重试
        </Button>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-col items-center gap-3">
        <div className="rounded-xl bg-[var(--qr-surface)] p-3 shadow-sm ring-1 ring-black/5">
          {qrPayload && <QRPlaceholder payload={qrPayload} size={200} />}
        </div>
        <p className="text-sm text-muted-foreground text-center">
          {channel === "feishu"
            ? "用飞书 App 扫一扫并确认授权"
            : "用企业微信 App 扫一扫并确认授权"}
        </p>
      </div>
      <div className="space-y-2">
        <code className="block w-full text-[10px] text-muted-foreground truncate font-mono bg-muted/30 border border-border rounded-md px-2 py-1.5">
          {qrPayload}
        </code>
        <Button
          variant="outline"
          size="sm"
          onClick={handleCopy}
          className="w-full"
        >
          {copied ? (
            <>
              <Check className="size-3" />
              已复制
            </>
          ) : (
            <>
              <Copy className="size-3" />
              复制授权链接
            </>
          )}
        </Button>
      </div>
      <div className="flex items-center gap-2 justify-center text-[10px] text-muted-foreground">
        <span className="inline-block size-1.5 rounded-full bg-primary animate-pulse" />
        等待手机确认…（每 3 秒自动检测）
      </div>
    </div>
  );
}

// ============================================================
// 渠道配置弹窗（TOKEN / 扫码 双模式）
// ============================================================

function ChannelConfigDialog({
  channel,
  onOpenChange,
  onSubmit,
}: {
  channel: ChannelType | null;
  onOpenChange: (v: boolean) => void;
  onSubmit: (body: { channel: ChannelType; name?: string; token?: string; accountId?: string }) => Promise<void>;
}) {
  const [mode, setMode] = useState<"token" | "qr">("token");
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [accountId, setAccountId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  if (!channel) return null;

  const meta = CHANNEL_META[channel];
  const Icon = meta?.icon ?? Plug;
  const label = CHANNEL_LABELS[channel];
  const isIM = channel === "feishu" || channel === "wecom";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim()) {
      toast.error("请填写凭据 token");
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit({
        channel,
        name: name.trim() || undefined,
        token: token.trim(),
        accountId: accountId.trim() || undefined,
      });
      setName("");
      setToken("");
      setAccountId("");
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50 p-4">
      <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className={cn("inline-flex items-center justify-center size-7 rounded-lg", meta?.accent ?? "bg-primary/10 text-primary")}>
              <Icon className="size-4" />
            </span>
            配置「{label}」渠道
          </h3>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-accent"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 双模式切换（仅飞书/企业微信支持扫码） */}
        {isIM && (
          <div className="px-5 pt-4">
            <div className="inline-flex items-center gap-1 rounded-lg bg-muted/50 p-0.5">
              <button
                type="button"
                onClick={() => setMode("token")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  mode === "token" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <KeyRound className="size-3.5" />
                凭据 Token
              </button>
              <button
                type="button"
                onClick={() => setMode("qr")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  mode === "qr" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <QrCode className="size-3.5" />
                扫码授权
              </button>
            </div>
          </div>
        )}

        {mode === "token" || !isIM ? (
          <form onSubmit={handleSubmit} className="p-5 space-y-4">
            {/* 显示名（可选） */}
            <div>
              <label className="block text-xs font-medium text-foreground mb-1.5">
                显示名 <span className="text-hint">（可选）</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
                placeholder="如：客服专用 Telegram"
                className="w-full h-9 px-3 bg-card border border-border rounded-lg text-sm text-foreground placeholder:text-hint focus:border-primary/60 focus:ring-1 focus:ring-primary/20 outline-none"
              />
            </div>

            {/* 凭据 token（password，不回显） */}
            <div>
              <label className="block text-xs font-medium text-foreground mb-1.5">
                凭据 Token <span className="text-danger">*</span>
              </label>
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="new-password"
                placeholder="••••••••••••"
                className="w-full h-9 px-3 bg-card border border-border rounded-lg text-sm text-foreground placeholder:text-hint focus:border-primary/60 focus:ring-1 focus:ring-primary/20 outline-none font-mono"
              />
              <p className="text-[10px] text-hint mt-1">
                {meta?.hint ?? "渠道凭据"} · 通过 SecretRef 机制管理，不持久化明文。
              </p>
            </div>

            {/* 账户 ID（可选） */}
            <div>
              <label className="block text-xs font-medium text-foreground mb-1.5">
                账户 ID <span className="text-hint">（可选，多账户场景区分）</span>
              </label>
              <input
                type="text"
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                maxLength={100}
                placeholder="如：bot_001"
                className="w-full h-9 px-3 bg-card border border-border rounded-lg text-sm text-foreground placeholder:text-hint focus:border-primary/60 focus:ring-1 focus:ring-primary/20 outline-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onOpenChange(false)}
                disabled={submitting}
                className="h-8 text-xs"
              >
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={submitting || !token.trim()}
                className="h-8 text-xs bg-primary hover:bg-primary/90 text-primary-foreground"
              >
                {submitting ? (
                  <><Loader2 className="size-3.5 animate-spin mr-1" />提交中</>
                ) : (
                  <>连接使用</>
                )}
              </Button>
            </div>
          </form>
        ) : (
          <div className="p-5 space-y-4">
            <QrAuthSection
              channel={channel}
              onAuthorized={() => {
                toast.success(`已通过扫码授权连接 ${label}`);
                onOpenChange(false);
              }}
            />
            <p className="text-[10px] text-hint text-center">
              扫码授权用于连接 {label} 账号用于通知投递；如需在网关绑定该渠道，可切回「凭据 Token」填 Bot Token。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================
// 渠道卡片（已配置状态展示）
// ============================================================

function ChannelCard({
  status,
  onDelete,
  deleting,
}: {
  status: ChannelStatus;
  onDelete?: () => void;
  deleting?: boolean;
}) {
  const channelType = status.channel as ChannelType;
  const label = CHANNEL_LABELS[channelType] ?? status.channel;

  return (
    <div className="bg-card border border-border rounded-lg p-4 flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="size-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <Plug className="size-4 text-primary" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground truncate">{label}</p>
            {status.name && (
              <p className="text-[10px] text-hint truncate">{status.name}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <HealthBadge health={status.health} />
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              disabled={deleting}
              title="删除渠道"
              className="text-muted-foreground hover:text-danger p-1 rounded-md hover:bg-danger/5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {deleting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Trash2 className="size-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {(status.deviceOnline !== undefined ||
        status.activeSessions !== undefined ||
        status.lastDeliveryAt) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
          {status.deviceOnline !== undefined && (
            <span
              className={cn(
                "inline-flex items-center gap-1",
                status.deviceOnline ? "text-success" : "text-hint"
              )}
              title={status.deviceStatus ? `设备状态: ${status.deviceStatus}` : undefined}
            >
              <Monitor className="size-2.5" />
              {status.deviceOnline ? "设备在线" : "设备离线"}
            </span>
          )}
          {status.activeSessions !== undefined && status.activeSessions > 0 && (
            <span className="inline-flex items-center gap-1 text-foreground/70">
              <Activity className="size-2.5" />
              {status.activeSessions} 个活跃会话
            </span>
          )}
          {status.lastDeliveryAt && (
            <span className="inline-flex items-center gap-1 text-hint">
              <Clock className="size-2.5" />
              最近投递 {formatRelativeTime(status.lastDeliveryAt)}
            </span>
          )}
        </div>
      )}

      {status.lastHeartbeat && (
        <p className="text-[10px] text-hint">
          最近心跳：{new Date(status.lastHeartbeat).toLocaleString()}
        </p>
      )}
      {status.error && (
        <p className="text-[10px] text-danger leading-relaxed border-t border-border pt-2">
          {status.error}
        </p>
      )}
    </div>
  );
}

// ============================================================
// 渠道会话洞察面板（对齐设计稿 v1.1 · 黑白灰单色）
// ============================================================

type InsightsData = {
  generatedAt: string;
  gateway: {
    reachable: boolean;
    channels: Array<{ channel: string; status: string }>;
    sessions: { count: number; recent: Array<Record<string, unknown>> };
  };
  delivery: {
    totalSessions: number;
    activeSessions: number;
    byChannel: Array<{ channel: string; sessions: number; lastDeliveredAt: string | null }>;
  };
  recent7d: Array<{ channel: string; total: number; success: number; failed: number; successRate: number | null }>;
  dailyTrend: Array<{ date: string; total: number }>;
};

/** 海外渠道置顶顺序（与 insights API channelRank 对齐） */
const INSIGHTS_OVERSEAS = ["telegram", "whatsapp", "discord", "slack", "signal", "imessage", "googlechat", "irc", "msteams", "matrix", "line", "zalo", "sms"];
const INSIGHTS_DOMESTIC = ["feishu", "wecom", "email", "webhook"];

function insightsRank(channel: string): number {
  const i = INSIGHTS_OVERSEAS.indexOf(channel);
  if (i >= 0) return i;
  const j = INSIGHTS_DOMESTIC.indexOf(channel);
  return j >= 0 ? INSIGHTS_OVERSEAS.length + j : INSIGHTS_OVERSEAS.length + INSIGHTS_DOMESTIC.length;
}

/** 成功率阈值色（对齐设计稿：≥90 优 / ≥60 警 / <60 危 / 无数据灰） */
function rateTone(rate: number | null): string {
  if (rate === null) return "text-hint";
  if (rate >= 90) return "text-success";
  if (rate >= 60) return "text-warning";
  return "text-danger";
}

function InsightsPanel({ insights }: { insights: InsightsData }) {
  const connectedCount = insights.gateway.channels.filter((c) => c.status === "connected").length;
  const eventsTotal = insights.recent7d.reduce((sum, r) => sum + r.total, 0);
  const eventsSuccess = insights.recent7d.reduce((sum, r) => sum + r.success, 0);
  const eventsRate = eventsTotal > 0 ? Math.round((eventsSuccess / eventsTotal) * 100) : null;
  const activePct = insights.delivery.totalSessions > 0
    ? Math.round((insights.delivery.activeSessions / insights.delivery.totalSessions) * 100)
    : 0;
  const maxTrend = Math.max(...insights.dailyTrend.map((d) => d.total), 1);
  const today = new Date().toISOString().slice(0, 10);

  // 海外渠道矩阵：delivery.byChannel（有会话画像）∪ recent7d（有执行数据）
  const matrixChannels = [...new Set([...insights.delivery.byChannel.map((b) => b.channel), ...insights.recent7d.map((r) => r.channel)])]
    .sort((a, b) => insightsRank(a) - insightsRank(b));
  const overseasMatrix = matrixChannels.filter((c) => insightsRank(c) < INSIGHTS_OVERSEAS.length).slice(0, 5);
  const healthRows = [...insights.recent7d].sort((a, b) => b.total - a.total).slice(0, 9);

  return (
    <div className="rounded-xl border border-border bg-card overflow-hidden">
      {/* 头部：网关状态 + 生成时间 */}
      <div className="flex flex-wrap items-center gap-2.5 px-4 py-3 border-b border-border">
        <Activity className="size-4 text-foreground shrink-0" />
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-foreground">渠道会话洞察</h3>
          <p className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            Channel Session Insights · OpenClaw Gateway
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {insights.gateway.reachable ? (
            <StatusPill variant="muted"><span className="size-1.5 rounded-full bg-success" />网关在线</StatusPill>
          ) : (
            <StatusPill variant="warning">网关不可达（以下为本地数据）</StatusPill>
          )}
          <span className="hidden sm:inline font-mono text-[10px] text-muted-foreground">
            生成于 {new Date(insights.generatedAt).toLocaleTimeString("zh-CN", { hour12: false })}
          </span>
        </div>
      </div>

      <div className="p-4 space-y-5">
        {/* KPI 四卡（MetricCard 规范组件） */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <MetricCard
            eyebrow="TOTAL SESSIONS"
            title="投递会话总数"
            value={<span className="font-mono tabular-nums">{insights.delivery.totalSessions}</span>}
            support={<span className="text-xs">workspace 内累计投递会话</span>}
            className="py-3"
          />
          <MetricCard
            eyebrow="ACTIVE"
            title="活跃会话"
            value={<span className="font-mono tabular-nums">{insights.delivery.activeSessions}</span>}
            support={<span className="text-xs">占比 {activePct}% 保持活跃</span>}
            className="py-3"
          />
          <MetricCard
            eyebrow="CONNECTED"
            title="在线渠道"
            value={<span className="font-mono tabular-nums">{connectedCount} <span className="text-sm font-normal text-muted-foreground">/ {insights.gateway.channels.length}</span></span>}
            support={
              <div className="flex flex-wrap gap-0.5">
                {insights.gateway.channels.slice(0, 10).map((c) => (
                  <span
                    key={c.channel}
                    title={`${c.channel}: ${c.status}`}
                    className={cn("size-2 rounded-sm", c.status === "connected" ? "bg-foreground/70" : "bg-destructive")}
                  />
                ))}
              </div>
            }
            className="py-3"
          />
          <MetricCard
            eyebrow="EVENTS · 7D"
            title="7 日执行事件"
            value={<span className="font-mono tabular-nums">{eventsTotal}</span>}
            support={
              <span className={cn("text-xs font-mono", rateTone(eventsRate))}>
                成功率 {eventsRate === null ? "—" : `${eventsRate}%`}
              </span>
            }
            className="py-3"
          />
        </div>

        {/* 海外渠道 IM 矩阵（置顶优先） */}
        {overseasMatrix.length > 0 && (
          <section>
            <div className="flex items-baseline gap-2 mb-2.5">
              <h4 className="text-xs font-semibold text-foreground">海外渠道 IM</h4>
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Overseas</span>
              <span className="flex-1 h-px bg-border" />
              <span className="text-[10px] text-muted-foreground">按优先级置顶 · 会话 / 最近投递 / 7 日成功率</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
              {overseasMatrix.map((channel) => {
                const label = CHANNEL_LABELS[channel as ChannelType] ?? channel;
                const sessions = insights.delivery.byChannel.find((b) => b.channel === channel);
                const ev = insights.recent7d.find((r) => r.channel === channel);
                const gw = insights.gateway.channels.find((c) => c.channel === channel);
                const online = gw ? gw.status === "connected" : false;
                const rate = ev?.successRate ?? null;
                const successW = ev && ev.total > 0 ? (ev.success / ev.total) * 100 : 0;
                return (
                  <div
                    key={channel}
                    className={cn(
                      "rounded-lg border border-border bg-background p-3.5 grid gap-2 transition-colors hover:border-input",
                      !online && ev && "opacity-60",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span className="flex size-5.5 items-center justify-center rounded-md border border-input bg-muted font-mono text-[11px] font-medium text-foreground">
                        {label.charAt(0).toUpperCase()}
                      </span>
                      <span className="text-xs font-medium text-foreground truncate">{label}</span>
                      <span className="ml-auto">
                        {online ? (
                          <StatusPill variant="muted" className="h-4.5 text-[10px]"><span className="size-1 rounded-full bg-success" />在线</StatusPill>
                        ) : (
                          <StatusPill variant="destructive" className="h-4.5 text-[10px]">离线</StatusPill>
                        )}
                      </span>
                    </div>
                    <div className="font-mono text-xl font-semibold tabular-nums text-foreground">
                      {sessions?.sessions ?? 0}
                      <span className="ml-1.5 font-sans text-[10px] font-normal text-muted-foreground">会话</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                      <Clock className="size-2.5 shrink-0" />
                      {sessions?.lastDeliveredAt ? `${formatRelativeTime(sessions.lastDeliveredAt)}投递` : "暂无投递记录"}
                    </div>
                    {ev && ev.total > 0 ? (
                      <>
                        <div className="flex h-1 overflow-hidden rounded-full bg-muted" title={`成功 ${ev.success} / 失败 ${ev.failed}`}>
                          <span className="bg-foreground/50" style={{ width: `${successW}%` }} />
                          <span className="bg-destructive" style={{ width: `${100 - successW}%` }} />
                        </div>
                        <div className="flex items-baseline gap-1.5 font-mono text-[11px]">
                          <span className={cn("font-medium", rateTone(rate))}>{rate}%</span>
                          <span className="text-[10px] text-muted-foreground">{ev.total} 次 / 失败 {ev.failed}</span>
                        </div>
                      </>
                    ) : (
                      <div className="font-mono text-[11px] text-hint">7 日内无执行</div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 7 日健康度 + 每日趋势 */}
        {healthRows.length > 0 && (
          <section className="grid grid-cols-1 lg:grid-cols-1.5 gap-3">
            <div className="rounded-lg border border-border bg-background p-4">
              <div className="flex items-baseline gap-2 mb-2">
                <h4 className="text-xs font-semibold text-foreground">近 7 天执行健康度</h4>
                <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">All Channels</span>
                <span className="flex-1 h-px bg-border" />
                <span className="text-[10px] text-muted-foreground">≥90 优 · ≥60 警 · &lt;60 危</span>
              </div>
              <div>
                {healthRows.map((r) => {
                  const label = CHANNEL_LABELS[r.channel as ChannelType] ?? r.channel;
                  const successW = r.total > 0 ? (r.success / r.total) * 100 : 0;
                  return (
                    <div key={r.channel} className="grid grid-cols-[92px_44px_1fr_52px] items-center gap-2.5 py-1.5 text-xs">
                      <span className="flex items-center gap-1.5 font-medium text-foreground truncate">
                        <i className={cn("size-2 shrink-0 rounded-sm", insightsRank(r.channel) < INSIGHTS_OVERSEAS.length ? "bg-foreground/60" : "bg-muted-foreground/50")} />
                        {label}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{r.total}</span>
                      <div className="flex h-1 overflow-hidden rounded-full bg-muted">
                        <span className="bg-foreground/50" style={{ width: `${successW}%` }} />
                        <span className="bg-destructive" style={{ width: `${100 - successW}%` }} />
                      </div>
                      <span className={cn("text-right font-mono text-[11px] tabular-nums", rateTone(r.successRate))}>
                        {r.successRate === null ? "—" : `${r.successRate}%`}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="rounded-lg border border-border bg-background p-4 flex flex-col">
              <div className="flex items-baseline gap-2">
                <h4 className="text-xs font-semibold text-foreground">每日执行量</h4>
                <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Daily · 7D</span>
              </div>
              <div className="flex-1 flex items-end gap-2 mt-3 min-h-28">
                {insights.dailyTrend.map((d) => {
                  const isToday = d.date === today;
                  return (
                    <div key={d.date} className="flex-1 flex flex-col items-center gap-1" title={`${d.date}：${d.total} 次执行`}>
                      <span className="font-mono text-[10px] text-muted-foreground">{d.total}</span>
                      <div
                        className={cn(
                          "w-full rounded-t-sm transition-colors",
                          isToday ? "bg-foreground" : "bg-muted-foreground/40 hover:bg-muted-foreground/60",
                        )}
                        style={{ height: `${Math.max(3, (d.total / maxTrend) * 100)}%`, minWidth: 4 }}
                      />
                      <span className={cn("font-mono text-[9px]", isToday ? "text-foreground" : "text-hint")}>
                        {d.date.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="mt-2 text-center text-[10px] text-muted-foreground">
                共 {eventsTotal} 次渠道执行（近 7 天）
              </p>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

/** 相对时间格式化 */
function formatRelativeTime(dateStr?: string): string {
  if (!dateStr) return "—";
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    if (diffSec < 60) return `${diffSec} 秒前`;
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} 分钟前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} 小时前`;
    return date.toLocaleDateString("zh-CN");
  } catch {
    return "—";
  }
}

// ============================================================
// 渠道配置页主体
// ============================================================

export default function ChannelsPage() {
  const { data: session } = useSession();
  const { isLoading: membersLoading } = useWorkspaceData();
  // 以全局管理员（User.role === "admin"）判定（与模型管理对齐）
  const isAdminUser = session?.user?.role === "admin";
  const canAccess = !!session && !membersLoading && isAdminUser;

  const queryClient = useQueryClient();
  const [configChannel, setConfigChannel] = useState<ChannelType | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ChannelStatus | null>(null);

  // 列表查询：GET /api/openclaw/channels
  const { data, isLoading, isError, refetch, isRefetching } = useQuery({
    queryKey: ["openclaw-channels"],
    queryFn: async (): Promise<ChannelStatus[]> => {
      const res = await fetchWithWorkspace("/api/openclaw/channels");
      if (!res.ok) throw new Error("获取渠道列表失败");
      const json = await res.json();
      if (!json.ok) throw new Error(json.error?.message ?? "获取渠道列表失败");
      return (json.data?.channels || []) as ChannelStatus[];
    },
    retry: 1,
    enabled: canAccess,
  });

  // 会话统计查询（失败静默降级）
  const { data: sessionsData } = useQuery({
    queryKey: ["openclaw-channels-sessions"],
    queryFn: async (): Promise<{ totalSessions: number; recentSessions: Array<{ channel?: string; status?: string; lastActivityAt?: string }> }> => {
      const res = await fetchWithWorkspace("/api/openclaw/channels/sessions");
      if (!res.ok) throw new Error("获取会话统计失败");
      const json = await res.json();
      if (!json.ok) throw new Error(json.error?.message ?? "获取会话统计失败");
      return {
        totalSessions: json.data?.totalSessions ?? 0,
        recentSessions: json.data?.recentSessions ?? [],
      };
    },
    retry: 0,
    enabled: canAccess,
  });

  // 渠道会话洞察（Q4）：Gateway 状态 + 投递会话画像 + 近 7 天执行量 + 每日趋势（失败静默降级）
  const { data: insightsData } = useQuery({
    queryKey: ["openclaw-channels-insights"],
    queryFn: async (): Promise<InsightsData> => {
      const res = await fetchWithWorkspace("/api/openclaw/channels/insights");
      if (!res.ok) throw new Error("获取渠道洞察失败");
      const json = await res.json();
      if (!json.ok) throw new Error(json.error?.message ?? "获取渠道洞察失败");
      const d = json.data as Partial<InsightsData>;
      return {
        generatedAt: d.generatedAt ?? new Date().toISOString(),
        gateway: d.gateway ?? { reachable: false, channels: [], sessions: { count: 0, recent: [] } },
        delivery: d.delivery ?? { totalSessions: 0, activeSessions: 0, byChannel: [] },
        recent7d: d.recent7d ?? [],
        dailyTrend: d.dailyTrend ?? [],
      };
    },
    retry: 0,
    enabled: canAccess,
  });

  // 添加渠道：POST /api/openclaw/channels
  const addMutation = useMutation({
    mutationFn: async (body: { channel: ChannelType; name?: string; token?: string; accountId?: string }) => {
      const res = await fetchWithWorkspace("/api/openclaw/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message ?? "添加渠道失败");
      }
      return json;
    },
    onSuccess: () => {
      toast.success("渠道配置成功（凭据已加密持久化为 SecretRef）");
      queryClient.invalidateQueries({ queryKey: ["openclaw-channels"] });
    },
    onError: (err: Error) => {
      toast.error(err.message || "添加渠道失败");
    },
  });

  // 删除渠道：DELETE /api/openclaw/channels/[channel]?secretId=xxx
  const deleteMutation = useMutation({
    mutationFn: async (target: ChannelStatus) => {
      const params = new URLSearchParams();
      if (target.secretId) params.set("secretId", target.secretId);
      const qs = params.toString() ? `?${params.toString()}` : "";
      const res = await fetchWithWorkspace(
        `/api/openclaw/channels/${encodeURIComponent(target.channel)}${qs}`,
        { method: "DELETE" },
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error?.message ?? "删除渠道失败");
      }
      return json;
    },
    onSuccess: (_data, target) => {
      toast.success(
        target.secretId
          ? `渠道已删除（SecretRef 已联动清理）`
          : "渠道已删除",
      );
      setPendingDelete(null);
      queryClient.invalidateQueries({ queryKey: ["openclaw-channels"] });
    },
    onError: (err: Error) => {
      toast.error(err.message || "删除渠道失败");
    },
  });

  const rawChannels: ChannelStatus[] = data ?? [];

  // 识别 Gateway 不可达的错误占位项
  const KNOWN_CHANNEL_TYPES = new Set<string>(Object.keys(CHANNEL_LABELS));
  const gatewayErrorItem = rawChannels.find(
    (c) => c.error && !KNOWN_CHANNEL_TYPES.has(c.channel),
  );
  const isGatewayDown = !isLoading && !isError && !!gatewayErrorItem;

  // 过滤后仅保留合法 ChannelType 的渠道
  const channels = rawChannels.filter((c) => KNOWN_CHANNEL_TYPES.has(c.channel));
  const configuredSet = new Set<string>(channels.map((c) => c.channel));

  // 按分组归类
  const mainstreamConfigured = channels.filter((c) => !DOMESTIC_CHANNELS.includes(c.channel as ChannelType));
  const domesticConfigured = channels.filter((c) => DOMESTIC_CHANNELS.includes(c.channel as ChannelType));

  // ─── 权限守卫：渠道为 Gateway 全局基础设施配置，仅管理员可访问 ───
  if (!session || membersLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-40 rounded bg-muted animate-pulse" />
        <div className="h-40 w-full rounded-lg bg-card border border-border animate-pulse" />
      </div>
    );
  }

  if (!isAdminUser) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="渠道"
          description="管理 ORRIX Edge 投递渠道配置与连接健康状态。"
        />
        <div className="p-10 bg-card border border-border rounded-lg text-center space-y-3">
          <ShieldCheck className="size-8 text-muted-foreground mx-auto" />
          <div className="text-sm font-semibold">仅管理员可访问</div>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            投递渠道属服务器全局配置（影响所有工作空间的渠道路由），仅系统管理员可查看与配置，感谢理解。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="渠道"
        description="全部渠道类型以卡片式展开，点击卡片即可通过凭据 Token 或扫码授权连接使用。凭据经 SecretRef 加密持久化，不保留明文。"
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isLoading || isRefetching}
            className="h-9 text-xs"
          >
            <RefreshCw className={cn("size-3.5 mr-1", isRefetching && "animate-spin")} />
            刷新
          </Button>
        }
      />

      {/* 会话统计摘要 */}
      {sessionsData && !isGatewayDown && sessionsData.totalSessions >= 0 && (
        <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-2.5">
          <Activity className="size-4 text-primary shrink-0" />
          <div className="flex items-center gap-1">
            <span className="text-xs text-muted-foreground">总会话数</span>
            <span className="text-sm font-semibold text-foreground">
              {sessionsData.totalSessions}
            </span>
          </div>
          {sessionsData.recentSessions.length > 0 && (
            <>
              <span className="text-border">|</span>
              <span className="text-xs text-muted-foreground">
                最近 {sessionsData.recentSessions.length} 条：
              </span>
              <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                {sessionsData.recentSessions.slice(0, 5).map((s, i) => (
                  <span
                    key={i}
                    className="inline-flex items-center gap-0.5 text-[10px] bg-muted/40 rounded px-1.5 py-0.5"
                    title={s.lastActivityAt ? `最近活动: ${s.lastActivityAt}` : undefined}
                  >
                    {s.channel ?? "unknown"}
                    {s.status && (
                      <span
                        className={cn(
                          "rounded px-0.5",
                          s.status === "active" ? "text-success" : "text-hint"
                        )}
                      >
                        {s.status}
                      </span>
                    )}
                  </span>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* 渠道会话洞察（Q4 · 对齐设计稿 v1.1）：海外渠道置顶 + 健康度 + 每日趋势 */}
      {insightsData && !isGatewayDown && <InsightsPanel insights={insightsData} />}

      {/* 渠道类型卡片网格（常驻） */}
      <div>
        <h3 className="text-xs font-semibold text-foreground mb-3">渠道类型</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
          {ALL_CHANNELS.map((c) => (
            <ChannelTypeCard
              key={c}
              channel={c}
              configured={configuredSet.has(c)}
              onClick={() => setConfigChannel(c)}
            />
          ))}
        </div>
      </div>

      {/* Gateway 不可达提示 */}
      {isGatewayDown && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-4">
          <AlertCircle className="size-4 text-warning shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-warning">Orrix Gateway 不可达</p>
            <p className="text-xs text-hint mt-1 leading-relaxed">
              渠道状态查询依赖网关服务，当前环境未就绪。上方仍可配置渠道，但状态查询暂不可用。
            </p>
            {gatewayErrorItem?.error && (
              <p className="text-[10px] text-hint mt-2 font-mono break-all opacity-70">
                {gatewayErrorItem.error}
              </p>
            )}
          </div>
        </div>
      )}

      {/* 加载中 */}
      {isLoading && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-24 bg-card border border-border rounded-lg animate-pulse" />
          ))}
        </div>
      )}

      {/* 加载失败 */}
      {isError && !isLoading && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-4">
          <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
          <div>
            <p className="text-sm text-danger">渠道列表加载失败</p>
            <p className="text-xs text-hint mt-1">请检查网关服务是否在线后重试。</p>
          </div>
        </div>
      )}

      {/* 已配置渠道 - 主流 */}
      {!isLoading && !isError && mainstreamConfigured.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-foreground mb-3">主流渠道</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {mainstreamConfigured.map((c, i) => (
              <ChannelCard
                key={`${c.channel}-${i}`}
                status={c}
                onDelete={() => setPendingDelete(c)}
                deleting={
                  deleteMutation.isPending &&
                  deleteMutation.variables?.channel === c.channel
                }
              />
            ))}
          </div>
        </div>
      )}

      {/* 已配置渠道 - 飞书 / 企业微信 */}
      {!isLoading && !isError && domesticConfigured.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold text-foreground mb-3">国内协作</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {domesticConfigured.map((c, i) => (
              <ChannelCard
                key={`${c.channel}-${i}`}
                status={c}
                onDelete={() => setPendingDelete(c)}
                deleting={
                  deleteMutation.isPending &&
                  deleteMutation.variables?.channel === c.channel
                }
              />
            ))}
          </div>
        </div>
      )}

      {/* 配置弹窗（按 channel 作为 key 确保状态重置） */}
      {configChannel && (
        <ChannelConfigDialog
          key={configChannel}
          channel={configChannel}
          onOpenChange={(v) => {
            if (!v) setConfigChannel(null);
          }}
          onSubmit={async (body) => {
            await addMutation.mutateAsync(body);
          }}
        />
      )}

      {/* 删除渠道确认弹窗 */}
      {pendingDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50 p-4">
          <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="text-sm font-semibold text-foreground">删除渠道</h3>
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                disabled={deleteMutation.isPending}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-accent disabled:opacity-50"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-sm text-foreground leading-relaxed">
                确认删除渠道「{CHANNEL_LABELS[pendingDelete.channel as ChannelType] ?? pendingDelete.channel}」？
              </p>
              <div className="text-xs text-hint space-y-1.5 leading-relaxed">
                <p>• 该操作将调用 ORRIX Edge Gateway 移除渠道配置</p>
                {pendingDelete.secretId ? (
                  <p>• 关联的 SecretRef（加密凭据）将同步删除，避免凭据残留</p>
                ) : (
                  <p>• 当前渠道无关联 SecretRef（旧数据或网关直配），仅删除渠道配置</p>
                )}
                <p>• 删除后该渠道将无法收发消息，相关会话记录保留</p>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPendingDelete(null)}
                  disabled={deleteMutation.isPending}
                  className="h-8 text-xs"
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => deleteMutation.mutate(pendingDelete)}
                  disabled={deleteMutation.isPending}
                  className="h-8 text-xs bg-danger hover:bg-danger/90 text-white"
                >
                  {deleteMutation.isPending ? (
                    <><Loader2 className="size-3.5 animate-spin mr-1" />删除中</>
                  ) : (
                    <>确认删除</>
                  )}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
