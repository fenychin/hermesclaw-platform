/**
 * IM 渠道配置页（/settings/im-channels）
 *
 * 管理 Hermes webhook 入站渠道（飞书 / 企微 / Telegram / Discord / WhatsApp）的
 * 账号凭据。凭据以 AES-256-GCM 加密落库（ImChannelAccount.encryptedCredentials），
 * 列表仅展示脱敏提示（credentialHint），不回显明文。
 *
 * 后端契约（apps/web/src/lib/server/im/channel-accounts.ts）：
 * - GET    /api/im/channels                       → { channels: ChannelAccountSummary[] }
 * - POST   /api/im/channels  {channel,displayName?,credentials,enabled?}
 *                                        → upsert（channel 级唯一，重新提交即覆盖凭据）
 * - PATCH  /api/im/channels/[channel] {displayName?,enabled?}
 *                                        → 仅更新元信息（不触碰凭据）
 * - DELETE /api/im/channels/[channel]   → 删除账号
 *
 * 当前工作区按当前 workspace 隔离（fetchWithWorkspace 自动附带 workspace 上下文）。
 */

"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import {
  Plus,
  Loader2,
  AlertCircle,
  RefreshCw,
  Trash2,
  Send,
  MessageSquare,
  Gamepad2,
  Building2,
  Smartphone,
  X,
  KeyRound,
  Check,
  MessageCircle,
  Hash,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchWithWorkspace } from "@/lib/api-client";
import { useWorkspaceData } from "@/hooks/use-workspace";
import { isWritable, type WorkspaceRole } from "@/lib/workspace-roles";
import { toast } from "sonner";
import { PageHeader } from "@/components/common/page-header";
import { PageTransition } from "@/components/common/PageTransition";
import { ImQrAuthPanel } from "@/app/(workspace)/workspace/automations/_components/notification-auth-dialog";
import { WhatsAppQrPanel } from "./_components/whatsapp-qr-panel";
import { ImBindingPanel } from "./_components/im-binding-panel";

// ============================================================
// 渠道类型与凭据字段定义（对齐 channel-accounts.ts CREDENTIAL_SCHEMAS）
// ============================================================

type ImChannel = "feishu" | "wecom" | "telegram" | "discord" | "whatsapp" | "slack";

// Slack（2026-11-11）：Events API 入站 + chat.postMessage 出站已闭环，
// 凭据需 Bot Token + Signing Secret，回调地址在保存弹窗内展示。
const IM_CHANNELS: ImChannel[] = ["feishu", "wecom", "slack", "telegram", "discord", "whatsapp"];

const CHANNEL_LABELS: Record<ImChannel, string> = {
  feishu: "飞书",
  wecom: "企业微信",
  slack: "Slack",
  telegram: "Telegram",
  discord: "Discord",
  whatsapp: "WhatsApp",
};

const CHANNEL_META: Record<ImChannel, { icon: React.ComponentType<{ className?: string }>; accent: string }> = {
  feishu: { icon: MessageSquare, accent: "bg-info/10 text-info" },
  wecom: { icon: Building2, accent: "bg-success/10 text-success" },
  slack: { icon: Hash, accent: "bg-warning/10 text-warning" },
  telegram: { icon: Send, accent: "bg-info/10 text-info" },
  discord: { icon: Gamepad2, accent: "bg-info/10 text-info" },
  whatsapp: { icon: Smartphone, accent: "bg-success/10 text-success" },
};

/**
 * 各渠道凭据表单字段（required: false 表示可留空；飞书 Verification Token 自 2026-11-11 起必填）
 *
 * WhatsApp（2026-11-10）：个人号接入改为「手机扫码」，不再要求用户填写
 * sessionName / phone。凭据由 OpenClaw Gateway 的 openclaw_state 卷持有，
 * 页面只负责发起 `web.login.start` 并展示二维码（见 WhatsAppQrPanel）。
 */
const CHANNEL_CREDENTIAL_FIELDS: Record<ImChannel, Array<{ key: string; label: string; placeholder: string; secret?: boolean; required?: boolean }>> = {
  feishu: [
    { key: "appId", label: "App ID", placeholder: "cli_xxx", secret: false },
    { key: "appSecret", label: "App Secret", placeholder: "••••••••••••", secret: true },
    { key: "verificationToken", label: "Verification Token", placeholder: "飞书开放平台 → 事件订阅 → Verification Token", secret: true },
    { key: "encryptKey", label: "Encrypt Key", placeholder: "启用「加密事件」时填写（可选）", secret: true, required: false },
  ],
  wecom: [
    { key: "corpId", label: "企业 ID (CorpID)", placeholder: "ww_xxx", secret: false },
    { key: "corpSecret", label: "应用 Secret", placeholder: "••••••••••••", secret: true },
    { key: "agentId", label: "Agent ID", placeholder: "1000002", secret: false },
    { key: "token", label: "回调 Token", placeholder: "企微后台 → 接收消息服务器配置 → Token", secret: true },
    { key: "encodingAESKey", label: "EncodingAESKey", placeholder: "43 位字符（接收消息服务器配置）", secret: true },
  ],
  slack: [
    { key: "botToken", label: "Bot Token", placeholder: "xoxb-…（Slack App → OAuth & Permissions）", secret: true },
    // 2026-11-15：Signing Secret 仅 Events API 入站验签需要；只用官方办公应用（MCP 出站）可留空
    { key: "signingSecret", label: "Signing Secret（可选）", placeholder: "仅入站事件需要；只用 MCP 出站可留空", secret: true, required: false },
  ],
  telegram: [
    { key: "botToken", label: "Bot Token", placeholder: "123456:ABC-xxx", secret: true },
  ],
  // Discord：只填 Bot Token —— 保存时自动 /applications/@me 校验、获取 Ed25519 公钥、
  // 注册 ORRIX 斜杠命令，并尽力写入 Interactions Endpoint URL（失败给出手填地址）。
  discord: [
    { key: "botToken", label: "Bot Token", placeholder: "Developer Portal → Bot → Token", secret: true },
  ],
  // 个人号扫码：无表单字段（二维码由网关生成）
  whatsapp: [],
};

