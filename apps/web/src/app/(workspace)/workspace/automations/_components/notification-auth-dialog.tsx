/**
 * NotificationAuthDialog — 通知渠道授权弹窗（v3.00.20.02-beta）
 *
 * 三种模式：
 *   - IM（feishu / wecom）：显示二维码 + 轮询 + 复制链接
 *   - email：输入邮箱 → "发送验证邮件" → 跳转"邮箱登录"页面（带 token）
 *   - webhook：直接输入 URL 保存
 *
 * 设计原则：
 *   - 极简操作：能用选择解决的绝不让用户输入
 *   - 不强制用户阅读说明书：按钮文案口语化（"扫码授权"/"去邮箱登录"）
 *   - 失败/过期有清晰提示，不静默
 *   - IM 弹窗用 min-w + 内容区 flex 居中，给 QR 留呼吸空间
 *   - 长链接纵向 stack（行内 truncate + 按钮放第二行），避免被压出弹窗
 */
"use client";

import { useEffect, useState } from "react";
import {
  Mail,
  MessageSquare,
  Webhook,
  X,
  Loader2,
  Copy,
  Check,
  AlertCircle,
  ExternalLink,
  Globe,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { fetchWithWorkspace } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { BRAND } from "@/lib/branding";
import { QRPlaceholder } from "./qr-placeholder";

export type NotificationChannelType = "email" | "webhook" | "feishu" | "wecom" | "openclaw";

export type ChannelStatus = "disconnected" | "pending" | "connected";

interface ChannelMeta {
  type: NotificationChannelType;
  name: string;
  icon: typeof Mail;
  hint: string;
}

const META: Record<NotificationChannelType, ChannelMeta> = {
  email: {
    type: "email",
    name: "邮件",
    icon: Mail,
    hint: "任务结果发到你的邮箱（默认是 workspace owner）",
  },
  webhook: {
    type: "webhook",
    name: "Webhook",
    icon: Webhook,
    hint: "POST 到你配置的 URL（适合企业系统对接）",
  },
  feishu: {
    type: "feishu",
    name: "飞书",
    icon: MessageSquare,
    hint: "用飞书 App 扫一扫，授权后把任务结果推送给你本人",
  },
  wecom: {
    type: "wecom",
    name: "企业微信",
    icon: MessageSquare,
    hint: "用企业微信扫一扫，授权后把任务结果推送给你本人",
  },
  openclaw: {
    type: "openclaw",
    name: "海外 IM",
    icon: Globe,
    hint: `通过 ${BRAND.executionPlane} 网关把任务结果推送到 Telegram / WhatsApp / Discord 等海外渠道`,
  },
};

interface NotificationAuthDialogProps {
  open: boolean;
  channel: NotificationChannelType | null;
  onOpenChange: (open: boolean) => void;
  onConnected?: () => void;
  /** 当前渠道绑定状态（已连接时弹窗显示"已连接"，不自动重新发起授权） */
  currentStatus?: ChannelStatus;
  /**
   * 当前渠道绑定详情（v3.00.27 闭环修复）：openclaw/webhook 已连接时展示
   * 「已连接态 + 断开连接」——此前 ConnectedIMBody 只覆盖 feishu/wecom，
   * openclaw/webhook 连接后既看不到已连内容也没有任何断开入口（请进不出）。
   */
  currentBinding?: ChannelBindingLite | null;
}

/** 列表接口返回的绑定摘要（仅展示字段，不含 token 等敏感字段） */
interface ChannelBindingLite {
  displayName?: string;
  email?: string;
  webhookUrl?: string;
  channelTarget?: string;
  externalId?: string;
}

export function NotificationAuthDialog({
  open,
  channel,
  onOpenChange,
  onConnected,
  currentStatus,
  currentBinding,
}: NotificationAuthDialogProps) {
  const meta = channel ? META[channel] : null;
  const Icon = meta?.icon ?? Mail;
  // 只有 IM（扫码）模式才固定 3:4 宽高比；邮件/Webhook 内容少，让高度自适应
  const isIM = channel === "feishu" || channel === "wecom";
  // 已连接渠道打开弹窗：不再自动发起新授权（避免 pending 覆盖 connected 导致图标转圈）
  // v3.00.27：webhook 也纳入（连接后展示已连接态 + 断开），email 免连接直填不参与
  const alreadyConnected =
    !!channel && currentStatus === "connected" && channel !== "email";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={isIM ? "sm:max-w-md max-h-[90vh] overflow-y-auto" : "sm:max-w-sm"}
        showCloseButton={false}
      >
        {meta && channel && (
          <>
            <DialogHeader>
              <div className="flex items-center justify-between">
                <DialogTitle className="flex items-center gap-2">
                  <span className="inline-flex items-center justify-center size-7 rounded-lg bg-primary/10 text-primary">
                    <Icon className="size-4" />
                  </span>
                  连接{meta.name}
                </DialogTitle>
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="text-muted-foreground hover:text-foreground transition-colors"
                  aria-label="关闭"
                >
                  <X className="size-4" />
                </button>
              </div>
              <DialogDescription className="text-xs">
                {meta.hint}
              </DialogDescription>
            </DialogHeader>
            {/* min-w-0 是关键：DialogContent 是 grid，grid item 的 min-width:auto 取内容 min-content，
                长授权 URL（nowrap ~564px）会把容器顶到比弹窗(448)还宽 → QR 居中于超宽容器 → 右偏 ~78px。
                min-w-0 切断 min-content 顶开，URL 才能真正 truncate，QR 才能居中于弹窗真实内容区。 */}
            <div className="min-w-0 space-y-4">
              {channel === "feishu" || channel === "wecom" ? (
                alreadyConnected ? (
                  <ConnectedIMBody channel={channel} onConnected={onConnected} />
                ) : (
                  <ImQrAuthPanel channel={channel} onConnected={onConnected} />
                )
              ) : channel === "email" ? (
                <EmailAuthBody onConnected={onConnected} />
              ) : channel === "openclaw" || channel === "webhook" ? (
                alreadyConnected ? (
                  <ConnectedBindingBody
                    type={channel}
                    binding={currentBinding ?? null}
                    onConnected={onConnected}
                  />
                ) : channel === "openclaw" ? (
                  <OpenClawAuthBody onConnected={onConnected} />
                ) : (
                  <WebhookAuthBody onConnected={onConnected} />
                )
              ) : (
                <WebhookAuthBody onConnected={onConnected} />
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ============================================================
// 已连接 IM 渠道：显示"已连接"确认态（不自动重新授权）
// ============================================================

function ConnectedIMBody({
  channel,
  onConnected,
}: {
  channel: "feishu" | "wecom";
  onConnected?: () => void;
}) {
  const [reAuth, setReAuth] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 用户选择"重新授权"后才发起新连接（避免挂载即 connect 覆盖 connected 态）
  if (reAuth) {
    return <ImQrAuthPanel channel={channel} onConnected={onConnected} />;
  }

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setError(null);
    try {
      await disconnectChannel(channel);
      onConnected?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "断开失败");
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-col items-center gap-3">
        <div className="flex size-16 items-center justify-center rounded-full bg-success/10 text-success">
          <Check className="size-8" />
        </div>
        <p className="text-sm text-muted-foreground text-center">
          已连接{channel === "feishu" ? "飞书" : "企业微信"}，任务结果将推送到你的账号
        </p>
      </div>
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
          <AlertCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
          <p className="text-xs text-danger">{error}</p>
        </div>
      )}
      <Button
        variant="outline"
        size="sm"
        className="w-full"
        onClick={() => setReAuth(true)}
      >
        重新扫码授权
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="w-full text-danger hover:text-danger hover:bg-danger/5"
        disabled={disconnecting}
        onClick={handleDisconnect}
      >
        {disconnecting ? (
          <>
            <Loader2 className="size-3 animate-spin" />
            断开中…
          </>
        ) : (
          "断开连接"
        )}
      </Button>
    </div>
  );
}

// ============================================================
// 已连接 openclaw / webhook 渠道：展示绑定内容 + 断开连接
// （v3.00.27 闭环修复：此前这两类渠道连接后没有任何已连接态界面与断开入口，
//  配合 DELETE 端点缺失形成「请进不出」死循环）
// ============================================================

function ConnectedBindingBody({
  type,
  binding,
  onConnected,
}: {
  type: "openclaw" | "webhook";
  binding: ChannelBindingLite | null;
  onConnected?: () => void;
}) {
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 重新配置：本地切换到配置表单（openclaw 表单会自动回填存量目标），
  // 与 ConnectedIMBody 的「重新扫码授权」同款交互——改目标无需先断开
  const [reconfiguring, setReconfiguring] = useState(false);

  if (reconfiguring) {
    return type === "openclaw" ? (
      <OpenClawAuthBody onConnected={onConnected} />
    ) : (
      <WebhookAuthBody onConnected={onConnected} />
    );
  }

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setError(null);
    try {
      await disconnectChannel(type);
      onConnected?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "断开失败");
    } finally {
      setDisconnecting(false);
    }
  };

  const targetLabel =
    type === "openclaw"
      ? binding?.externalId && binding?.channelTarget
        ? `${binding.externalId} → ${binding.channelTarget}`
        : (binding?.displayName ?? "已连接")
      : (binding?.webhookUrl ?? binding?.displayName ?? "已连接");

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-col items-center gap-3">
        <div className="flex size-16 items-center justify-center rounded-full bg-success/10 text-success">
          <Check className="size-8" />
        </div>
        <p className="text-sm text-muted-foreground text-center">
          {type === "openclaw"
            ? "已连接海外 IM，任务结果将通过网关推送到下方目标"
            : "已连接 Webhook，任务完成后会 POST 到该 URL"}
        </p>
        <code className="max-w-full truncate rounded-md border border-border bg-muted/30 px-2 py-1 text-[10px] font-mono text-muted-foreground">
          {targetLabel}
        </code>
      </div>
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
          <AlertCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
          <p className="text-xs text-danger">{error}</p>
        </div>
      )}
      <Button
        variant="outline"
        size="sm"
        className="w-full"
        onClick={() => setReconfiguring(true)}
      >
        重新配置
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="w-full text-danger hover:text-danger hover:bg-danger/5"
        disabled={disconnecting}
        onClick={handleDisconnect}
      >
        {disconnecting ? (
          <>
            <Loader2 className="size-3 animate-spin" />
            断开中…
          </>
        ) : (
          "断开连接"
        )}
      </Button>
    </div>
  );
}

