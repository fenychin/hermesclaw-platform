"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { toast } from "sonner";
import {
  Plug,
  Plus,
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
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/common/page-header";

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
  // P3-1: 设备/会话状态扩展
  deviceStatus?: string;
  deviceOnline?: boolean;
  activeSessions?: number;
  lastDeliveryAt?: string;
  // SecretRef 引用（添加渠道时返回，删除时回传以联动清理凭据）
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

/** 主流渠道分组（飞书 / 企业微信 单独分组） */
const MAINSTREAM_CHANNELS: ChannelType[] = [
  "telegram", "whatsapp", "discord", "slack", "signal",
  "imessage", "googlechat", "irc", "msteams", "matrix",
  "line", "zalo", "sms", "email", "webhook",
];
const DOMESTIC_CHANNELS: ChannelType[] = ["feishu", "wecom"];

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
// 添加渠道表单
// ============================================================

function AddChannelDialog({
  open,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSubmit: (body: { channel: ChannelType; name?: string; token?: string; accountId?: string }) => Promise<void>;
}) {
  const [channel, setChannel] = useState<ChannelType>("telegram");
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [accountId, setAccountId] = useState("");
  const [submitting, setSubmitting] = useState(false);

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

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50 p-4">
      <div className="w-full max-w-md bg-card border border-border rounded-2xl shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h3 className="text-sm font-semibold text-foreground">添加渠道</h3>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-accent"
          >
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* 渠道类型 */}
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">
              渠道类型 <span className="text-danger">*</span>
            </label>
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value as ChannelType)}
              className="w-full h-9 px-3 bg-card border border-border rounded-lg text-sm text-foreground focus:border-primary/60 focus:ring-1 focus:ring-primary/20 outline-none"
            >
              <optgroup label="主流渠道">
                {MAINSTREAM_CHANNELS.map((c) => (
                  <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>
                ))}
              </optgroup>
              <optgroup label="国内协作">
                {DOMESTIC_CHANNELS.map((c) => (
                  <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>
                ))}
              </optgroup>
            </select>
          </div>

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
            <p className="text-[10px] text-hint mt-1">凭据通过 SecretRef 机制管理，不持久化明文。</p>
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
                <>添加渠道</>
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================
// 渠道卡片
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

      {/* P3-2: 设备/会话状态行 */}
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