/** 宁可少不可错：列表只展示脱敏提示，真正明文绝不下发前端 */
type ChannelPurpose = "personal" | "project_cs";

interface ChannelAccountSummary {
  id: string;
  channel: ImChannel;
  purpose: ChannelPurpose;
  displayName: string | null;
  ingressMode: string;
  enabled: boolean;
  credentialHint: string | null;
  projectId: string | null;
  lastEventAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 自动化 OAuth 应用凭据元信息（oauth-meta 只读，仅布尔 + 非密钥标识） */
interface ImOAuthMeta {
  feishu: { oauthConfigured: boolean; appId: string | null };
  wecom: { oauthConfigured: boolean; corpId: string | null; agentId: string | null };
}

// ============================================================
// 重名判定：ChannelAccount 是可选渠道（列表可能没有某渠道）
// ============================================================

/** 渠道启用条（行内枚举回执目标是否已配置，纯展示） */
function IngressModePill({ mode }: { mode: string }) {
  const label = mode === "webhook" ? "Webhook 入站" : mode === "gateway" ? "Gateway WS" : mode || "—";
  return (
    <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
      {label}
    </span>
  );
}

/** 相对时间（与 channels 页同款） */
function formatRelativeTime(dateStr?: string): string {
  if (!dateStr) return "—";
  try {
    const diffSec = Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000);
    if (diffSec < 60) return `${diffSec} 秒前`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return new Date(dateStr).toLocaleDateString("zh-CN");
  } catch {
    return "—";
  }
}

// ============================================================
// 回调地址提示（企微/Slack 必须逐字登记到平台后台）
// ============================================================

function CallbackUrlHint({ label, url, hint }: { label: string; url: string; hint: string }) {
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("回调地址已复制");
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  };
  return (
    <div className="rounded-lg border border-info/30 bg-info/5 p-3 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{label}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="shrink-0 rounded-md border border-border bg-card px-2 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
        >
          复制
        </button>
      </div>
      <code className="block break-all font-mono text-[10px] text-foreground">{url}</code>
      <p className="text-[10px] text-hint leading-relaxed">{hint}</p>
    </div>
  );
}

// ============================================================
// 新增/重新配置 渠道弹窗（POST upsert）
// ============================================================