// ============================================================
// IM 模式：二维码 + 轮询
// ============================================================

export function ImQrAuthPanel({
  channel,
  onConnected,
}: {
  channel: "feishu" | "wecom";
  onConnected?: () => void;
}) {
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [oauthConfigured, setOauthConfigured] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // 发起连接
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!qrPayload) {
      setIsLoading(true);
      fetchWithWorkspace(`/api/notification-channels/${channel}/connect`, {
        method: "POST",
      })
        .then(async (r) => {
          if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message ?? `HTTP ${r.status}`);
          return r.json();
        })
        .then((body) => {
          setQrPayload(body.data?.qrPayload ?? null);
          setOauthConfigured(body.data?.oauthConfigured ?? null);
        })
        .catch((err) => setError(err?.message ?? "发起连接失败"))
        .finally(() => setIsLoading(false));
    }
  }, [channel, qrPayload]);
  /* eslint-enable react-hooks/set-state-in-effect */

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
          onConnected?.();
          clearInterval(interval);
        }
      } catch {
        // 静默继续轮询
      }
    }, 3000);
    return () => clearInterval(interval);
  }, [channel, qrPayload, onConnected]);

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
      {/* QR + 提示语：整体居中（微信/飞书 OAuth 弹窗惯例） */}
      <div className="flex flex-col items-center gap-3">
        <div className="rounded-lg bg-[var(--qr-surface)] p-3 ring-1 ring-black/5">
          {qrPayload && <QRPlaceholder payload={qrPayload} size={220} />}
        </div>
        <p className="text-sm text-muted-foreground text-center">
          {channel === "feishu"
            ? "用飞书 App 扫一扫并确认授权"
            : "用企业微信 App 扫一扫并确认授权"}
        </p>
        {/* v3.00.25 真实性落地：未配置官方 OAuth 时扫码是本地演示授权，
            明确告知与正式推送能力的差距，避免「连接成功」假象 */}
        {oauthConfigured === false && (
          <p className="max-w-[260px] text-center text-[10px] leading-relaxed text-warning">
            当前环境未配置{channel === "feishu" ? "飞书" : "企业微信"}官方凭据，
            扫码确认仅作演示；正式推送到 IM 需管理员完成渠道凭据配置
          </p>
        )}
      </div>
      {/* 链接纵向 stack：链接单独一行可截断显示，复制按钮放下一行居中——避免被压出弹窗 */}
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
// OpenClaw 模式：选渠道类型 + 填投递目标 → 保存即连接
// ============================================================