/** P3-2: 相对时间格式化（与 mcp-servers 页面一致） */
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
  // 2026-08-28 收敛：以全局管理员（User.role === "admin"）判定（与模型管理对齐），
  // workspace 角色可被个人 ws-user-* workspace 的 OWNER 身份绕过
  const isAdminUser = session?.user?.role === "admin";
  const canAccess = !!session && !membersLoading && isAdminUser;

  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  // 待删除的渠道（点击删除按钮后弹出确认对话框）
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
    // 等角色判定完成且为管理员后再拉取，避免非管理员请求被后端 403 拦截
    enabled: canAccess,
  });

  // P3-2: 会话统计查询：GET /api/openclaw/channels/sessions
  // 用于页面顶部展示总会话数与最近会话列表（失败静默降级，不阻断主列表渲染）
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
    // 失败不重试，不显示错误（静默降级，仅丢失页面顶部会话摘要）
    enabled: canAccess,
  });

  // 添加渠道：POST /api/openclaw/channels
  // 后端将明文 token 加密持久化为 SecretRef（Prisma Secret 表），返回 secretId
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
      toast.success("渠道添加成功（凭据已加密持久化为 SecretRef）");
      queryClient.invalidateQueries({ queryKey: ["openclaw-channels"] });
    },
    onError: (err: Error) => {
      toast.error(err.message || "添加渠道失败");
    },
  });

  // 删除渠道：DELETE /api/openclaw/channels/[channel]?secretId=xxx
  // 联动清理 SecretRef，避免凭据残留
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

  // 识别 Gateway 不可达的错误占位项：
  // 后端 ChannelConfigAdapter 在 spawnSync openclaw 失败时返回
  // [{channel:"all", health:"unknown", error:"..."}] 作为占位，
  // 此项不在 ChannelType 白名单中且带 error 字段 → 视为 Gateway 不可达
  const KNOWN_CHANNEL_TYPES = new Set<string>(Object.keys(CHANNEL_LABELS));
  const gatewayErrorItem = rawChannels.find(
    (c) => c.error && !KNOWN_CHANNEL_TYPES.has(c.channel),
  );
  const isGatewayDown = !isLoading && !isError && !!gatewayErrorItem;

  // 过滤后仅保留合法 ChannelType 的渠道（剔除 "all" 等占位项）
  const channels = rawChannels.filter((c) => KNOWN_CHANNEL_TYPES.has(c.channel));

  // 按分组归类：已配置渠道中，飞书/wecom 单独分组
  const mainstreamConfigured = channels.filter((c) => !DOMESTIC_CHANNELS.includes(c.channel as ChannelType));
  const domesticConfigured = channels.filter((c) => DOMESTIC_CHANNELS.includes(c.channel as ChannelType));

  // ─── 权限守卫：渠道为 Gateway 全局基础设施配置，仅管理员可访问（与模型管理对齐）───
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
          description="管理 OpenClaw 投递渠道配置与连接健康状态。"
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
        description="管理 OpenClaw 投递渠道配置与连接健康状态。凭据通过 SecretRef 机制管理，不持久化明文。"
        actions={
          <div className="flex items-center gap-2">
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
            <Button
              onClick={() => setAddOpen(true)}
              size="sm"
              className="h-9 text-xs bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              <Plus className="size-3.5 mr-1" />
              添加渠道
            </Button>
          </div>
        }
      />

      {/* P3-2: 会话统计摘要（仅在有数据且非 Gateway 不可达时显示） */}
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
            <p className="text-xs text-hint mt-1">请检查 OpenClaw Gateway 是否在线后重试。</p>
          </div>
        </div>
      )}

      {/* Gateway 不可达：后端返回了 error 占位项（channel="all" + error 字段） */}
      {isGatewayDown && (
        <div className="flex flex-col gap-3">
          <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-4">
            <AlertCircle className="size-4 text-warning shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-sm text-warning">OpenClaw Gateway 不可达</p>
              <p className="text-xs text-hint mt-1 leading-relaxed">
                渠道状态查询依赖 OpenClaw Gateway CLI（<code className="px-1 py-0.5 rounded bg-muted/60 text-[10px] font-mono">openclaw</code>），
                当前环境未安装或不在 PATH 中。下方仍可配置渠道，但状态查询暂不可用。
              </p>
              {gatewayErrorItem?.error && (
                <p className="text-[10px] text-hint mt-2 font-mono break-all opacity-70">
                  {gatewayErrorItem.error}
                </p>
              )}
            </div>
          </div>
          {/* Gateway 不可达时仍展示已配置的合法渠道（若有） */}
          {channels.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 border border-dashed border-border rounded-2xl">
              <Plug className="size-8 text-hint mb-2" />
              <p className="text-sm text-muted-foreground">暂无已配置渠道</p>
              <p className="text-xs text-hint mt-1">Gateway 恢复后可点击「添加渠道」开始配置。</p>
            </div>
          ) : null}
        </div>
      )}

      {/* 空状态（仅在非 Gateway 错误时显示） */}
      {!isLoading && !isError && !isGatewayDown && channels.length === 0 && (
        <div className="flex flex-col items-center justify-center py-12 border border-dashed border-border rounded-2xl">
          <Plug className="size-8 text-hint mb-2" />
          <p className="text-sm text-muted-foreground">暂无已配置渠道</p>
          <p className="text-xs text-hint mt-1">点击右上角「添加渠道」开始配置。</p>
        </div>
      )}

      {/* 主流渠道列表 */}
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

      {/* 飞书 / 企业微信分组 */}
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

      {/* 添加渠道弹窗 */}
      <AddChannelDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onSubmit={async (body) => {
          await addMutation.mutateAsync(body);
        }}
      />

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
                <p>• 该操作将调用 OpenClaw Gateway 移除渠道配置</p>
                {pendingDelete.secretId ? (
                  <p>• 关联的 SecretRef（加密凭据）将同步删除，避免凭据残留</p>
                ) : (
                  <p>• 当前渠道无关联 SecretRef（旧数据或 Gateway 直配），仅删除渠道配置</p>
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