function ChannelUpsertDialog({
  presetChannel,
  presetPurpose = "personal",
  isExisting,
  oauthMeta,
  workspaceId,
  canForceLogout,
  onOpenChange,
  onSaved,
}: {
  presetChannel: ImChannel | null;
  presetPurpose?: ChannelPurpose;
  isExisting: boolean;
  oauthMeta: ImOAuthMeta | null;
  /** 当前工作区 ID：企微/Slack 回调地址需逐字登记到平台后台 */
  workspaceId: string | null;
  /** ADMIN/OWNER：允许跨工作区强制解绑 WhatsApp 全局账号 */
  canForceLogout: boolean;
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}) {
  const [channel, setChannel] = useState<ImChannel>(presetChannel ?? "feishu");
  const [purpose, setPurpose] = useState<ChannelPurpose>(presetPurpose);
  const [displayName, setDisplayName] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  // 两段式：form = 凭据配置；qr = 保存成功后的扫码授权（仅飞书/企微）。
  // 统一入口：设置页一站式完成「凭据 + 扫码绑定」，自动化页只读展示连接状态。
  const [phase, setPhase] = useState<"form" | "qr">("form");

  // 切换渠道时重置凭据字段；WhatsApp 个人号只能作为个人入口（客服需独立 Cloud API 应用）
  const handleChannelChange = (next: ImChannel) => {
    setChannel(next);
    setFields({});
    if (next === "whatsapp") setPurpose("personal");
  };

  // 沿用模式：自动化 OAuth 已配置 → 应用级密钥由后端 env 补齐，表单仅收剩余必填。
  // 2026-11-07 入口隔离：项目客服入口必须使用独立应用，禁止沿用个人入口的应用凭据。
  const oauthReuse =
    purpose === "project_cs"
      ? false
      : channel === "feishu"
        ? oauthMeta?.feishu.oauthConfigured === true
        : channel === "wecom"
          ? oauthMeta?.wecom.oauthConfigured === true
          : false;

  // 沿用模式下展示的字段（飞书仅 Verification Token + 可选 Encrypt Key；
  // 企微仍需回调 Token / EncodingAESKey —— 应用密钥可沿用，但回调加密凭据不可）
  const visibleFields: typeof CHANNEL_CREDENTIAL_FIELDS[ImChannel] =
    channel === "feishu" && oauthReuse
      ? CHANNEL_CREDENTIAL_FIELDS.feishu.filter(
          (f) => f.key === "verificationToken" || f.key === "encryptKey",
        )
      : channel === "wecom" && oauthReuse
        ? CHANNEL_CREDENTIAL_FIELDS.wecom.filter(
            (f) => f.key === "token" || f.key === "encodingAESKey",
          )
        : (CHANNEL_CREDENTIAL_FIELDS[channel] ?? []);

  const requiredFields = visibleFields.filter((f) => f.required !== false);
  const filledRequiredCount = requiredFields.filter((f) => (fields[f.key] ?? "").trim().length > 0).length;
  const isWhatsApp = channel === "whatsapp";
  const canSubmit = !submitting && filledRequiredCount === requiredFields.length;
  const isIMChannel = channel === "feishu" || channel === "wecom";

  // 企微/Slack 的回调地址必须包含 workspaceId（多租户消歧）；
  // 企微另需 purpose（个人入口 / 项目客服入口使用不同企业应用）。
  const publicOrigin =
    typeof window !== "undefined" ? window.location.origin : "https://os.acadai.cn";
  const callbackUrl =
    workspaceId && channel === "wecom"
      ? `${publicOrigin}/api/openclaw/channels/webhook/wecom?workspaceId=${encodeURIComponent(workspaceId)}&purpose=${purpose}`
      : workspaceId && channel === "slack"
        ? `${publicOrigin}/api/openclaw/channels/webhook/slack?workspaceId=${encodeURIComponent(workspaceId)}&purpose=${purpose}`
        : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // WhatsApp 走扫码面板（WhatsAppQrPanel 自行调 /login 与 /login/wait），
    // 不允许通过凭据表单落一条「空壳账号」——那正是旧实现的假成功根因。
    if (isWhatsApp) return;
    if (!canSubmit) {
      toast.error(`请填写必填的凭据字段（${filledRequiredCount}/${requiredFields.length}）`);
      return;
    }
    setSubmitting(true);
    try {
      const credentials: Record<string, unknown> = {};
      for (const f of visibleFields) {
        credentials[f.key] = (fields[f.key] ?? "").trim();
      }
      const res = await fetchWithWorkspace("/api/im/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel,
          purpose,
          displayName: displayName.trim() || undefined,
          credentials,
          enabled,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      toast.success(
        `${CHANNEL_LABELS[channel]}${purpose === "project_cs" ? "（项目客服入口）" : "（个人入口）"}凭据已保存（已加密落库）`,
      );
      onSaved();
      // 项目客服入口不做个人扫码绑定（它服务外部客户，不产生平台身份）
      if (isIMChannel && purpose === "personal") {
        // 飞书/企微：不关弹窗，同弹窗进入"扫码授权"阶段，一站式完成绑定
        setPhase("qr");
      } else {
        onOpenChange(false);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSubmitting(false);
    }
  };

  // 扫码授权成功：绑定完成（ImUserBinding 已连上），关闭弹窗即可
  const handleQrConnected = () => {
    toast.success(`已绑定，任务结果将推送到你的${CHANNEL_LABELS[channel]}账号`);
    onOpenChange(false);
  };

  // 跳过扫码：凭据已生效，稍后可在「自动化」页通知渠道或重新配置时完成绑定
  const handleSkipQr = () => {
    onOpenChange(false);
  };

  const meta = CHANNEL_META[channel];

  // 第二阶段：扫码授权（凭据已保存，仅飞书/企微进入本阶段）
  if (phase === "qr" && isIMChannel) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50 p-4">
        <div className="w-full max-w-md bg-card border border-border rounded-lg shadow-lg">
          <div className="flex items-center justify-between px-5 py-4 border-b border-border">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <span className={cn("inline-flex items-center justify-center size-7 rounded-lg", meta.accent)}>
                <meta.icon className="size-4" />
              </span>
              扫码授权「{CHANNEL_LABELS[channel]}」
            </h3>
            <button type="button" onClick={() => onOpenChange(false)} className="text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-accent">
              <X className="size-4" />
            </button>
          </div>
          <div className="p-5 space-y-4">
            {callbackUrl && channel === "wecom" && (
              <CallbackUrlHint
                label="企业微信回调 URL（先登记再扫码）"
                url={callbackUrl}
                hint="企微后台「应用 → 接收消息 → 设置 API 接收」粘贴此 URL；Token / EncodingAESKey 与刚保存的一致。企微会立即 GET 校验，通过后才能收到消息。"
              />
            )}
            <p className="text-xs text-muted-foreground leading-relaxed">
              凭据已保存。用 {CHANNEL_LABELS[channel]} App 扫码并确认授权后，任务结果将推送到你的账号。
            </p>
            <ImQrAuthPanel channel={channel as "feishu" | "wecom"} onConnected={handleQrConnected} />
            <div className="flex justify-center">
              <ButtonText type="button" variant="ghost" onClick={handleSkipQr}>
                稍后再扫（凭据已保存）
              </ButtonText>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50 p-4">
      <div className="w-full max-w-md bg-card border border-border rounded-lg shadow-lg">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className={cn("inline-flex items-center justify-center size-7 rounded-lg", meta.accent)}>
              <meta.icon className="size-4" />
            </span>
            {presetChannel ? (
              isExisting ? "重新配置「" + CHANNEL_LABELS[channel] + "」" : "接入「" + CHANNEL_LABELS[channel] + "」"
            ) : (
              "接入 IM 渠道"
            )}
          </h3>
          <button type="button" onClick={() => onOpenChange(false)} className="text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-accent">
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* 渠道类型选择（重新配置时锁定） */}
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">渠道类型</label>
            {presetChannel ? (
              <div className="flex items-center gap-2 h-9 px-3 bg-muted/40 border border-border rounded-lg text-sm text-muted-foreground">
                {CHANNEL_LABELS[channel]}
              </div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                {IM_CHANNELS.map((c) => {
                  const m = CHANNEL_META[c];
                  return (
                    <button
                      key={c}
                      type="button"
                      onClick={() => handleChannelChange(c)}
                      className={cn(
                        "flex flex-col items-center gap-1 rounded-lg border px-1 py-2 text-[10px] transition-colors",
                        channel === c
                          ? "border-primary/50 bg-primary/5 text-foreground"
                          : "border-border text-muted-foreground hover:border-primary/30 hover:text-foreground",
                      )}
                    >
                      <m.icon className="size-4" />
                      {CHANNEL_LABELS[c]}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* 渠道用途（2026-11-07 入口隔离） */}
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">渠道用途</label>
            <div className="grid grid-cols-2 gap-1.5">
              {([
                { value: "personal" as const, label: "个人入口", hint: "定时任务 + 个人助手" },
                { value: "project_cs" as const, label: "项目客服入口", hint: "外部客户客服（独立应用）" },
              ]).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isExisting || (isWhatsApp && opt.value === "project_cs")}
                  onClick={() => setPurpose(opt.value)}
                  className={cn(
                    "rounded-lg border px-2 py-2 text-left transition-colors disabled:opacity-60",
                    purpose === opt.value
                      ? "border-primary/50 bg-primary/5"
                      : "border-border hover:border-primary/30",
                  )}
                >
                  <span className="block text-[11px] font-medium text-foreground">{opt.label}</span>
                  <span className="block text-[9px] text-hint mt-0.5">{opt.hint}</span>
                </button>
              ))}
            </div>
            {purpose === "project_cs" && (
              <p className="mt-1.5 text-[10px] text-warning leading-relaxed">
                项目客服入口必须使用**独立飞书应用**（与个人入口不同的 App ID）；保存后到项目空间「智能客服渠道」绑定项目。
              </p>
            )}
            {isWhatsApp && (
              <p className="mt-1.5 text-[10px] text-hint leading-relaxed">
                WhatsApp 个人号仅支持「个人入口」。对外的项目客服请使用 WhatsApp Cloud API 连接器（/brain/connectors），它支持独立企业号码。
              </p>
            )}
          </div>

          {/* 显示名（WhatsApp 扫码流程无需；后续可在「编辑」弹窗修改） */}
          {!isWhatsApp && (
            <div>
              <label className="block text-xs font-medium text-foreground mb-1.5">
                显示名 <span className="text-hint">（可选）</span>
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={100}
                placeholder="如：ORRIX 飞书机器人"
                className="w-full h-9 px-3 bg-card border border-border rounded-lg text-sm text-foreground placeholder:text-hint focus:border-primary/60 focus:ring-1 focus:ring-primary/20 outline-none"
              />
            </div>
          )}

          {/* WhatsApp：二维码扫码接入（凭据由网关持有，页面不收集任何技术字段） */}
          {isWhatsApp && (
            <WhatsAppQrPanel
              onConnected={() => onSaved()}
              onClose={() => onOpenChange(false)}
              canForceLogout={canForceLogout}
            />
          )}

          {/* 凭据字段（按渠道动态渲染；沿用模式下飞书仅剩 verificationToken） */}
          {!isWhatsApp && oauthReuse && (
            <div className="flex items-start gap-2 rounded-lg border border-success/30 bg-success/5 p-3">
              <Check className="size-4 text-success shrink-0 mt-0.5" />
              <p className="text-xs text-muted-foreground leading-relaxed">
                {channel === "feishu"
                  ? <>已检测到自动化已配置飞书应用凭据（App ID：<span className="font-mono text-foreground">{oauthMeta?.feishu.appId}</span>），将自动沿用；下方 Verification Token 必填（飞书开放平台 → 事件订阅页复制，安全要求）。</>
                  : <>已检测到自动化已配置企业微信应用凭据（CorpID：<span className="font-mono text-foreground">{oauthMeta?.wecom.corpId}</span>），将自动沿用，无需再填应用密钥。</>}
              </p>
            </div>
          )}
          {!isWhatsApp && visibleFields.map((f) => (
            <div key={f.key}>
              <label className="block text-xs font-medium text-foreground mb-1.5">
                {f.label}
                {f.required === false ? (
                  <span className="ml-1 font-normal text-hint">（可选，留空自动捕获）</span>
                ) : (
                  <span className="text-danger">*</span>
                )}
              </label>
              <input
                type={f.secret ? "password" : "text"}
                value={fields[f.key] ?? ""}
                onChange={(e) => setFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                autoComplete="new-password"
                placeholder={f.placeholder}
                className="w-full h-9 px-3 bg-card border border-border rounded-lg text-sm text-foreground placeholder:text-hint focus:border-primary/60 focus:ring-1 focus:ring-primary/20 outline-none font-mono"
              />
            </div>
          ))}

          {channel === "telegram" && (
            <p className="text-[10px] text-hint leading-relaxed">
              保存时系统会自动校验 Token 并向 Telegram 注册本站回调地址（无需手动
              setWebhook）。要求服务器可访问 api.telegram.org 且本站为公网 HTTPS 地址。
            </p>
          )}

          {callbackUrl && channel === "wecom" && (
            <CallbackUrlHint
              label="企业微信回调 URL"
              url={callbackUrl}
              hint="先保存凭据，再到企微后台「应用 → 接收消息 → 设置 API 接收」粘贴此 URL；Token / EncodingAESKey 必须与上方填写一致。保存时企微会立即发起 GET 校验，通过后才能真正收到消息。"
            />
          )}

          {callbackUrl && channel === "slack" && (
            <CallbackUrlHint
              label="Slack Events API Request URL"
              url={callbackUrl}
              hint="仅入站事件需要：先保存凭据（账号落库后回调才可解析），填写上方 Signing Secret 后到 Slack App → Event Subscriptions 粘贴此 URL 并点 Verify。建议订阅 message.im / message.channels / app_mention；Bot 权限至少 chat:write、im:history、im:read、app_mentions:read。只用「Slack 官方办公应用」MCP 出站时可忽略本节。"
            />
          )}

          {channel === "discord" && (
            <p className="text-[10px] text-hint leading-relaxed">
              保存时自动校验 Bot Token、获取 Ed25519 公钥并注册 ORRIX 斜杠命令
              （/bind /ask /task /approve /reject /help /projects /project /personal）。
              Interactions Endpoint URL 会尝试自动写入；若失败，请到 Developer Portal →
              General Information 手动粘贴{" "}
              <code className="text-foreground break-all">
                {typeof window !== "undefined" ? window.location.origin : "https://os.acadai.cn"}
                /api/openclaw/channels/webhook/discord
              </code>
              。邀请 Bot 时 OAuth2 链接需包含 <code>applications.commands</code> scope。
            </p>
          )}

          {isIMChannel && (
            <p className="text-[10px] text-hint leading-relaxed">
              保存后将进入扫码授权（用{CHANNEL_LABELS[channel]} App 扫码绑定任务通知推送），一站式完成接入。
            </p>
          )}

          {/* 启用开关（WhatsApp 的启停由扫码/解绑与「编辑」弹窗管理，不在扫码流程中） */}
          {!isWhatsApp && (
            <div className="flex items-center justify-between gap-4 pt-1">
              <div>
                <p className="text-sm text-foreground">启用渠道</p>
                <p className="text-[10px] text-hint">停用后该渠道 webhook 不再被验签使用（入站走 findAccountForIngress 仅命中文档启用项）</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                onClick={() => setEnabled((v) => !v)}
                className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors", enabled ? "bg-primary" : "bg-muted")}
              >
                <span className={cn("inline-block size-4 rounded-full bg-background shadow transition-transform", enabled ? "translate-x-6" : "translate-x-1")} />
              </button>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <ButtonText type="button" variant="ghost" disabled={submitting} onClick={() => onOpenChange(false)}>
              {isWhatsApp ? "关闭" : "取消"}
            </ButtonText>
            {!isWhatsApp && (
              <ButtonPrimary submitting={submitting} disabled={!canSubmit}>{submitting ? "保存中…" : "连接使用"}</ButtonPrimary>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

// 简化按钮（内联，避免额外组件依赖）
function btnBase(): string {
  return "inline-flex items-center justify-center gap-1 rounded-lg px-4 h-9 text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
}
function ButtonText({ type, variant, disabled, onClick, children }: { type: "button" | "submit"; variant: "ghost" | "primary" | "danger"; disabled?: boolean; onClick?: () => void; children: React.ReactNode }) {
  const cls =
    variant === "primary"
      ? "bg-primary hover:bg-primary/90 text-primary-foreground"
      : variant === "danger"
        ? "bg-danger hover:bg-danger/90 text-destructive-foreground"
        : "hover:bg-accent text-muted-foreground";
  return (
    <button type={type} disabled={disabled} onClick={onClick} className={cn(btnBase(), cls)}>
      {children}
    </button>
  );
}
function ButtonPrimary({ submitting, disabled, children }: { submitting: boolean; disabled: boolean; children: React.ReactNode }) {
  return (
    <button type="submit" disabled={disabled} className={cn(btnBase(), "bg-primary hover:bg-primary/90 text-primary-foreground")}>
      {submitting ? <Loader2 className="size-3.5 animate-spin mr-1" /> : null}
      {children}
    </button>
  );
}

// ============================================================
// 编辑元信息弹窗（PATCH：仅 displayName / enabled）
// ============================================================

function ChannelEditDialog({
  account,
  onOpenChange,
  onSaved,
}: {
  account: ChannelAccountSummary;
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}) {
  const [displayName, setDisplayName] = useState(account.displayName ?? "");
  const [enabled, setEnabled] = useState(account.enabled);
  const [submitting, setSubmitting] = useState(false);
  const meta = CHANNEL_META[account.channel];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetchWithWorkspace(
        `/api/im/channels/${encodeURIComponent(account.channel)}?purpose=${account.purpose}`,
        {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: displayName.trim() || null, enabled }),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      toast.success(`${CHANNEL_LABELS[account.channel]} 已更新`);
      onOpenChange(false);
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50 p-4">
      <div className="w-full max-w-md bg-card border border-border rounded-lg shadow-lg">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className={cn("inline-flex items-center justify-center size-7 rounded-lg", meta.accent)}>
              <meta.icon className="size-4" />
            </span>
            编辑「{CHANNEL_LABELS[account.channel]}」
          </h3>
          <button type="button" onClick={() => onOpenChange(false)} className="text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-accent">
            <X className="size-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-foreground mb-1.5">显示名</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={100}
              className="w-full h-9 px-3 bg-card border border-border rounded-lg text-sm text-foreground placeholder:text-hint focus:border-primary/60 focus:ring-1 focus:ring-primary/20 outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm text-foreground">启用渠道</p>
              <p className="text-[10px] text-hint">停用后该渠道 webhook 入站将返回「未找到可用账号」</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={() => setEnabled((v) => !v)}
              className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors", enabled ? "bg-primary" : "bg-muted")}
            >
              <span className={cn("inline-block size-4 rounded-full bg-background shadow transition-transform", enabled ? "translate-x-6" : "translate-x-1")} />
            </button>
          </div>

          <p className="text-[10px] text-hint leading-relaxed">
            如需更换渠道凭据，请关闭本弹窗后点击对应渠道的「重新配置」（会以新凭据覆盖保存）。
          </p>

          <div className="flex justify-end gap-2 pt-2">
            <ButtonText type="button" variant="ghost" disabled={submitting} onClick={() => onOpenChange(false)}>取消</ButtonText>
            <ButtonPrimary submitting={submitting} disabled={submitting}>{submitting ? "保存中…" : "保存"}</ButtonPrimary>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================
// 主页面
// ============================================================

export default function ImChannelsPage() {
  const { data: session } = useSession();
  const { members, isLoading: membersLoading } = useWorkspaceData();
  // 对全部登录用户开放：列表只读；可写角色（非 VIEWER）可配置/管理
  const currentRole: WorkspaceRole =
    (members.find((m) => m.email === session?.user?.email)?.role as WorkspaceRole) ?? "VIEWER";
  const canWrite = isWritable(currentRole);
  const canAccess = !!session && !membersLoading;

  const [accounts, setAccounts] = useState<ChannelAccountSummary[]>([]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [oauthMeta, setOauthMeta] = useState<ImOAuthMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [upsertOpen, setUpsertOpen] = useState(false);
  const [presetChannel, setPresetChannel] = useState<ImChannel | null>(null);
  const [presetPurpose, setPresetPurpose] = useState<ChannelPurpose>("personal");
  const [presetExisting, setPresetExisting] = useState(false);
  const [editAccount, setEditAccount] = useState<ChannelAccountSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChannelAccountSummary | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const fetchAccounts = async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchWithWorkspace("/api/im/channels", { method: "GET" });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setLoadError(json.error ?? `HTTP ${res.status}`);
      } else {
        setAccounts((json.data?.channels ?? []) as ChannelAccountSummary[]);
        if (typeof json.data?.workspaceId === "string") {
          setWorkspaceId(json.data.workspaceId);
        }
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!canAccess) return;
    // 初始数据加载：异步拉取 IM 渠道列表，属 effect 与外部系统同步的合理场景
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchAccounts();
  }, [canAccess]);

  // 拉取自动化 OAuth 元信息（失败静默，视为未配置沿用 → 全字段手填）
  useEffect(() => {
    if (!canAccess) return;
    // 异步回调中更新 oauthMeta，非 effect 体同步 setState，无需 disable 规则
    void fetchWithWorkspace("/api/im/channels/oauth-meta", { method: "GET" })
      .then(async (res) => {
        if (!res.ok) return;
        const json = await res.json();
        if (json.success && json.data?.meta) setOauthMeta(json.data.meta as ImOAuthMeta);
      })
      .catch(() => {});
  }, [canAccess]);

  const handleDelete = async (account: ChannelAccountSummary) => {
    setMutatingId(account.id);
    try {
      const res = await fetchWithWorkspace(
        `/api/im/channels/${encodeURIComponent(account.channel)}?purpose=${account.purpose}`,
        { method: "DELETE" },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error ?? `HTTP ${res.status}`);
      }
      toast.success(`${CHANNEL_LABELS[account.channel]} 渠道已删除`);
      setDeleteTarget(null);
      await fetchAccounts({ silent: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    } finally {
      setMutatingId(null);
    }
  };

  // 未加载完成 / 未登录
  if (!session || membersLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-40 rounded bg-muted animate-pulse" />
        <div className="h-40 w-full rounded-lg bg-card border border-border animate-pulse" />
      </div>
    );
  }

  // 2026-11-07 入口隔离：渠道卡片网格只代表「个人入口」；项目客服入口单独成区
  const personalAccounts = accounts.filter((a) => a.purpose !== "project_cs");
  const csAccounts = accounts.filter((a) => a.purpose === "project_cs");
  const configuredChannels = new Map(personalAccounts.map((a) => [a.channel, a]));

  return (
    <PageTransition>
      <div className="space-y-6">
        {!canWrite && (
          <div className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/5 px-4 py-2.5">
            <AlertCircle className="size-4 text-warning shrink-0" />
            <p className="text-xs text-hint">当前为只读视图（VIEWER 角色）。接入、编辑、删除 IM 渠道需工作区可写权限（MEMBER 及以上）。</p>
          </div>
        )}
        <PageHeader
          title="IM 渠道"
          description="接入飞书 / 企微 / Slack / Telegram / Discord / WhatsApp。WhatsApp 个人号支持手机扫码一键接入（无需 Token / 回调地址）；其余渠道凭据经 AES-256-GCM 加密落库，不保留明文，密码字段不回显。"
        />
        {/* 页头操作区：独立一行（右对齐 + 可换行），避免与长描述同行时被挤压换行 */}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <ButtonText type="button" variant="ghost" disabled={loading} onClick={() => void fetchAccounts()}>
            <RefreshCw className={cn("size-3.5 mr-1", loading && "animate-spin")} />刷新
          </ButtonText>
          {canWrite && (
            <ButtonText type="button" variant="primary" disabled={loading} onClick={() => { setPresetChannel(null); setPresetPurpose("personal"); setPresetExisting(false); setUpsertOpen(true); }}>
              <Plus className="size-3.5 mr-1" />接入渠道
            </ButtonText>
          )}
        </div>

        {/* 渠道卡片网格：未配置 → 点击接入；已配置 → 展示 + 重新配置 */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
          {IM_CHANNELS.map((c) => {
            const meta = CHANNEL_META[c];
            const account = configuredChannels.get(c);
            const Icon = meta.icon;
            return (
              <button
                key={c}
                type="button"
                onClick={() => {
                  setPresetChannel(c);
                  setPresetPurpose("personal");
                  setPresetExisting(!!account);
                  setUpsertOpen(true);
                }}
                disabled={!canWrite}
                className={cn(
                  "group flex flex-col items-start gap-2.5 rounded-lg border border-border bg-card p-4 text-left transition-all hover:border-primary/50 hover: disabled:cursor-not-allowed disabled:hover:border-border disabled:hover:shadow-none",
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <div className={cn("flex size-9 items-center justify-center rounded-lg", meta.accent)}>
                    <Icon className="size-4.5" />
                  </div>
                  {account?.enabled ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-success/20 bg-success/10 px-1.5 py-0.5 text-[10px] font-medium text-success">
                      <Check className="size-2.5" />已启用
                    </span>
                  ) : account ? (
                    <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">已停用</span>
                  ) : (
                    <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">未接入</span>
                  )}
                </div>
                <span className="text-sm font-medium text-foreground">{CHANNEL_LABELS[c]}</span>
                {account?.displayName && <span className="text-[10px] text-hint truncate w-full">{account.displayName}</span>}
                <span className="mt-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors group-hover:text-primary">
                  {account ? "重新配置" : <><KeyRound className="size-3" />去接入</>}
                </span>
              </button>
            );
          })}
        </div>

        <p className="text-[10px] text-hint leading-relaxed">
          Slack 同时支持个人 IM 对话（本页 Events API 接入）与办公应用 OAuth（
          <a href="/brain/connectors" className="text-brand underline underline-offset-2">
            连接器
          </a>
          ，用于 MCP 工具）。个人对话需在 Slack App 中启用 Event Subscriptions 并订阅消息事件。
        </p>

        {/* 我的 IM 绑定：个人号必须 /bind 才能把入站消息接到对话/项目 */}
        <ImBindingPanel canWrite={canWrite} />

        {/* 项目客服入口（独立应用，服务外部客户；与个人入口物理隔离） */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-foreground">项目客服入口（{csAccounts.length}）</h3>
              <p className="text-[10px] text-hint mt-0.5">
                独立飞书应用，只服务外部客户；不参与个人绑定，消息只进项目客服会话。创建后到项目空间「智能客服渠道」绑定项目。
              </p>
            </div>
            {canWrite && (
              <ButtonText
                type="button"
                variant="ghost"
                disabled={loading}
                onClick={() => {
                  setPresetChannel(null);
                  setPresetPurpose("project_cs");
                  setPresetExisting(false);
                  setUpsertOpen(true);
                }}
              >
                <Plus className="size-3.5 mr-1" />接入客服渠道
              </ButtonText>
            )}
          </div>
          {csAccounts.length === 0 ? (
            <p className="text-[10px] text-hint bg-card border border-border rounded-lg px-3 py-2.5">
              尚未配置项目客服入口。个人入口不能代替客服入口（服务端会拒绝个人入口绑定项目）。
            </p>
          ) : (
            <div className="bg-card border border-border rounded-lg divide-y divide-border">
              {csAccounts.map((a) => {
                const meta = CHANNEL_META[a.channel];
                const Icon = meta.icon;
                const deleting = mutatingId === a.id;
                return (
                  <div key={a.id} className="px-4 py-3 flex items-center gap-3">
                    <div className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", meta.accent)}>
                      <Icon className="size-4.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{CHANNEL_LABELS[a.channel]}</span>
                        <span className="inline-flex items-center rounded-md border border-info/30 bg-info/10 px-1.5 py-0.5 text-[10px] font-medium text-info">项目客服入口</span>
                        {a.displayName && <span className="text-xs text-hint truncate">{a.displayName}</span>}
                        <span className="text-[10px] text-hint">
                          {a.projectId ? "已绑定项目" : "未绑定项目"}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] mt-0.5">
                        {a.credentialHint && <span className="font-mono text-hint">{a.credentialHint}</span>}
                        <span className="text-hint">最近事件 {formatRelativeTime(a.lastEventAt ?? undefined)}</span>
                      </div>
                    </div>
                    {canWrite && (
                      <div className="shrink-0 flex items-center gap-1">
                        <button type="button" onClick={() => setEditAccount(a)} title="编辑" aria-label="编辑"
                          className="p-2 text-muted-foreground hover:text-foreground transition-colors">
                          <KeyRound className="size-4" />
                        </button>
                        <button type="button" onClick={() => setDeleteTarget(a)} disabled={deleting} title="删除" aria-label="删除"
                          className="p-2 text-muted-foreground hover:text-danger transition-colors disabled:opacity-50 disabled:cursor-wait">
                          {deleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 已接入渠道详情 */}
        <div>
          <h3 className="text-xs font-semibold text-foreground mb-3">已接入渠道（{accounts.length}）</h3>
          {loading ? (
            <div className="grid grid-cols-1 gap-3">
              {Array.from({ length: 2 }).map((_, i) => (
                <div key={i} className="h-20 bg-card border border-border rounded-lg animate-pulse" />
              ))}
            </div>
          ) : loadError ? (
            <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-4">
              <AlertCircle className="size-4 text-danger shrink-0 mt-0.5" />
              <div>
                <p className="text-sm text-danger">渠道列表加载失败</p>
                <p className="text-xs text-hint mt-1">{loadError}</p>
              </div>
            </div>
          ) : accounts.length === 0 ? (
            <div className="p-10 bg-card border border-border rounded-lg text-center space-y-2">
              <MessageCircle className="size-6 text-muted-foreground mx-auto" />
              <p className="text-sm text-muted-foreground">尚未接入任何 IM 渠道。点击上方卡片或「接入渠道」开始配置。</p>
            </div>
          ) : (
            <div className="bg-card border border-border rounded-lg overflow-hidden divide-y divide-border">
              {accounts.map((a) => {
                const meta = CHANNEL_META[a.channel];
                const Icon = meta.icon;
                const deleting = mutatingId === a.id;
                return (
                  <div key={a.id} className="px-4 py-3 flex items-center gap-3">
                    <div className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", meta.accent)}>
                      <Icon className="size-4.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{CHANNEL_LABELS[a.channel]}</span>
                        <span className={cn(
                          "inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
                          a.purpose === "project_cs"
                            ? "border-info/30 bg-info/10 text-info"
                            : "border-border bg-muted/50 text-muted-foreground",
                        )}>
                          {a.purpose === "project_cs" ? "项目客服入口" : "个人入口"}
                        </span>
                        {a.displayName && <span className="text-xs text-hint truncate">{a.displayName}</span>}
                        <IngressModePill mode={a.ingressMode} />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] mt-0.5">
                        {a.credentialHint && (
                          <span className="font-mono text-hint">{a.credentialHint}</span>
                        )}
                        <span className="text-hint">最近事件 {formatRelativeTime(a.lastEventAt ?? undefined)}</span>
                        <span className="text-hint">更新于 {formatRelativeTime(a.updatedAt)}</span>
                      </div>
                    </div>
                    <div className="shrink-0 flex items-center gap-1">
                      {canWrite && (
                        <>
                          <button type="button" onClick={() => setEditAccount(a)} title="编辑" aria-label="编辑"
                            className="p-2 text-muted-foreground hover:text-foreground transition-colors">
                            <KeyRound className="size-4" />
                          </button>
                          <button type="button" onClick={() => setDeleteTarget(a)} disabled={deleting} title="删除" aria-label="删除"
                            className="p-2 text-muted-foreground hover:text-danger transition-colors disabled:opacity-50 disabled:cursor-wait">
                            {deleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 新增/重新配置弹窗 */}
        {upsertOpen && (
          <ChannelUpsertDialog
            presetChannel={presetChannel}
            presetPurpose={presetPurpose}
            isExisting={presetExisting}
            oauthMeta={oauthMeta}
            workspaceId={workspaceId}
            canForceLogout={currentRole === "ADMIN" || currentRole === "OWNER"}
            onOpenChange={(v) => { if (!v) setUpsertOpen(false); }}
            onSaved={() => void fetchAccounts({ silent: true })}
          />
        )}

        {/* 编辑弹窗 */}
        {editAccount && (
          <ChannelEditDialog
            account={editAccount}
            onOpenChange={(v) => { if (!v) setEditAccount(null); }}
            onSaved={() => void fetchAccounts({ silent: true })}
          />
        )}

        {/* 删除确认弹窗 */}
        {deleteTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/50 p-4">
            <div className="w-full max-w-md bg-card border border-border rounded-lg shadow-lg">
              <div className="flex items-center justify-between px-5 py-4 border-b border-border">
                <h3 className="text-sm font-semibold text-foreground">删除渠道</h3>
                <button type="button" onClick={() => setDeleteTarget(null)} disabled={mutatingId === deleteTarget.id}
                  className="text-muted-foreground hover:text-foreground p-1 rounded-lg hover:bg-accent disabled:opacity-50">
                  <X className="size-4" />
                </button>
              </div>
              <div className="p-5 space-y-3">
                <p className="text-sm text-foreground leading-relaxed">
                  确认删除「{CHANNEL_LABELS[deleteTarget.channel]}」渠道账号？
                </p>
                <div className="text-xs text-hint space-y-1.5 leading-relaxed">
                  <p>• 删除后该渠道的加密凭据一并清除，webhook 入站将无法验签/定位</p>
                  <p>• 若 IM 平台仍在推送该 URL，将退回未配置的匿名路径</p>
                  <p>• 会话映射与消息记录保留</p>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <ButtonText type="button" variant="ghost" disabled={mutatingId === deleteTarget.id} onClick={() => setDeleteTarget(null)}>取消</ButtonText>
                  <ButtonText type="button" variant="danger" disabled={mutatingId === deleteTarget.id} onClick={() => void handleDelete(deleteTarget)}>
                    {mutatingId === deleteTarget.id ? <><Loader2 className="size-3.5 animate-spin mr-1" />删除中</> : "确认删除"}
                  </ButtonText>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </PageTransition>
  );
}