const OPENCLAW_CHANNELS: Array<{ value: string; label: string; placeholder: string }> = [
  { value: "telegram", label: "Telegram", placeholder: "chat_id（如 123456789）" },
  { value: "whatsapp", label: "WhatsApp", placeholder: "手机号 E.164（如 +8618578793222，发给自己可直接填本机号）" },
  { value: "discord", label: "Discord", placeholder: "频道 ID / webhook 目标" },
  { value: "slack", label: "Slack", placeholder: "channel ID（如 C0123456789）" },
];

interface ImAccountLite {
  channel: string;
  purpose: string;
  enabled: boolean;
  displayName: string | null;
  credentialHint: string | null;
}

function OpenClawAuthBody({ onConnected }: { onConnected?: () => void }) {
  const [channel, setChannel] = useState(OPENCLAW_CHANNELS[0].value);
  const [target, setTarget] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 2026-11-11：接入状态真实性 —— 之前只保存投递目标就显示「已连接」，
  // 但对应渠道根本没在 IM 渠道接入，任务通知必然失败。
  const [accounts, setAccounts] = useState<ImAccountLite[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void fetchWithWorkspace("/api/im/channels", { method: "GET" })
      .then(async (res) => {
        if (!res.ok) return;
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        setAccounts((json.data?.channels ?? json.channels ?? []) as ImAccountLite[]);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAccountsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 2026-11-12：回填已保存的投递配置。旧实现只写不读，重新打开弹窗永远空白，
  // 用户误以为「没配置成功」而重复保存/放弃（投诉：自动化填了也收不到）。
  useEffect(() => {
    let cancelled = false;
    void fetchWithWorkspace("/api/notification-channels", { method: "GET" })
      .then(async (res) => {
        if (!res.ok) return;
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        const list = (json.data?.channels ?? json.channels ?? []) as Array<{
          type?: string;
          status?: string;
          externalId?: string | null;
          channelTarget?: string | null;
        }>;
        const binding = list.find(
          (b) => b.type === "openclaw" && b.status === "connected",
        );
        if (binding?.externalId) setChannel(binding.externalId);
        if (binding?.channelTarget) setTarget(binding.channelTarget);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const active = OPENCLAW_CHANNELS.find((c) => c.value === channel) ?? OPENCLAW_CHANNELS[0];
  const account = accounts.find(
    (a) => a.channel === channel && a.purpose === "personal" && a.enabled,
  );
  // WhatsApp 个人号必须先在 IM 渠道扫码（账号行是入站/出站归属的真相源）；
  // Telegram/Discord/Slack 的凭据可能在「设置 → 渠道」的 Edge 网关，不硬拦。
  const requiresImAccount = channel === "whatsapp";
  const accountMissing = requiresImAccount && !account;

  const handleSave = async () => {
    if (accountMissing) {
      setError(`「${active.label}」尚未在 IM 渠道接入，请先完成连接`);
      return;
    }
    if (!target.trim()) {
      setError("请填写投递目标");
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const r = await fetchWithWorkspace("/api/notification-channels/openclaw", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel, target: target.trim() }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || body?.ok === false) {
        throw new Error(body?.error?.message ?? `HTTP ${r.status}`);
      }
      onConnected?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-foreground">渠道类型</label>
        <div className="flex flex-wrap gap-1.5">
          {OPENCLAW_CHANNELS.map((c) => (
            <button
              key={c.value}
              type="button"
              onClick={() => setChannel(c.value)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[11px] transition-colors",
                channel === c.value
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
              )}
            >
              {c.label}
            </button>
          ))}
        </div>
        <p className="text-[10px] text-muted-foreground">
          先到「设置 → IM 渠道」完成该渠道接入；这里只填写任务结果的投递目标。
        </p>
      </div>

      {/* 接入状态：未接入时不允许保存，避免「填了手机号就显示已连接」的假成功 */}
      <div
        className={cn(
          "rounded-lg border p-2.5 text-[11px] leading-relaxed",
          accountsLoading
            ? "border-border bg-muted/30 text-muted-foreground"
            : account
              ? "border-success/25 bg-success/5 text-success"
              : accountMissing
                ? "border-warning/30 bg-warning/5 text-warning"
                : "border-border bg-muted/30 text-muted-foreground",
        )}
      >
        {accountsLoading ? (
          "正在检查 IM 渠道接入状态…"
        ) : account ? (
          <>
            已接入 {active.label}
            {account.displayName || account.credentialHint
              ? `：${account.displayName ?? account.credentialHint}`
              : ""}
            。运行告警/通知将通过网关推送到下方目标；任务结果会回复到发起任务的 IM 会话。
          </>
        ) : accountMissing ? (
          <>
            「{active.label}」尚未在 IM 渠道接入，无法投递。请先到{" "}
            <a className="underline underline-offset-2" href="/settings/im-channels">
              设置 → IM 渠道
            </a>{" "}
            完成扫码 / 凭据配置。
          </>
        ) : (
          <>
            未在 IM 渠道页发现 {active.label} 账号。若凭据已配置在「设置 → 渠道」的
            Edge 网关，可直接保存投递目标；如需入站对话，请到{" "}
            <a className="underline underline-offset-2" href="/settings/im-channels">
              设置 → IM 渠道
            </a>{" "}
            接入。
          </>
        )}
      </div>
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-foreground">投递目标</label>
        <Input
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder={active.placeholder}
          autoFocus
        />
      </div>
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
          <AlertCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
          <p className="text-xs text-danger">{error}</p>
        </div>
      )}
      <Button
        variant="default"
        size="sm"
        className="w-full"
        disabled={isLoading || accountsLoading || accountMissing}
        onClick={handleSave}
      >
        {isLoading ? (
          <>
            <Loader2 className="size-3 animate-spin" />
            保存中…
          </>
        ) : (
          "保存"
        )}
      </Button>
    </div>
  );
}

// ============================================================
// 邮件模式：输入邮箱 → 跳转"邮箱登录"
// ============================================================

function EmailAuthBody({ onConnected }: { onConnected?: () => void }) {
  const [email, setEmail] = useState("");
  const [verifyUrl, setVerifyUrl] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSend = async () => {
    if (!email.trim() || !email.includes("@")) {
      setError("请输入有效的邮箱地址");
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const r = await fetchWithWorkspace("/api/notification-channels/email/connect", {
        method: "POST",
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${r.status}`);
      }
      const body = await r.json();
      const token = body.data?.verifyToken;
      if (!token) throw new Error("未拿到验证 token");
      setVerifyUrl(`/workspace/automations?email-verify=email&token=${token}&email=${encodeURIComponent(email)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "发送失败");
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerify = async (token: string, emailAddr: string) => {
    setIsLoading(true);
    setError(null);
    try {
      const r = await fetchWithWorkspace("/api/notification-channels/email/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, email: emailAddr }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${r.status}`);
      }
      onConnected?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "验证失败");
    } finally {
      setIsLoading(false);
    }
  };

  if (verifyUrl) {
    const token = new URL(verifyUrl, "http://dummy").searchParams.get("token") ?? "";
    const emailParam = new URL(verifyUrl, "http://dummy").searchParams.get("email") ?? email;
    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs text-foreground">
          验证链接已发到 <span className="font-mono font-semibold">{emailParam}</span>
          <br />
          <span className="text-muted-foreground">开发环境下，直接点下面按钮模拟&ldquo;邮箱登录&rdquo;授权</span>
        </div>
        <div className="space-y-2">
          <Button
            variant="default"
            size="sm"
            className="w-full"
            disabled={isLoading}
            onClick={() => handleVerify(token, emailParam)}
          >
            {isLoading ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                验证中…
              </>
            ) : (
              <>
                <ExternalLink className="size-3" />
                打开邮箱登录页授权
              </>
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() => {
              setVerifyUrl(null);
              setEmail("");
            }}
          >
            换个邮箱
          </Button>
        </div>
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
            <AlertCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
            <p className="text-xs text-danger">{error}</p>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-foreground">收件邮箱</label>
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          autoFocus
        />
      </div>
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
          <AlertCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
          <p className="text-xs text-danger">{error}</p>
        </div>
      )}
      <Button
        variant="default"
        size="sm"
        className="w-full"
        disabled={isLoading}
        onClick={handleSend}
      >
        {isLoading ? (
          <>
            <Loader2 className="size-3 animate-spin" />
            发送中…
          </>
        ) : (
          "去邮箱登录授权"
        )}
      </Button>
    </div>
  );
}

// ============================================================
// Webhook 模式：URL 输入
// ============================================================

function WebhookAuthBody({ onConnected }: { onConnected?: () => void }) {
  const [url, setUrl] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (!url.trim()) {
      setError("请输入 URL");
      return;
    }
    if (!/^https?:\/\//.test(url)) {
      setError("URL 必须以 http:// 或 https:// 开头");
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const r = await fetchWithWorkspace("/api/notification-channels/webhook/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error?.message ?? `HTTP ${r.status}`);
      }
      onConnected?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-foreground">接收 URL</label>
        <Input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/webhook"
          autoFocus
        />
        <p className="text-[10px] text-muted-foreground">
          任务完成后会 POST 一段 JSON 过去（包含标题/摘要/链接）
        </p>
      </div>
      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-2.5">
          <AlertCircle className="size-3.5 text-danger shrink-0 mt-0.5" />
          <p className="text-xs text-danger">{error}</p>
        </div>
      )}
      <Button
        variant="default"
        size="sm"
        className="w-full"
        disabled={isLoading}
        onClick={handleSave}
      >
        {isLoading ? (
          <>
            <Loader2 className="size-3 animate-spin" />
            保存中…
          </>
        ) : (
          "保存"
        )}
      </Button>
    </div>
  );
}

// ============================================================
// 工具：断开连接
// ============================================================

export async function disconnectChannel(type: NotificationChannelType): Promise<void> {
  const r = await fetchWithWorkspace(`/api/notification-channels/${type}`, {
    method: "DELETE",
  });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new Error(body?.error?.message ?? `HTTP ${r.status}`);
  }
}
