/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps */
"use client";

import { useState, useMemo, useEffect, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  Plug,
  Search,
  X,
  Link2,
  Link2Off,
  Clock,
  Plus,
  Trash2,
  ShieldAlert,
  XCircle,
  RotateCcw,
  FileCheck,
  ReceiptText,
  Info,
  ExternalLink,
  Copy,
  ChevronDown,
  Eye,
  EyeOff,
  Loader2,
  GitBranch,
  Server,
} from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { EmptyState } from "@/components/common/empty-state";
import { SafeExternalLink } from "@/components/common/external-link-guard";

import { PageTransition } from "@/components/common/PageTransition";
import { ConnectorCard, ConnectorIcon } from "@/components/common/connector-card";
import { InlineApprovalCard } from "@/components/approvals/InlineApprovalCard";
import {
  AuditTraceId,
  PolicySnapshotVersion,
  EvidenceBadges,
} from "@/components/common/evidence-badges";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient, ConfirmationRequiredError } from "@/lib/api-client";
import { toast } from "sonner";
import type {
  Connector,
  ConnectorHealth,
  ConnectorCategory,
  ConnectorSelfCheck,
  ActionReceipt,
  ConnectorLease,
} from "@/types";
import { cn } from "@/lib/utils";
import {
  BRAIN_CONNECTORS_PATH,
  buildSettingsConnectorsPath,
  resolveConnectorDeepLink,
} from "@/lib/connector-deep-link";
import { buildZohoUnifiedCallbackUri } from "@/lib/connectors/zoho-oauth-callback";
import { buildHubSpotUnifiedCallbackUri } from "@/lib/connectors/hubspot-oauth-callback";
import { buildSlackUnifiedCallbackUri } from "@/lib/connectors/slack-oauth-callback";
import { buildGitHubUnifiedCallbackUri } from "@/lib/connectors/github-oauth-callback";
import { buildGoogleUnifiedCallbackUri } from "@/lib/connectors/google-oauth-callback";
import { buildMicrosoftUnifiedCallbackUri } from "@/lib/connectors/microsoft-oauth-callback";
import { buildNotionUnifiedCallbackUri } from "@/lib/connectors/notion-oauth-callback";
// OAuth 一键授权白名单判定（前后端共享单一真相源，与后端 oauth-providers.ts 同源）
import { isOAuthRegistryType } from "@/lib/connectors/oauth-registry-types";

/** 分类中文映射 */
const CATEGORY_LABEL: Record<ConnectorCategory | "all", string> = {
  all: "全部",
  email: "邮件",
  im: "IM",
  crm: "CRM",
  erp: "ERP",
  document: "文档",
  data: "数据",
  api: "API",
};

const ALL_CATEGORIES: (ConnectorCategory | "all")[] = [
  "all",
  "email",
  "im",
  "crm",
  "erp",
  "document",
  "data",
  "api",
];

/** 自动化等级中文 */
const AUTOMATION_LABEL: Record<string, string> = {
  L1: "L1 — 全自动，无需审批",
  L2: "L2 — 半自动，低风险操作",
  L3: "L3 — 需审批，高风险操作",
  L4: "L4 — 人工执行，禁止自动",
};

/** 已知凭证键 → 获取指引 + 官网直达页（覆盖行业包连接器 requiredEnvVars） */
type CredentialGuide = { url?: string; hint: string };
const CREDENTIAL_GUIDE: Record<string, CredentialGuide> = {
  // SendGrid（外贸邮件群发器）
  SENDGRID_API_KEY: {
    url: "https://app.sendgrid.com/settings/api_keys",
    hint: "在 SendGrid 控制台 → Settings → API Keys 创建，格式为 SG. 开头",
  },
  SENDGRID_FROM_EMAIL: {
    url: "https://app.sendgrid.com/settings/sender_auth",
    hint: "发件人邮箱，需在 SendGrid 完成发件人身份验证",
  },
  SENDGRID_FROM_NAME: {
    url: "https://app.sendgrid.com/settings/sender_auth",
    hint: "收件人看到的发件人名称",
  },
  SENDGRID_BASE_URL: {
    hint: "SendGrid API 地址，默认 https://api.sendgrid.com",
  },
  // WhatsApp（外贸 IM 营销）—— 2026-10-31 一键化：仅 Token 必填，号码 ID/WABA ID 自动发现。
  // 修复：原指引指向 developers.facebook.com/apps（未登录/无应用上下文时报「链接可能已损坏」），
  // 现改指真实可达的官方页面；且从零起点写完整路径（无 WABA 时先生成应用才存在令牌）。
  WHATSAPP_ACCESS_TOKEN: {
    // 直达「系统用户 → 生成长期令牌」页；比开发者文档首页少 3 次跳转
    url: "https://business.facebook.com/latest/settings/system_users",
    hint: "唯一必填项。打开 Meta 商务设置 → 系统用户 → 生成新令牌（勾选 whatsapp_business_messaging），粘贴后保存即自动校验。临时令牌（24h）可在应用 WhatsApp → API Setup 页直接复制。",
  },
  WHATSAPP_PHONE_NUMBER_ID: {
    url: "https://developers.facebook.com/apps",
    hint: "可留空：保存 Token 后自动发现；也可在应用 WhatsApp → API Setup 页直接查看",
  },
  WHATSAPP_BUSINESS_ACCOUNT_ID: {
    url: "https://developers.facebook.com/apps",
    hint: "可留空：WABA ID 由 Token 自动发现",
  },
  WHATSAPP_BASE_URL: {
    hint: "WhatsApp 云 API 地址，默认 https://graph.facebook.com/v21.0",
  },
  // 物流 / 海关
  FLEXPORT_API_KEY: {
    url: "https://www.flexport.com/developers",
    hint: "Flexport 开发者平台生成的应用 API Key",
  },
  FLEXPORT_BASE_URL: {
    hint: "Flexport API 地址，默认 https://api.flexport.com",
  },
  CUSTOMS_API_KEY: {
    hint: "海关数据接口服务商提供的 API Key",
  },
  CUSTOMS_API_BASE_URL: {
    hint: "海关数据接口服务地址",
  },
  CUSTOMS_ANALYTICS_API_KEY: {
    hint: "海关分析接口服务商提供的 API Key",
  },
  CUSTOMS_ANALYTICS_BASE_URL: {
    hint: "海关分析接口服务地址",
  },
  // 阿里 / 外贸平台
  ALIBABA_APP_KEY: {
    url: "https://open.alibaba.com",
    hint: "阿里巴巴开放平台 → 应用管理，获取 AppKey",
  },
  ALIBABA_APP_SECRET: {
    url: "https://open.alibaba.com",
    hint: "与 AppKey 配套的 AppSecret，创建应用时生成",
  },
  ALIBABA_API_BASE_URL: {
    hint: "阿里巴巴开放平台网关地址",
  },
  // CRM / ERP
  CRM_WEBHOOK_SECRET: {
    hint: "CRM 系统回调 webhook 时校验的共享密钥",
  },
  ERP_OAUTH_CLIENT_ID: {
    hint: "ERP 系统 OAuth 应用 Client ID",
  },
  ERP_BASE_URL: {
    hint: "ERP 系统接口地址",
  },
  SALESFORCE_CLIENT_ID: {
    url: "https://login.salesforce.com",
    hint: "Salesforce 互联应用的 Consumer Key（Client ID）",
  },
  SALESFORCE_BASE_URL: {
    hint: "Salesforce 实例地址，如 your-org.my.salesforce.com",
  },
  // 通用私有接口
  OPENCLAW_GATEWAY_BASE_URL: {
    hint: "网关地址，默认与当前系统同源",
  },
  EMAIL_API_KEY: {
    hint: "邮件服务商提供的 API Key",
  },
  DOC_AI_API_KEY: {
    hint: "单据识别服务商提供的 API Key",
  },
  DOC_AI_BASE_URL: {
    hint: "单据识别服务接口地址",
  },
  PRICE_ENGINE_API_KEY: {
    hint: "价格引擎服务商提供的 API Key",
  },
  PRICE_ENGINE_BASE_URL: {
    hint: "价格引擎服务接口地址",
  },
};

/** 复制到剪贴板 */
async function copyToClipboard(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} 已复制`);
  } catch {
    // fallback for older browsers
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    toast.success(`${label} 已复制`);
  }
}

/** 格式化日期时间 */
function formatDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  const mm = d.getMonth() + 1;
  const dd = d.getDate();
  const hh = d.getHours().toString().padStart(2, "0");
  const min = d.getMinutes().toString().padStart(2, "0");
  return `${mm}月${dd}日 ${hh}:${min}`;
}

/** 相对时间 */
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

/** 治理 / 高级信息折叠面板 —— 默认收起，普通用户默认不见治理细节 */
function CollapsibleSection({
  title,
  badge,
  defaultOpen = false,
  children,
}: {
  title: string;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="bg-card rounded-lg border border-border">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between p-4 cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
            {title}
          </h3>
          {badge}
        </div>
        <ChevronDown
          className={cn(
            "size-4 text-hint transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && <div className="px-4 pb-4">{children}</div>}
    </div>
  );
}

/** v3.44.10-dev：凭据入口面板 — 展示官方申请 URL / env vars / 文档 */
function ConnectorCredentialPanel({
  connector,
}: {
  connector: Connector & {
    applyUrl?: string | null;
    docsUrl?: string | null;
    applyHint?: string | null;
    envVars?: Array<{ key: string; label: string; required: boolean; placeholder?: string }>;
    registryType?: string | null;
    credentialKind?: string | null;
    authType?: string | null;
  };
}) {
  const hasApplyUrl = !!connector.applyUrl;
  const hasDocsUrl = !!connector.docsUrl;
  const envVars = connector.envVars ?? [];
  const guidedAll = envVars
    .map((v) => ({ ...v, guide: CREDENTIAL_GUIDE[v.key] }))
    .filter((v) => v.guide && v.guide.hint);
  // 2026-11-10：指引只展示必填项 —— 可选项（WhatsApp 号码 ID / WABA ID）由系统
  // 自动发现，逐条列出只会制造「还要找 3 个值」的压迫感。
  const guidedRequired = guidedAll.filter((v) => v.required);
  const guidedVars = guidedRequired.length > 0 ? guidedRequired : guidedAll;

  if (!hasApplyUrl && !hasDocsUrl && envVars.length === 0) {
    return null;
  }

  return (
    <div className="bg-card rounded-lg border border-border p-4 mt-3 space-y-3">
      <div className="flex items-center gap-2">
        <FileCheck className="size-4 text-brand" />
        <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
          凭据接入指引
        </h3>
        {connector.credentialKind && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent text-foreground/70 border border-border/60 font-mono">
            {connector.credentialKind}
          </span>
        )}
      </div>

      {connector.applyHint && (
        // 分步指引：mapping 的 applyHint 以 → 分隔步骤时渲染为有序列表，
        // 长段落对普通用户不可扫读（WhatsApp 原 8 行文字堆在一起）。
        (() => {
          const steps = connector.applyHint
            .split("→")
            .map((step) => step.replace(/^[①②③④⑤⑥⑦⑧⑨⑩]\s*/, "").trim())
            .filter(Boolean);
          if (steps.length < 2) {
            return (
              <p className="text-muted-foreground text-xs leading-relaxed">
                {connector.applyHint}
              </p>
            );
          }
          return (
            <ol className="space-y-1.5">
              {steps.map((step, index) => (
                <li
                  key={`${index}-${step.slice(0, 12)}`}
                  className="text-muted-foreground flex gap-2 text-xs leading-relaxed"
                >
                  <span className="bg-brand/10 text-brand mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold">
                    {index + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          );
        })()
      )}

      {/* 官方申请入口 */}
      {hasApplyUrl && (
        <div className="space-y-2">
          <SafeExternalLink
            url={connector.applyUrl!}
            className="bg-brand text-brand-foreground hover:bg-brand/80 inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold transition-colors"
          >
            <ExternalLink className="size-4" />
            {connector.authType === "oauth2"
              ? "前往官网授权 / 获取 API"
              : "前往官网获取凭据 / API"}
          </SafeExternalLink>
          <p className="text-hint text-[11px] leading-relaxed">
            {connector.authType === "oauth2"
              ? "在官网完成登录授权后，将拿到的 ID / API 填入下方对应字段，回到本页点「保存并连接」即可激活。"
              : "在官网创建应用 / 生成凭据后，把拿到的 ID / API 填入下方字段，点「保存并连接」即可激活。"}
          </p>
        </div>
      )}

      {/* 逐字段指引 + 直达申请页（有官网入口时同样保留：用户需要知道
          「长期 Token 在哪个子页面生成」，只给首页链接会来回找） */}
      {guidedVars.length > 0 && (
        <div className="space-y-2">
          {guidedVars.map((v) => (
            <div
              key={v.key}
              className="bg-accent/40 border-border/60 flex items-start justify-between gap-2 rounded-lg border px-3 py-2"
            >
              <div className="min-w-0">
                <p className="text-foreground font-mono text-[11px]">{v.key}</p>
                <p className="text-hint text-[11px] leading-relaxed">{v.guide!.hint}</p>
              </div>
              {v.guide!.url && (
                <SafeExternalLink
                  url={v.guide!.url}
                  className="text-brand hover:underline inline-flex shrink-0 items-center gap-1 text-[11px] font-medium"
                >
                  去获取 <ExternalLink className="size-3" />
                </SafeExternalLink>
              )}
            </div>
          ))}
          <p className="text-hint text-[11px] leading-relaxed">
            拿到对应凭证后填入下方字段，点「保存并连接」即可激活，无需离开本页。
          </p>
        </div>
      )}

      {/* 文档 */}
      {hasDocsUrl && (
        <SafeExternalLink
          url={connector.docsUrl!}
          className="border-border text-foreground hover:bg-accent inline-flex w-full items-center justify-center gap-2 rounded-lg border px-4 py-2 text-xs font-medium transition-colors"
        >
          <Info className="size-3.5" />
          查看集成文档
        </SafeExternalLink>
      )}
    </div>
  );
}

/**
 * 各平台 OAuth 控制台「回调地址登记」位置（Config 页面板与授权中断自愈指引共用）。
 * 2026-11-10：七家平台（Zoho/HubSpot/Slack/GitHub/Google/Microsoft/Notion）统一回调后，
 * 位置文案与地址派生收敛为查表，避免每加一家就在 JSX 里再叠一层三元。
 */
const OAUTH_CALLBACK_CONSOLE_HINTS: Record<string, string> = {
  "zoho-crm": "Zoho API Console → Client 管理 → Authorized Redirect URI",
  "zoho-mail": "Zoho API Console → Client 管理 → Authorized Redirect URI",
  slack: "Slack App → OAuth & Permissions → Redirect URLs",
  hubspot: "HubSpot 开发者后台 → 应用凭据（App credentials）→ Redirect URL",
  github: "GitHub OAuth App → General → Authorization callback URL",
  gmail: "Google Cloud Console → OAuth 2.0 客户端 → 已获授权的重定向 URI",
  outlook: "Azure 门户 → 应用注册 → 身份验证 → 重定向 URI",
  notion: "Notion Integration → Redirect URIs",
};

/** registryType → 统一回调地址派生函数（单一真相源见 lib/connectors/*-oauth-callback.ts） */
const OAUTH_UNIFIED_CALLBACK_BUILDERS: Record<string, (origin: string) => string> = {
  "zoho-crm": buildZohoUnifiedCallbackUri,
  "zoho-mail": buildZohoUnifiedCallbackUri,
  slack: buildSlackUnifiedCallbackUri,
  hubspot: buildHubSpotUnifiedCallbackUri,
  github: buildGitHubUnifiedCallbackUri,
  gmail: buildGoogleUnifiedCallbackUri,
  outlook: buildMicrosoftUnifiedCallbackUri,
  notion: buildNotionUnifiedCallbackUri,
};

/** 统一回调平台展示名（提示语用） */
const OAUTH_UNIFIED_PLATFORM_LABELS: Record<string, string> = {
  "zoho-crm": "Zoho",
  "zoho-mail": "Zoho",
  slack: "Slack",
  hubspot: "HubSpot",
  github: "GitHub",
  gmail: "Google",
  outlook: "Microsoft",
  notion: "Notion",
};

/**
 * OAuth 回调地址面板（2026-10-05，用户反馈修复）
 *
 * 背景：Zoho（及 Google / Microsoft 等）在第三方开发者后台创建 OAuth Client 时，
 * 强制要求登记「Authorized Redirect URI / Callback URL」。此前 UI 全程不展示本系统的
 * 回调地址，用户在 Zoho API Console 无从填写，导致「绑定不了、不给我 callback url」。
 *
 * 2026-11-10：七家 OAuth 平台全部统一回调（固定路径 + state 反查 connectorId），
 * 用户在每个平台后台终身只登记每个访问入口一条，新实例零登记。
 *
 * 展示条件：credentialKind / authType 为 oauth2 的连接器（含自定义连接器）。
 */
function OAuthCallbackPanel({ connector }: { connector: Connector }) {
  // 读取浏览器 origin（SSR 阶段返回空串，客户端水合后出真实值；
  // useSyncExternalStore 是 React 官方推荐的客户端专属值读取方式，无 hydration 抖动）
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );

  const registryType = connector.registryType ?? "";
  const buildUnified = OAUTH_UNIFIED_CALLBACK_BUILDERS[registryType];
  const unifiedCallbackUrl = origin && buildUnified ? buildUnified(origin) : null;
  const callbackUrl = origin
    ? (unifiedCallbackUrl ?? `${origin}/api/connectors/${connector.id}/oauth/callback`)
    : "";
  const consoleHint = OAUTH_CALLBACK_CONSOLE_HINTS[registryType];
  const platformLabel = OAUTH_UNIFIED_PLATFORM_LABELS[registryType];
  const isZohoConnector =
    registryType === "zoho-crm" || registryType === "zoho-mail";

  if (!callbackUrl) return null;

  return (
    <div className="bg-card rounded-lg border border-border p-4 mt-3 space-y-2.5">
      <div className="flex items-center gap-2">
        <ShieldAlert className="size-4 text-brand" />
        <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
          OAuth 回调地址（Callback URL）
        </h3>
      </div>
      <p className="text-muted-foreground text-xs leading-relaxed">
        在
        {consoleHint ? (
          <span className="text-foreground font-medium">{consoleHint}</span>
        ) : (
          "第三方平台开发者后台的「Authorized Redirect URI / 回调地址」"
        )}
        中登记以下地址（须与授权时传递的地址完全一致，含协议与路径）：
      </p>
      <div className="bg-accent/40 border-border/60 flex items-center justify-between gap-2 rounded-lg border px-3 py-2">
        <code className="text-foreground font-mono text-[11px] break-all select-all">
          {callbackUrl}
        </code>
        <button
          type="button"
          onClick={() => copyToClipboard(callbackUrl, "回调地址")}
          className="text-brand hover:bg-brand/10 inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer"
        >
          <Copy className="size-3" />
          复制
        </button>
      </div>
      {unifiedCallbackUrl && platformLabel && (
        <p className="text-amber-600 dark:text-amber-400 text-[11px] leading-relaxed">
          统一回调：此地址对本平台所有 {platformLabel}
          连接器实例通用，新实例零登记。但从多个入口发起授权时（本地开发
          http://localhost:3000 与生产域名），每个入口的完整回调地址都要各自登记一条 ——
          只登记生产地址而本地发起授权，会报「重定向 URL 不匹配 / 无效的重定向URL」。
          {registryType === "github" &&
            "GitHub OAuth App 仅有一个 Authorization callback URL 字段：本地与生产共用同一个 App 时，切换入口需改写该地址，或为每个入口创建独立 OAuth App。"}
        </p>
      )}
      <p className="text-hint text-[11px] leading-relaxed">
        登记后回到此页发起授权，平台会把授权结果重定向回该地址完成自动连接。
        {isZohoConnector && " Zoho 数据中心非美国区时，需管理员在服务端配置 ZOHO_OAUTH_ACCOUNTS_URL（如 https://accounts.zoho.eu）。"}
      </p>
    </div>
  );
}

/** 连接器详情 Drawer */
function ConnectorDrawer({
  connector,
  onClose,
  onToggle,
  onDelete,
  isDeleting,
  canDelete,
  // R-03 修复（2026-07-19）：新建连接器后自动打开 Drawer.Config 引导
  //   - 父组件传入 "config" 时直接跳到「配置」Tab
  //   - 默认 "overview"（点击卡片、审批回跳等场景）
  initialTab = "overview",
}: {
  connector: Connector;
  onClose: () => void;
  onToggle: (id: string, next: "connected" | "available") => void;
  onDelete: (id: string) => void;
  isDeleting: boolean;
  canDelete: boolean;
  initialTab?: "overview" | "config" | "bindings" | "logs" | "harness" | "receipts";
}) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<
    "overview" | "config" | "bindings" | "logs" | "harness" | "receipts"
  >(initialTab);
  const [checkStatus, setCheckStatus] = useState<ConnectorSelfCheck[]>([]);
  const [checking, setChecking] = useState(false);
  const [checkLatencyMs, setCheckLatencyMs] = useState<number | null>(null);

  // 凭据表单（Config Tab 直接填写环境变量并「保存并连接」，无需绕到设置中心）
  const formEnvVars =
    (connector as Connector & {
      envVars?: Array<{
        key: string;
        label: string;
        required: boolean;
        placeholder?: string;
        /** 2026-11-10：服务端已注入同名环境变量（只下发布尔，不下发值） */
        envConfigured?: boolean;
      }>;
    }).envVars ?? [];
  // 官方授权入口（真实 applyUrl，由后端 config JSON 透传）
  const applyUrl =
    (connector as Connector & { applyUrl?: string | null }).applyUrl ?? null;
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [showCred, setShowCred] = useState<Record<string, boolean>>({});
  // 可选凭据默认收起：WhatsApp 只有 Token 必填，号码/WABA 自动发现
  const [showAdvancedCreds, setShowAdvancedCreds] = useState(false);
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);

  // OAuth2 连接器支持「一键授权」（GitHub / Gmail / Outlook / Slack / Notion / HubSpot /
  // Zoho CRM / Zoho Mail）。需同时满足：credentialKind/authType 为 oauth2 且该连接器已
  // 注册 OAuth 通道（registryType 命中白名单）。白名单 import 自前后端共享单一真相源，
  // 与后端 lib/server/connectors/oauth-providers.ts 结构性同源。
  const registryType = (connector as Connector & { registryType?: string | null }).registryType ?? "";
  const isOAuth2 =
    ((connector as Connector & { credentialKind?: string | null }).credentialKind === "oauth2" ||
      (connector as Connector & { authType?: string | null }).authType === "oauth2") &&
    isOAuthRegistryType(registryType);

  // 广义 OAuth2 连接器（2026-10-05）：含未接入一键授权通道的自定义连接器。
  // 此类连接器必须在第三方后台登记回调地址（Zoho 尤其强制），Config 页展示回调 URL；
  // 且不再渲染「无需凭据直接连接」—— 避免写入空凭据产生假 connected（空壳连接器）。
  //
  // 2026-11-10：增加 client 凭据字段守卫 —— 真 OAuth2 必有 Client ID/Secret。
  // 历史脏数据把 WhatsApp（Bearer Token）标成 oauth2，导致 Config 页出现
  // 无意义的「OAuth 回调地址」，普通用户误以为要去 Meta 登记 Redirect URI。
  const hasOAuthClientFields = formEnvVars.some((v) =>
    /CLIENT_ID|CLIENT_SECRET|clientId|clientSecret/.test(v.key),
  );
  const isOAuth2Kind =
    ((connector as Connector & { credentialKind?: string | null }).credentialKind === "oauth2" ||
      (connector as Connector & { authType?: string | null }).authType === "oauth2") &&
    (isOAuthRegistryType(registryType) || hasOAuthClientFields);

  const isWhatsApp = registryType === "whatsapp";
  // 服务端 env 零输入仅对 WhatsApp 开放（setup 服务端同样只对它放行）：
  // 其他执行器仍以 ConnectorSetup 为唯一凭据源，不能因同名 env 存在而假激活。
  const envFallbackSupported = isWhatsApp;
  const requiredVars = formEnvVars.filter((v) => v.required);
  const optionalVars = formEnvVars.filter((v) => !v.required);
  const serverEnvReady =
    envFallbackSupported &&
    requiredVars.length > 0 &&
    requiredVars.every((v) => v.envConfigured);
  const needsManualCredential = requiredVars.some(
    (v) => !creds[v.key]?.trim() && !(envFallbackSupported && v.envConfigured),
  );

  // 第一步动作：有官方授权页则直接新开真实 URL，并切到配置 Tab 填凭据
  const goToCredentialStep = () => {
    if (applyUrl) {
      window.open(applyUrl, "_blank", "noopener,noreferrer");
      toast.info("已打开官方授权页，拿到 ID / API 后回来填写下方凭据");
    } else if (formEnvVars.length > 0) {
      toast.info("此连接器无需官网授权，直接填写下方凭据即可");
    } else {
      toast.info("此连接器无需授权和凭据，直接点「直接连接」即可");
    }
    setActiveTab("config");
  };

  // 保存环境变量并激活（真实调用 /api/connectors/:id/setup 写库）
  const handleSaveAndConnect = async () => {
    // 服务端已有同名环境变量时允许留空（执行器优先读 ConnectorSetup，其次 process.env）
    const missing = formEnvVars
      .filter((v) => v.required && !creds[v.key]?.trim() && !v.envConfigured)
      .map((v) => v.label || v.key);
    if (missing.length > 0) {
      setSetupError(`请填写必填项：${missing.join("、")}`);
      return;
    }
    setSetupLoading(true);
    setSetupError(null);
    try {
      const res = await fetch(`/api/connectors/${connector.id}/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          credentials: creds,
          testBeforeSave: true,
          confirmRiskAcknowledged: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "凭据保存失败");
      }
      if (data.status === "pending_approval") {
        toast.success(data.message || "凭据已保存，等待管理员审批后自动激活");
      } else {
        toast.success(data.message || "连接器已保存并激活");
      }
      setSetupLoading(false);
      // 状态统一刷新 + 若已激活则切到 connected（父组件关 Drawer 前先更新卡片状态）
      if (data.status !== "pending_approval" && connector.status !== "connected") {
        onToggle(connector.id, "connected");
      }
      queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });
    } catch (err: any) {
      setSetupLoading(false);
      setSetupError(err?.message || "凭据保存失败");
    }
  };

  // OAuth 一键授权：发起 → 跳转平台授权页 → 回调成功通知/轮询检测 connected
  // 2026-10-30：回调侧治理门禁 —— L3/L4 连接器授权成功后仅保存凭据并自动创建
  // 激活审批单（pendingApproval=true），不直接激活；此时不调 onToggle（避免
  // 触发激活门禁 403），提示等待审批。
  const handleOAuthSuccess = (opts?: { pendingApproval?: boolean }) => {
    setOauthLoading(false);
    queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });
    if (opts?.pendingApproval) {
      toast.info(`${connector.name} 授权成功，凭据已加密保存`, {
        description: "该连接器为高风险等级（L3/L4），已自动创建激活审批单，管理员批准后自动激活。",
        duration: 8000,
      });
      return;
    }
    toast.success(`${connector.name} 授权成功，连接器已激活`);
    if ((connector as Connector & { status?: string }).status !== "connected") {
      onToggle(connector.id, "connected");
    }
  };

  const handleOAuthConnect = async () => {
    setOauthLoading(true);
    setOauthError(null);
    // 2026-10-07 修复弹窗拦截：必须在用户点击的同步调用栈内先开窗占位
    // （await fetch 会消耗 user activation，之后再 window.open 会被浏览器
    // 拦截），拿到 authorizeUrl 后再导航。占位窗失败（真被拦截）时提示。
    const popup = window.open(
      "about:blank",
      `connector-oauth-${connector.id}`,
      "width=520,height=680",
    );
    try {
      const res = await fetch(`/api/connectors/${connector.id}/oauth/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json();
      if (!res.ok) {
        popup?.close();
        setOauthError(data?.message || data?.error || "发起授权失败");
        return;
      }
      // 2026-10-07 修复：successResponse 返回 { success, data } 包装，
      // 此前直接取 data.authorizeUrl（undefined）→ 弹窗导航到字面量
      // /undefined → ORRIX 404。兼容直返与包装两种形状。
      const authorizeUrl: string | undefined =
        data?.data?.authorizeUrl ?? data?.authorizeUrl;
      if (!authorizeUrl) {
        popup?.close();
        setOauthError(data?.message || data?.error || "发起授权失败：未获得授权链接");
        return;
      }
      // 注意：不可带 noopener——回调页需要 window.opener.postMessage 通知本页，
      // 且带 noopener 时 window.open 恒返回 null（此前的"拦截"误报根因之一）。
      // 占位窗为同源 about:blank → 导航到同源授权回调，opener 链路安全。
      if (!popup || popup.closed) {
        setOauthError("浏览器拦截了弹窗，请允许弹窗后重试");
        return;
      }
      // 服务端实际使用的 redirect_uri（可能被 *_REDIRECT_URI 覆盖，以响应为准），
      // 用于授权中断时给出「去登记哪条地址」的自愈指引。
      const startRedirectUri: string | undefined =
        data?.data?.redirectUri ?? data?.redirectUri;
      // 2026-11-10：自愈指引从 Zoho 专用泛化到全平台 —— 此前 Slack 等平台报
      // 「redirect_uri did not match any configured URIs」时，弹窗关闭后只显示
      // 通用文案，用户无从得知要登记哪条地址（同类死路已多次复现）。
      // 平台登记位置与 Config 页面板共用同一张表，新增平台无需再改 JSX。
      const consoleHint =
        OAUTH_CALLBACK_CONSOLE_HINTS[connector.registryType ?? ""] ??
        `${connector.name} 开发者后台的回调地址（Redirect URL）`;
      const redirectHint = startRedirectUri
        ? `请在 ${consoleHint} 中登记 ${startRedirectUri} 后重试`
        : null;
      popup.location.href = authorizeUrl;
      // 监听 OAuth 回调成功通知（同源 postMessage）
      const onMessage = (e: MessageEvent) => {
        if (e.data?.__connectorOAuth && e.data.connectorId === connector.id) {
          window.removeEventListener("message", onMessage);
          window.clearInterval(timer);
          handleOAuthSuccess({ pendingApproval: Boolean(e.data.pendingApproval) });
        }
      };
      window.addEventListener("message", onMessage);
      // 兜底轮询：弹窗因故未发通知时，2s 轮询一次连接器列表，最长 120s
      let attempts = 0;
      const timer = window.setInterval(async () => {
        attempts += 1;
        // 2026-10-12：弹窗被用户关闭（典型场景：Zoho 报「无效的重定向URL」后
        // 无路可走）→ 末次核验状态后给出可行动指引，不再静默转圈 120s。
        if (popup.closed) {
          window.clearInterval(timer);
          window.removeEventListener("message", onMessage);
          const list = await apiClient.getBrainConnectors().catch(() => null);
          const found = list?.connectors?.find(
            (c: any) => c.id === connector.id,
          ) as { status?: string } | undefined;
          if (found?.status === "connected") {
            handleOAuthSuccess();
          } else {
            setOauthLoading(false);
            setOauthError(
              redirectHint
                ? `授权未完成（平台侧可能提示「重定向 URL 不匹配 / 无效的重定向URL」）：${redirectHint}。须与授权时传递的地址逐字一致（含协议与路径）；同一 Client 从本地与生产等多个入口授权时，每个入口都要各登记一条。`
                : "授权窗口已关闭。若已完成授权，高风险连接器（L3/L4）需管理员审批后激活（可在审批中心查看进度）；否则请重试授权",
            );
          }
          return;
        }
        if (attempts > 60) {
          window.clearInterval(timer);
          window.removeEventListener("message", onMessage);
          setOauthLoading(false);
          return;
        }
        try {
          const list = await apiClient.getBrainConnectors().catch(() => null);
          const found = list?.connectors?.find(
            (c: any) => c.id === connector.id,
          ) as { status?: string } | undefined;
          if (found?.status === "connected") {
            window.clearInterval(timer);
            window.removeEventListener("message", onMessage);
            handleOAuthSuccess();
          }
        } catch {
          // 忽略单次轮询失败
        }
      }, 2000);
    } catch (err: any) {
      setOauthLoading(false);
      setOauthError(err?.message || "发起授权失败");
    }
  };

  /**
   * 凭据输入项（必填 / 可选共用）。
   * 用「渲染函数」而非内联组件：内联组件每次父级渲染都会重新挂载，导致输入焦点丢失。
   */
  const renderCredentialField = (v: {
    key: string;
    label: string;
    required: boolean;
    placeholder?: string;
    envConfigured?: boolean;
  }) => {
    const friendlyLabel = v.label && v.label !== v.key ? v.label : v.key;
    return (
      <div key={v.key} className="space-y-1">
        <label className="text-foreground flex flex-wrap items-center gap-1.5 text-xs font-medium">
          <span>{friendlyLabel}</span>
          {v.required ? (
            <span className="bg-danger/10 text-danger rounded px-1.5 py-0.5 text-[9px] font-semibold">
              必填
            </span>
          ) : (
            <span className="bg-accent text-foreground/70 rounded px-1.5 py-0.5 text-[9px] font-semibold">
              可选
            </span>
          )}
          {envFallbackSupported && v.envConfigured && (
            <span className="bg-success/10 text-success rounded px-1.5 py-0.5 text-[9px] font-semibold">
              服务器已配置
            </span>
          )}
        </label>
        {friendlyLabel !== v.key && (
          <p className="text-hint font-mono text-[10px]">{v.key}</p>
        )}
        <div className="relative">
          <input
            type={showCred[v.key] ? "text" : "password"}
            value={creds[v.key] || ""}
            onChange={(e) =>
              setCreds((p) => ({ ...p, [v.key]: e.target.value }))
            }
            placeholder={
              envFallbackSupported && v.envConfigured
                ? "已检测到服务器环境变量，可留空"
                : v.placeholder || `填写 ${v.key}`
            }
            autoComplete="new-password"
            className="bg-sidebar border-border text-foreground placeholder:text-hint w-full rounded-lg border px-3 py-2 pr-9 text-xs outline-none focus:border-brand/50"
          />
          <button
            type="button"
            onClick={() =>
              setShowCred((p) => ({ ...p, [v.key]: !p[v.key] }))
            }
            className="text-hint hover:text-foreground absolute right-2 top-1/2 -translate-y-1/2 p-1 transition-colors cursor-pointer"
            aria-label="切换可见性"
          >
            {showCred[v.key] ? (
              <EyeOff className="size-3.5" />
            ) : (
              <Eye className="size-3.5" />
            )}
          </button>
        </div>
      </div>
    );
  };

  const { data: usageData } = useQuery({
    queryKey: ["connector-usage", connector.id],
    queryFn: () => apiClient.getConnectorUsage(connector.id),
    enabled: activeTab === "logs" || activeTab === "overview",
    refetchInterval: 30_000,
  });

  // 回执数据
  const { data: receiptsData } = useQuery({
    queryKey: ["connector-receipts", connector.id],
    queryFn: () => apiClient.getConnectorReceipts(connector.id),
    enabled: activeTab === "receipts" || activeTab === "overview",
    refetchInterval: 30_000,
  });
  const receipts: ActionReceipt[] = (receiptsData?.receipts || []) as ActionReceipt[];

  // 租约数据
  const { data: leaseData, refetch: refetchLease } = useQuery({
    queryKey: ["connector-lease", connector.id],
    queryFn: () => apiClient.getConnectorLease(connector.id),
    enabled: activeTab === "harness" || activeTab === "overview",
    refetchInterval: 30_000,
  });
  const activeLease: ConnectorLease | null = (leaseData?.lease || null) as ConnectorLease | null;

  // 租约历史
  const { data: leaseHistoryData } = useQuery({
    queryKey: ["connector-lease-history", connector.id],
    queryFn: () => apiClient.getConnectorLeaseHistory(connector.id, 5),
    enabled: activeTab === "harness",
  });
  const leaseHistory: ConnectorLease[] = (leaseHistoryData?.leases || []) as ConnectorLease[];

  const queryClient = useQueryClient();

  // 申请租约 mutation
  const acquireLeaseMut = useMutation({
    mutationFn: (params: { scope?: string[]; maxRiskLevel?: string; ttlMinutes?: number; confirm?: boolean }) =>
      apiClient.acquireConnectorLease(connector.id, params),
    onSuccess: () => {
      toast.success("租约申请成功");
      queryClient.invalidateQueries({ queryKey: ["connector-lease", connector.id] });
      queryClient.invalidateQueries({ queryKey: ["connector-lease-history", connector.id] });
    },
    onError: (err: any) => {
      toast.error(err?.message || "租约申请失败");
    },
  });

  // 吊销租约 mutation
  const revokeLeaseMut = useMutation({
    mutationFn: (leaseId?: string) => apiClient.revokeConnectorLease(connector.id, leaseId),
    onSuccess: () => {
      toast.success("租约已吊销");
      queryClient.invalidateQueries({ queryKey: ["connector-lease", connector.id] });
      queryClient.invalidateQueries({ queryKey: ["connector-lease-history", connector.id] });
      refetchLease();
    },
    onError: (err: any) => {
      toast.error(err?.message || "吊销租约失败");
    },
  });

  // R-01 修复（2026-07-19）：§8.2 边界 — Drawer.Bindings 数据源切换为富化字段
  //   旧实现：useQuery(["brain-connectors-agents"]) + apiClient.getAgents() → GET /api/agents
  //           违反 §8.2「/brain 子页面必须通过 api/brain/* 管道获取」
  //   新实现：富化时由 /api/brain/connectors 一并返回 linkedAgents，前端直接读
  const linkedAgents: Array<{ id: string; name: string; role: string }> = useMemo(() => {
    return connector.linkedAgents ?? [];
  }, [connector]);

  const healthLabel: Record<ConnectorHealth | "unknown", string> = {
    active: "健康",
    degraded: "降级",
    disabled: "已禁用",
    error: "异常",
    unknown: "未知",
  };
  const healthColorClass = (h?: ConnectorHealth) => {
    if (h === "active") return "bg-success";
    if (h === "degraded") return "bg-warning";
    if (h === "disabled") return "bg-muted-foreground";
    if (h === "error") return "bg-danger";
    return "bg-muted-foreground";
  };

  const autoLevel = connector.requiredAutomationLevel || "L1";
  const isHighRisk = autoLevel === "L3" || autoLevel === "L4";
  const successRate = connector.successRate;
  const failureRate = connector.failureRate;

  // 真实化（§5.8 P2）：自检耗时记录 + 失败聚合提示
  const runSelfCheck = async () => {
    const items: ConnectorSelfCheck[] = [
      { label: "凭证有效性", key: "credential", status: "running" },
      { label: "网络可达性", key: "network", status: "pending" },
      { label: "模板完整性", key: "template", status: "pending" },
      { label: "回执正确性", key: "receipt", status: "pending" },
      { label: "权限校验", key: "permission", status: "pending" },
    ];
    setCheckStatus(items);
    setChecking(true);
    setCheckLatencyMs(null);
    const t0 = Date.now();
    try {
      const res = await apiClient.selfCheckConnector(connector.id);
      setCheckLatencyMs(Date.now() - t0);
      if (res && res.checks) {
        setCheckStatus(res.checks as ConnectorSelfCheck[]);
      } else {
        setCheckStatus(items.map((it) => ({ ...it, status: "pass" as const })));
      }
    } catch {
      setCheckLatencyMs(Date.now() - t0);
      setCheckStatus(
        items.map((it) => ({ ...it, status: "fail" as const, detail: "检测超时" })),
      );
    }
    setChecking(false);
  };

  const TABS = [
    { key: "overview", label: "概览" },
    { key: "receipts", label: "回执" },
    { key: "config", label: "配置" },
    { key: "bindings", label: "绑定" },
    { key: "logs", label: "日志" },
    { key: "harness", label: "Harness" },
  ];

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/50" onClick={onClose} />
      <div className="bg-sidebar border-border fixed right-0 top-0 z-50 flex h-full w-[520px] flex-col border-l shadow-lg animate-in slide-in-from-right duration-200">
        {/* Header */}
        <div className="border-border flex items-start justify-between border-b p-5 shrink-0">
          <div className="flex items-center gap-3">
            <ConnectorIcon name={connector.name} emoji={connector.iconEmoji || "🔌"} />
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-foreground text-base font-semibold">
                  {connector.name}
                </h2>
                <span
                  className={cn(
                    "size-2.5 rounded-full",
                    healthColorClass(connector.health),
                  )}
                />
                {isHighRisk && (
                  <span className="bg-danger/10 text-danger inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold">
                    <ShieldAlert className="size-2.5" />
                    需审批
                  </span>
                )}
              </div>
              <p className="text-hint text-xs">
                {CATEGORY_LABEL[connector.category] || connector.category} ·{" "}
                {connector.source === "builtin"
                  ? "系统内置"
                  : connector.source === "industry-pack"
                    ? "行业包"
                    : "自定义"}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground hover:bg-accent rounded-lg p-1.5 transition-colors"
          >
            <X className="size-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="border-border flex border-b shrink-0">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key as typeof activeTab)}
              className={cn(
                "flex-1 py-2.5 text-xs font-semibold transition-colors border-b-2 -mb-px",
                activeTab === tab.key
                  ? "border-brand text-brand"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.key === "receipts" && (
                <ReceiptText className="size-3 inline mr-1 -mt-px" />
              )}
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* OVERVIEW */}
          {activeTab === "overview" && (
            <>
              {/* 健康指标网格 */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-card rounded-lg border border-border p-3">
                  <p className="text-hint text-xs mb-1">状态</p>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 text-xs font-semibold",
                      connector.status === "connected"
                        ? "text-success"
                        : connector.status === "error"
                          ? "text-danger"
                          : "text-muted-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        connector.status === "connected"
                          ? "bg-success"
                          : connector.status === "error"
                            ? "bg-danger animate-pulse"
                            : "bg-muted-foreground",
                      )}
                    />
                    {connector.status === "connected"
                      ? "已连接"
                      : connector.status === "available"
                        ? "可用"
                        : connector.status === "error"
                          ? "异常"
                          : connector.status}
                  </span>
                </div>
                <div className="bg-card rounded-lg border border-border p-3">
                  <p className="text-hint text-xs mb-1">健康</p>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 text-xs font-semibold",
                      connector.health === "active"
                        ? "text-success"
                        : connector.health === "degraded"
                          ? "text-warning"
                          : connector.health === "error"
                            ? "text-danger"
                            : "text-muted-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        healthColorClass(connector.health),
                      )}
                    />
                    {healthLabel[connector.health || "unknown"] || "未知"}
                  </span>
                </div>

                {/* 成功率 */}
                <div className="bg-card rounded-lg border border-border p-3">
                  <p className="text-hint text-xs mb-1">成功率 · 全部历史</p>
                  <span
                    className={cn(
                      "text-xs font-bold",
                      successRate != null
                        ? successRate >= 95
                          ? "text-success"
                          : successRate >= 80
                            ? "text-warning"
                            : "text-danger"
                        : "text-hint",
                    )}
                  >
                    {successRate != null ? `${successRate}%` : "—"}
                  </span>
                </div>

                {/* 失败率 */}
                <div className="bg-card rounded-lg border border-border p-3">
                  <p className="text-hint text-xs mb-1">失败率 · 全部历史</p>
                  <span
                    className={cn(
                      "text-xs font-bold",
                      failureRate != null && failureRate > 0
                        ? "text-danger"
                        : "text-success",
                    )}
                  >
                    {failureRate != null
                      ? `${failureRate}%`
                      : connector.totalCalls != null && connector.totalCalls > 0
                        ? "0%"
                        : "—"}
                  </span>
                </div>

                <div className="bg-card rounded-lg border border-border p-3">
                  <p className="text-hint text-xs mb-1">总调用 · 全部历史</p>
                  <p className="text-foreground text-xs font-bold">
                    {connector.totalCalls ?? "—"}
                  </p>
                </div>
                <div className="bg-card rounded-lg border border-border p-3">
                  <p className="text-hint text-xs mb-1">上次回执</p>
                  <p className="text-foreground text-xs font-medium">
                    {connector.lastReceiptAt
                      ? formatRelativeTime(connector.lastReceiptAt)
                      : "—"}
                  </p>
                </div>

                <div className="bg-card rounded-lg border border-border p-3">
                  <p className="text-hint text-xs mb-1">版本</p>
                  <p className="text-foreground text-xs font-medium">
                    {connector.version || "—"}
                  </p>
                </div>
                <div className="bg-card rounded-lg border border-border p-3">
                  <p className="text-hint text-xs mb-1">数据授权</p>
                  <p
                    className={cn(
                      "text-xs font-semibold",
                      connector.authScope === "readwrite"
                        ? "text-brand"
                        : "text-muted-foreground",
                    )}
                  >
                    {connector.authScope === "readwrite" ? "双向读写" : "仅读取"}
                  </p>
                </div>
              </div>

              {/* 治理 / 高级信息 —— 默认收起，普通用户默认不接触治理参数 */}
              <CollapsibleSection
                title="治理 / 高级信息"
                badge={
                  <span className="bg-accent text-foreground/70 rounded-full px-2 py-0.5 text-[10px] font-semibold">
                    管理员
                  </span>
                }
              >
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="bg-card rounded-lg border border-border p-3">
                      <p className="text-hint text-xs mb-1">自动化等级</p>
                      <span
                        className={cn(
                          "text-xs font-semibold",
                          isHighRisk ? "text-danger" : "text-success",
                        )}
                      >
                        {autoLevel}
                        {isHighRisk && " ⚠"}
                      </span>
                    </div>
                    <div className="bg-card rounded-lg border border-border p-3">
                      <p className="text-hint text-xs mb-1">租用状态</p>
                      <span
                        className={cn(
                          "text-xs font-semibold",
                          connector.leaseStatus === "active"
                            ? "text-success"
                            : connector.leaseStatus === "expired"
                              ? "text-warning"
                              : connector.leaseStatus === "revoked"
                                ? "text-danger"
                                : "text-hint",
                        )}
                      >
                        {connector.leaseStatus === "active"
                          ? "已授权"
                          : connector.leaseStatus === "expired"
                            ? "已过期"
                            : connector.leaseStatus === "revoked"
                              ? "已撤销"
                              : "未租用"}
                      </span>
                      {activeLease && (
                        <p className="text-hint text-[10px] mt-1">
                          过期: {formatDate(activeLease.expiresAt)} · 作用域: {activeLease.scope?.join(", ") || "—"}
                        </p>
                      )}
                    </div>
                    <div className="bg-card rounded-lg border border-border p-3">
                      <p className="text-hint text-xs mb-1">当前策略版本</p>
                      {connector.policySnapshotVersion ? (
                        <PolicySnapshotVersion version={connector.policySnapshotVersion} className="text-[10px]" />
                      ) : (
                        <span className="text-hint text-[10px]">尚未配置策略快照</span>
                      )}
                    </div>
                    <div className="bg-card rounded-lg border border-border p-3">
                      <p className="text-hint text-xs mb-1">最近审计追踪</p>
                      {connector.auditTraceId ? (
                        <AuditTraceId traceId={connector.auditTraceId} className="text-[10px]" />
                      ) : (
                        <span className="text-hint text-[10px]">暂无审计记录</span>
                      )}
                    </div>
                  </div>

                  {/* C.11.2: 统一证据字段汇总（AGENTS.md §8.1） */}
                  <div className="bg-card rounded-lg border border-border p-4">
                    <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide mb-3">
                      治理证据汇总
                    </h3>
                    <EvidenceBadges
                      fields={{
                        automationLevel: connector.requiredAutomationLevel,
                        leaseStatus: connector.leaseStatus,
                        runtimeHealth: connector.health,
                        auditTraceId: connector.auditTraceId,
                      }}
                    />
                  </div>
                </div>
              </CollapsibleSection>

              {/* 用量快照（24h） */}
              <div className="bg-card rounded-lg border border-border p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                    用量快照（24h）
                  </h3>
                  <span className="text-hint text-[10px]">最近 24 小时窗口</span>
                </div>
                {usageData ? (
                  <div className="grid grid-cols-3 gap-4 text-center">
                    <div>
                      <p className="text-foreground text-lg font-bold">
                        {usageData.totalCalls24h}
                      </p>
                      <p className="text-hint text-xs">调用次数</p>
                    </div>
                    <div>
                      <p
                        className={cn(
                          "text-lg font-bold",
                          usageData.successRate24h >= 95
                            ? "text-success"
                            : usageData.successRate24h >= 80
                              ? "text-warning"
                              : "text-danger",
                        )}
                      >
                        {usageData.successRate24h}%
                      </p>
                      <p className="text-hint text-xs">成功率</p>
                    </div>
                    <div>
                      <p className="text-foreground text-lg font-bold">
                        {usageData.avgLatencyMs24h}ms
                      </p>
                      <p className="text-hint text-xs">平均延迟</p>
                    </div>
                  </div>
                ) : (
                  <div className="text-hint text-xs">加载中…</div>
                )}
              </div>

              {/* 最近回执摘要 */}
              {receipts.length > 0 && (
                <div className="bg-card rounded-lg border border-border p-4">
                  <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide mb-3">
                    最近回执（{receipts.length}）
                  </h3>
                  <div className="space-y-2">
                    {receipts.slice(0, 5).map((r) => (
                      <button
                        key={r.receiptId}
                        type="button"
                        onClick={() =>
                          copyToClipboard(
                            r.receiptHash || r.receiptId,
                            "回执 Hash",
                          )
                        }
                        className="flex items-center justify-between py-1 w-full text-left hover:bg-brand/5 rounded px-1 -ml-1 transition-colors cursor-pointer group"
                        title="点击复制回执 Hash"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={cn(
                              "size-1.5 rounded-full shrink-0",
                              r.outcome === "success"
                                ? "bg-success"
                                : "bg-danger",
                            )}
                          />
                          <code className="text-hint text-[10px] truncate group-hover:text-brand transition-colors">
                            {r.receiptHash?.slice(0, 8) || r.receiptId}
                          </code>
                          <Copy className="size-2.5 text-hint opacity-0 group-hover:opacity-50 shrink-0" />
                        </div>
                        <span className="text-hint text-[10px] shrink-0">
                          {formatRelativeTime(r.executedAt)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {usageData?.lastTestResult && (
                <div className="bg-card rounded-lg border border-border p-4">
                  <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide mb-3">
                    最近测试结果
                  </h3>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          "size-2 rounded-full",
                          usageData.lastTestResult.success
                            ? "bg-success"
                            : "bg-danger",
                        )}
                      />
                      <span
                        className={cn(
                          "text-sm font-medium",
                          usageData.lastTestResult.success
                            ? "text-success"
                            : "text-danger",
                        )}
                      >
                        {usageData.lastTestResult.success ? "通过" : "失败"}
                      </span>
                    </div>
                    <span className="text-hint text-xs">
                      {usageData.lastTestResult.latencyMs}ms ·{" "}
                      {formatDate(usageData.lastTestResult.timestamp)}
                    </span>
                  </div>
                  {usageData.lastTestResult.error && (
                    <p className="text-danger text-xs mt-2">
                      {usageData.lastTestResult.error}
                    </p>
                  )}
                </div>
              )}
              {usageData?.lastError && (
                <div className="bg-danger/5 rounded-lg border border-danger/20 p-4">
                  <h3 className="text-danger text-xs font-semibold uppercase tracking-wide mb-2">
                    最近错误
                  </h3>
                  <p className="text-danger/80 text-sm">
                    {usageData.lastError.message}
                  </p>
                  <p className="text-hint text-xs mt-1">
                    {formatDate(usageData.lastError.timestamp)}
                  </p>
                </div>
              )}
              {usageData?.lastSuccessAt && (
                <div className="text-hint text-xs">
                  最后成功时间：{formatDate(usageData.lastSuccessAt)}
                </div>
              )}

              {/* 发布前自检 —— 折进治理/高级信息 */}
              <CollapsibleSection
                title="发布前自检"
                badge={
                  <span className="bg-accent text-foreground/70 rounded-full px-2 py-0.5 text-[10px] font-semibold">
                    治理
                  </span>
                }
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                      逐项校验
                    </h3>
                    {checkLatencyMs != null && !checking && (
                      <span className="text-hint text-[10px]">耗时 {checkLatencyMs}ms</span>
                    )}
                  </div>
                  <button
                    onClick={runSelfCheck}
                    disabled={checking}
                    className="bg-brand text-brand-foreground rounded-lg px-3 py-1 text-xs font-medium hover:bg-brand/80 disabled:opacity-50 transition-colors"
                  >
                    {checking
                      ? "检测中…"
                      : checkStatus.length > 0
                        ? "重新检测"
                        : "开始检测"}
                  </button>
                </div>
                {checkStatus.length > 0 ? (
                  <div className="space-y-1.5">
                    {checkStatus.map((item) => (
                      <div
                        key={item.key}
                        className="py-1.5 px-2 rounded-lg hover:bg-accent/30"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-foreground text-xs">
                            {item.label}
                          </span>
                          <span
                            className={cn(
                              "text-xs font-semibold",
                              item.status === "pass"
                                ? "text-success"
                                : item.status === "fail"
                                  ? "text-danger"
                                  : item.status === "skip"
                                    ? "text-hint"
                                    : item.status === "running"
                                      ? "text-brand animate-pulse"
                                      : "text-hint",
                            )}
                          >
                            {item.status === "pass"
                              ? "✓ 通过"
                              : item.status === "fail"
                                ? "✗ 失败"
                                : item.status === "skip"
                                  ? "－ 跳过"
                                  : item.status === "running"
                                    ? "检测中"
                                    : "待检测"}
                          </span>
                        </div>
                        {item.detail && (
                          <p
                            className={cn(
                              "text-[10px] mt-0.5 leading-4",
                              item.status === "fail" ? "text-danger" : "text-hint",
                            )}
                          >
                            {item.detail}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-hint text-xs">
                    点击上方按钮开始逐项校验凭证、网络、模板、回执、权限
                  </p>
                )}
              </CollapsibleSection>
            </>
          )}

          {/* RECEIPTS — 回执列表 */}
          {activeTab === "receipts" && (
            <div className="space-y-4">
              <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                执行回执（最近 10 条）
              </h3>
              {receipts.length > 0 ? (
                <div className="space-y-2">
                  {receipts.map((r) => (
                    <div
                      key={r.receiptId}
                      className="bg-card rounded-lg border border-border p-4"
                    >
                      {/* 顶部行：状态 + hash（可复制） */}
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              "size-2 rounded-full",
                              r.outcome === "success"
                                ? "bg-success"
                                : "bg-danger",
                            )}
                          />
                          <span
                            className={cn(
                              "text-xs font-semibold",
                              r.outcome === "success"
                                ? "text-success"
                                : "text-danger",
                            )}
                          >
                            {r.outcome === "success" ? "成功" : "失败"}
                          </span>
                          {r.retryable && (
                            <span className="bg-warning/10 text-warning rounded-full px-1.5 py-0.5 text-[9px] font-medium">
                              <RotateCcw className="size-2.5 inline mr-0.5" />
                              可重试
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            copyToClipboard(
                              r.receiptHash || r.receiptId,
                              "回执 Hash",
                            );
                          }}
                          className="text-hint hover:text-brand hover:bg-brand/5 inline-flex items-center gap-1 text-[10px] font-mono rounded px-1.5 py-0.5 transition-colors cursor-pointer"
                          title="点击复制完整 Hash"
                        >
                          {r.receiptHash?.slice(0, 8) || r.receiptId.slice(0, 8)}
                          <Copy className="size-2.5 opacity-50" />
                        </button>
                      </div>

                      {/* 中间行：taskId + workflowRunId（可点击复制） */}
                      <div className="grid grid-cols-2 gap-2 mb-2 text-[10px]">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            copyToClipboard(r.taskId, "taskId");
                          }}
                          className="text-left hover:bg-brand/5 rounded px-1 -ml-1 transition-colors cursor-pointer group"
                          title="点击复制完整 taskId"
                        >
                          <span className="text-hint">taskId: </span>
                          <code className="text-muted-foreground font-mono group-hover:text-brand transition-colors">
                            {r.taskId.slice(0, 12)}…
                          </code>
                          <Copy className="size-2.5 text-hint opacity-0 group-hover:opacity-50 inline ml-0.5 -mt-px" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            copyToClipboard(r.workflowRunId, "workflowRunId");
                          }}
                          className="text-left hover:bg-brand/5 rounded px-1 -ml-1 transition-colors cursor-pointer group"
                          title="点击复制完整 workflowRunId"
                        >
                          <span className="text-hint">workflowRunId: </span>
                          <code className="text-muted-foreground font-mono group-hover:text-brand transition-colors">
                            {r.workflowRunId.slice(0, 12)}…
                          </code>
                          <Copy className="size-2.5 text-hint opacity-0 group-hover:opacity-50 inline ml-0.5 -mt-px" />
                        </button>
                      </div>

                      {/* 失败原因 */}
                      {r.outcome === "failure" && (
                        <div className="bg-danger/5 border border-danger/20 rounded-lg p-2.5 mb-2">
                          <p className="text-danger text-xs font-medium">
                            {r.failureReason || r.errorCode || "执行失败（无详细信息）"}
                          </p>
                        </div>
                      )}

                      {/* 底部行：时间 + 耗时 */}
                      <div className="flex items-center justify-between text-[10px]">
                        <span className="text-hint">
                          {formatDate(r.executedAt)}
                        </span>
                        <span className="text-hint">
                          {r.durationMs != null ? `${r.durationMs}ms` : ""}
                          {r.compensationStrategy
                            ? ` · 补偿: ${r.compensationStrategy}`
                            : ""}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={FileCheck}
                  title="暂无回执"
                  description="此连接器尚无执行回执记录，执行操作后将自动生成"
                />
              )}
            </div>
          )}

          {/* CONFIG */}
          {activeTab === "config" && (
            <>
              {/* 第零步（OAuth2 连接器）：一键授权，免手动填 token */}
              {isOAuth2 && (
                <div className="bg-card rounded-lg border border-border p-4 mt-3 space-y-3">
                  <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                    一键授权
                  </h3>
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    点击下方按钮跳转到 {connector.name} 授权页，授权完成后自动写入加密凭证并激活连接器，无需手动复制粘贴
                    Token。
                  </p>
                  <button
                    type="button"
                    onClick={handleOAuthConnect}
                    disabled={oauthLoading}
                    className="bg-brand text-brand-foreground hover:bg-brand/80 inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-50"
                  >
                    {oauthLoading ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        跳转授权中…
                      </>
                    ) : (
                      <>
                        <GitBranch className="size-4" />
                        {connector.name} 一键授权
                      </>
                    )}
                  </button>
                  {oauthError && (
                    <p className="text-danger text-xs">{oauthError}</p>
                  )}
                  <p className="text-hint text-[10px]">
                    已连接后仍可重新授权刷新凭证；也可使用下方手动填写 Token 的方式（降级方案）。
                  </p>
                </div>
              )}

              {/* OAuth 回调地址展示（2026-10-05 修复「不给我 callback url」）：
                  所有 OAuth2 连接器均展示（含未接入一键授权通道的自定义连接器） */}
              {isOAuth2Kind && <OAuthCallbackPanel connector={connector} />}

              {/* 第一步：去官方授权 / 拿 API（真实官网 URL），或直接看文档 */}
              <ConnectorCredentialPanel connector={connector as Connector & { applyUrl?: string | null; docsUrl?: string | null; applyHint?: string | null; envVars?: Array<{ key: string; label: string; required: boolean; placeholder?: string }>; registryType?: string | null; credentialKind?: string | null }} />

              {/* 无凭据兜底：既无官网授权入口也无环境变量时，说明可直接连接
                  （OAuth2 类连接器除外 —— 它们必须走授权/凭据，直接连接只会产生空壳假状态） */}
              {formEnvVars.length === 0 && !applyUrl && !isOAuth2Kind && (
                <div className="bg-card rounded-lg border border-border p-4 mt-3 space-y-3">
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    此连接器为开放接口，无需官网授权、无需填写凭据，
                    点击下方按钮即可直接连接使用。
                  </p>
                  <button
                    type="button"
                    onClick={handleSaveAndConnect}
                    disabled={setupLoading}
                    className="bg-brand text-brand-foreground hover:bg-brand/80 inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-50"
                  >
                    {setupLoading ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        连接中…
                      </>
                    ) : (
                      <>
                        <Link2 className="size-4" />
                        直接连接
                      </>
                    )}
                  </button>
                  {setupError && (
                    <p className="text-danger text-xs">{setupError}</p>
                  )}
                </div>
              )}

              {/* OAuth2 自定义连接器（无模板 config、无凭据字段）：
                  引导走模板重建，拒绝「直接连接」产生空凭据假状态（2026-10-05） */}
              {formEnvVars.length === 0 && !applyUrl && isOAuth2Kind && (
                <div className="bg-warning/5 border-warning/30 rounded-lg border p-4 mt-3 space-y-2">
                  <p className="text-warning text-xs font-semibold leading-relaxed">
                    此自定义连接器未绑定预设授权通道
                  </p>
                  <p className="text-muted-foreground text-xs leading-relaxed">
                    OAuth2 类连接器需要 Client 凭据与回调地址才能真实接入，「直接连接」不会产生可用能力。
                    建议删除后点右上角「新建 → 从模板创建」选择对应平台模板（如 Zoho CRM / Zoho Mail），
                    模板会自动带上凭据表单与一键授权通道；上方回调地址仍可先行在平台后台登记。
                  </p>
                </div>
              )}

              {/* 第二步：直接在此填写凭据并「保存并连接」—— 真实配置，无需绕到设置中心
                  2026-11-10 简化：必填项置顶、可选项折叠；服务器已配置的环境变量可零输入激活；
                  WhatsApp 保存时真实校验 Token 并自动发现号码/WABA。 */}
              {formEnvVars.length > 0 && (
                <div className="bg-card rounded-lg border border-border p-4 mt-3 space-y-3">
                  <div>
                    <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                      填写凭据
                    </h3>
                    <p className="text-muted-foreground mt-1 text-[11px] leading-relaxed">
                      {isWhatsApp
                        ? "只需 1 个长期 Token：保存时会立即校验，并自动发现电话号码 ID / WABA ID。"
                        : requiredVars.length === 1
                          ? "只需填写 1 项凭据即可连接。"
                          : `共 ${requiredVars.length} 项必填凭据。`}
                    </p>
                  </div>

                  {serverEnvReady && (
                    <div className="bg-success/5 border-success/20 rounded-lg border p-3">
                      <p className="text-success text-[11px] font-semibold">
                        已检测到服务器环境变量：{requiredVars.map((v) => v.key).join("、")}
                      </p>
                      <p className="text-muted-foreground mt-1 text-[11px] leading-relaxed">
                        无需重复粘贴，直接点下方按钮即可完成连接。
                      </p>
                    </div>
                  )}

                  {requiredVars.map(renderCredentialField)}

                  {optionalVars.length > 0 && (
                    <div className="border-border/60 border-t pt-2">
                      <button
                        type="button"
                        onClick={() => setShowAdvancedCreds((v) => !v)}
                        className="text-muted-foreground hover:text-foreground flex w-full items-center gap-1.5 py-1 text-left text-[11px] font-medium transition-colors cursor-pointer"
                      >
                        <ChevronDown
                          className={cn(
                            "size-3.5 transition-transform",
                            showAdvancedCreds && "rotate-180",
                          )}
                        />
                        高级选项（{optionalVars.length} 项可选，留空由系统自动发现）
                      </button>
                      {showAdvancedCreds && (
                        <div className="mt-3 space-y-3">
                          {optionalVars.map(renderCredentialField)}
                        </div>
                      )}
                    </div>
                  )}

                  {isWhatsApp && (
                    <p className="text-hint text-[10px] leading-relaxed">
                      个人号扫码登录由部署侧网关完成，本页不提供扫码；此连接器用于 WhatsApp
                      Business 官方通道。
                    </p>
                  )}

                  {setupError && (
                    <p className="text-danger text-xs">{setupError}</p>
                  )}

                  <button
                    type="button"
                    onClick={handleSaveAndConnect}
                    disabled={setupLoading || needsManualCredential}
                    className="bg-brand text-brand-foreground hover:bg-brand/80 inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold transition-colors disabled:opacity-50"
                  >
                    {setupLoading ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        验证并保存中…
                      </>
                    ) : (
                      <>
                        <Link2 className="size-4" />
                        {serverEnvReady && !creds[requiredVars[0]?.key ?? ""]
                          ? "使用服务器凭据一键连接"
                          : isWhatsApp
                            ? "保存并验证连接"
                            : "保存并连接"}
                      </>
                    )}
                  </button>
                  <p className="text-hint text-[10px]">
                    {isWhatsApp
                      ? "保存时会真实调用 Meta Graph API 校验 Token；校验通过才写入并激活，错误会当场提示原因。"
                      : "将凭据填好后点「保存并连接」，系统会真实写入并激活该连接器；"}
                    {connector.requiredAutomationLevel === "L3" || connector.requiredAutomationLevel === "L4"
                      ? "高风险连接器需管理员审批通过后自动激活。"
                      : "无需再跳转其它页面。"}
                  </p>
                </div>
              )}

              {/* 第三步：连接器信息（只读元数据，非关键步骤） */}
              <div className="bg-card rounded-lg border border-border p-4 mt-3 space-y-3">
                <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                  连接器信息
                </h3>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    描述
                  </label>
                  <p className="text-muted-foreground text-sm">
                    {connector.description || "无描述"}
                  </p>
                </div>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    权限范围
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {connector.permissions.map((perm) => (
                      <span
                        key={perm}
                        className="bg-accent text-muted-foreground rounded-md px-2.5 py-1 text-xs"
                      >
                        {perm}
                      </span>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    连接器 ID
                  </label>
                  <code className="text-hint text-xs bg-accent rounded px-2 py-1 select-all">
                    {connector.id}
                  </code>
                </div>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    行业包
                  </label>
                  <p className="text-muted-foreground text-sm">
                    {connector.packId || "无关联"}
                  </p>
                </div>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    最后同步
                  </label>
                  <p className="text-muted-foreground text-sm flex items-center gap-1.5">
                    <Clock className="size-3" />
                    {formatDate(connector.lastSync)}
                  </p>
                </div>
              </div>
            </>
          )}

          {/* BINDINGS */}
          {activeTab === "bindings" && (
            <div className="space-y-4">
              <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                关联智能体
              </h3>
              {linkedAgents.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {linkedAgents.map((agent) => (
                    <span
                      key={agent.id}
                      className="bg-brand/10 text-brand rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer hover:bg-brand/20"
                      onClick={() => {
                        onClose();
                        router.push("/brain/agents");
                      }}
                    >
                      {agent.name} · {agent.role}
                    </span>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={Plug}
                  title="无关联智能体"
                  description="此连接器暂未绑定任何智能体"
                />
              )}
            </div>
          )}

          {/* LOGS */}
          {activeTab === "logs" && (
            <div className="space-y-3">
              <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                最近事件（20 条）
              </h3>
              {usageData?.recentEvents && usageData.recentEvents.length > 0 ? (
                <div className="space-y-2">
                  {usageData.recentEvents.map((evt) => (
                    <div
                      key={evt.id}
                      className="bg-card rounded-lg border border-border p-3"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-foreground text-xs font-medium">
                          {evt.action}
                        </span>
                        <span
                          className={cn(
                            "text-xs font-semibold",
                            evt.status === "success"
                              ? "text-success"
                              : evt.status === "failed"
                                ? "text-danger"
                                : "text-warning",
                          )}
                        >
                          {evt.status}
                        </span>
                      </div>
                      <p className="text-muted-foreground text-xs mt-1">
                        {evt.detail}
                      </p>
                      <div className="flex items-center justify-between mt-2">
                        <span className="text-hint text-xs">
                          {formatDate(evt.timestamp)}
                        </span>
                        {evt.latencyMs != null && (
                          <span className="text-hint text-xs">
                            {evt.latencyMs}ms
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={Clock}
                  title="暂无日志"
                  description="连接器暂无执行记录"
                />
              )}
            </div>
          )}

          {/* HARNESS — 更新为真实治理信息 */}
          {activeTab === "harness" && (
            <div className="space-y-4">
              <h3 className="text-foreground text-xs font-semibold uppercase tracking-wide">
                Harness 治理信息
              </h3>
              <div className="bg-card rounded-lg border border-border p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-foreground text-sm">自动化等级</span>
                  <span
                    className={cn(
                      "text-xs font-semibold px-2 py-0.5 rounded-full",
                      isHighRisk
                        ? "bg-danger/10 text-danger"
                        : "bg-success/10 text-success",
                    )}
                  >
                    {AUTOMATION_LABEL[autoLevel] || autoLevel}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-foreground text-sm">调用门槛</span>
                  <span className="text-xs text-muted-foreground">
                    {isHighRisk
                      ? "需要 leaseToken + 审批通过方可调用"
                      : "L1/L2 任务可直接调用"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-foreground text-sm">租用状态</span>
                  <span
                    className={cn(
                      "text-xs font-semibold px-2 py-0.5 rounded-full",
                      connector.leaseStatus === "active"
                        ? "bg-success/10 text-success"
                        : connector.leaseStatus === "expired"
                          ? "bg-warning/10 text-warning"
                          : "bg-accent text-muted-foreground",
                    )}
                  >
                    {connector.leaseStatus === "active"
                      ? "活跃"
                      : connector.leaseStatus === "expired"
                        ? "已过期"
                        : connector.leaseStatus === "revoked"
                          ? "已撤销"
                          : "未租用"}
                  </span>
                </div>
                {/* 真实租约详情（当有活跃租约时展示） */}
                {activeLease && (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-foreground text-sm">租约 ID</span>
                      <span className="text-xs text-muted-foreground font-mono">
                        {activeLease.leaseId.slice(0, 16)}…
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-foreground text-sm">过期时间</span>
                      <span className="text-xs text-muted-foreground">
                        {formatDate(activeLease.expiresAt)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-foreground text-sm">作用域</span>
                      <span className="text-xs text-muted-foreground">
                        {activeLease.scope?.join(", ") || "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-foreground text-sm">最大风险等级</span>
                      <span className="text-xs font-semibold">{activeLease.maxRiskLevel}</span>
                    </div>
                  </>
                )}
                {/* 租约历史（最近 5 条） */}
                {leaseHistory.length > 0 && (
                  <div className="border-t border-border pt-3 mt-2">
                    <span className="text-foreground text-xs font-semibold">租约历史</span>
                    <div className="mt-2 space-y-1.5 max-h-32 overflow-y-auto">
                      {leaseHistory.map((l) => (
                        <div key={l.leaseId} className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground font-mono">{l.leaseId.slice(0, 12)}…</span>
                          <span className={cn(
                            "px-1.5 py-0.5 rounded-full font-semibold",
                            l.status === "active" ? "bg-success/10 text-success" :
                            l.status === "expired" ? "bg-warning/10 text-warning" :
                            "bg-danger/10 text-danger"
                          )}>
                            {l.status === "active" ? "活跃" : l.status === "expired" ? "已过期" : "已撤销"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-foreground text-sm">内置保护</span>
                  <span className="text-xs font-semibold">
                    {connector.source === "builtin"
                      ? "系统内置（可删除，依赖智能体时不可删）"
                      : "— 无限制"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-foreground text-sm">绑定智能体数</span>
                  <span className="text-xs font-semibold">
                    {linkedAgents.length} 个
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-foreground text-sm">风险等级</span>
                  <span
                    className={cn(
                      "text-xs font-semibold",
                      isHighRisk ? "text-danger" : "text-success",
                    )}
                  >
                    {isHighRisk
                      ? "高 — 写操作/外发，需审批"
                      : "低 — 读操作为主"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-foreground text-sm">最后心跳</span>
                  <span className="text-xs text-muted-foreground">
                    {connector.lastHeartbeatAt
                      ? formatDate(connector.lastHeartbeatAt)
                      : "—"}
                  </span>
                </div>
              </div>

              {/* §UI.5：跳转该连接器的审计日志 */}
              <button
                onClick={() => {
                  onClose();
                  router.push(`/settings/audit?targetType=Connector&targetId=${encodeURIComponent(connector.id)}`);
                }}
                className="bg-accent hover:bg-accent/80 text-foreground inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2 text-xs font-medium transition-colors"
              >
                <ReceiptText className="size-3.5" />
                查看该连接器的完整审计记录
              </button>

              {/* 租约操作按钮 */}
              <div className="space-y-2">
                {!activeLease || activeLease.status !== "active" ? (
                  <button
                    onClick={() => {
                      const scope = isHighRisk ? ["read"] : ["read", "send"];
                      const maxRiskLevel = isHighRisk ? "medium" : "low";
                      // confirm 基于 scope 是否含写操作（与 API hasWriteScope 一致），而非 isHighRisk
                      const hasWrite = scope.some((s) =>
                        ["write", "send", "create", "modify", "delete"].includes(s.toLowerCase()),
                      );
                      acquireLeaseMut.mutate({
                        scope,
                        maxRiskLevel,
                        ttlMinutes: 60,
                        confirm: hasWrite,
                      });
                    }}
                    disabled={acquireLeaseMut.isPending}
                    className="bg-brand text-brand-foreground hover:bg-brand/80 inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium transition-colors disabled:opacity-50"
                  >
                    <ShieldAlert className="size-4" />
                    {acquireLeaseMut.isPending ? "申请中…" : isHighRisk ? "申请租约（需审批）" : "申请租约"}
                  </button>
                ) : (
                  <button
                    onClick={() => {
                      if (confirm("确认吊销当前活跃租约？此操作将立即终止连接器访问权限。")) {
                        revokeLeaseMut.mutate(activeLease.leaseId);
                      }
                    }}
                    disabled={revokeLeaseMut.isPending}
                    className="border-danger text-danger hover:bg-danger/10 inline-flex w-full items-center justify-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-colors disabled:opacity-50"
                  >
                    <XCircle className="size-4" />
                    {revokeLeaseMut.isPending ? "吊销中…" : "吊销租约"}
                  </button>
                )}
                {acquireLeaseMut.isError && (
                  <p className="text-danger text-xs text-center">
                    {String(acquireLeaseMut.error)}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bottom actions */}
        <div className="border-border border-t p-5 space-y-3 shrink-0">
          {connector.status === "connected" ? (
            <button
              onClick={() => onToggle(connector.id, "available")}
              className="border-danger text-danger hover:bg-danger/10 inline-flex w-full items-center justify-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-colors"
            >
              <Link2Off className="size-4" />
              断开连接
            </button>
          ) : isHighRisk ? (
            <button
              onClick={goToCredentialStep}
              className="bg-warning/10 text-warning border-warning/30 hover:bg-warning/20 inline-flex w-full items-center justify-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-colors"
            >
              <ShieldAlert className="size-4" />
              {applyUrl ? "去官网授权并填写凭据（需审批）" : "去填写凭据并发起审批"}
            </button>
          ) : (
            <button
              onClick={goToCredentialStep}
              className="bg-brand text-brand-foreground hover:bg-brand/80 inline-flex w-full items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-semibold transition-colors"
            >
              <Link2 className="size-4" />
              {applyUrl ? "去官网授权并填写凭据" : "去填写凭据并连接"}
            </button>
          )}
          {canDelete && (
            <button
              onClick={() => onDelete(connector.id)}
              disabled={isDeleting}
              className="border-border text-muted-foreground hover:border-danger hover:text-danger hover:bg-danger/5 inline-flex w-full items-center justify-center gap-2 rounded-lg border px-4 py-2.5 text-sm font-medium transition-colors disabled:opacity-50"
            >
              <Trash2 className="size-4" />
              {isDeleting ? "删除中…" : "删除连接器"}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

/** 从模板创建的可选项（GET /api/brain/connectors templates 字段） */
interface ConnectorTemplateOption {
  id: string;
  name: string;
  category: ConnectorCategory;
  iconEmoji: string;
  description: string;
  registryType: string | null;
  credentialKind: string;
  requiredAutomationLevel: "L1" | "L2" | "L3" | "L4";
}

/** 新建连接器弹窗 */
function CreateConnectorModal({
  onClose,
  onCreated,
  templates,
}: {
  onClose: () => void;
  // R-02/R-03 修复（2026-07-19）：onCreated 回调携带完整结果，由父组件决定后续动作
  //   - L1/L2：自动打开 Drawer.Config 引导（R-03）
  //   - L3/L4：跳转审批中心（R-02）
  onCreated: (result: {
    connector: Connector;
    approvalCheckpointId?: string;
    automationLevel: "L1" | "L2" | "L3" | "L4";
  }) => void;
  // 2026-10-05：从模板创建（REAL_CONNECTORS 目录；修复裸新建 config 为空的死胡同）
  templates: ConnectorTemplateOption[];
}) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<ConnectorCategory>("email");
  const [description, setDescription] = useState("");
  const [iconEmoji, setIconEmoji] = useState("🔌");
  const [source] = useState<"custom" | "industry-pack">("custom");
  const [submitting, setSubmitting] = useState(false);
  // 2026-10-05：模板选择 —— 选中后按模板写入完整 config（registryType/envVars/applyUrl），
  // 自动化等级以模板为准（Zoho CRM / Zoho Mail 为 L3，创建后自动发起审批）
  const [templateId, setTemplateId] = useState<string>("");
  const selectedTemplate = templates.find((t) => t.id === templateId);
  // R-02 修复（2026-07-19）：新建连接器时显式声明自动化等级
  //   - L1/L2：直接创建，无需审批
  //   - L3/L4：后端自动创建 ApprovalCheckpoint，前端跳转审批中心
  const [automationLevel, setAutomationLevel] = useState<
    "L1" | "L2" | "L3" | "L4"
  >("L1");

  // 模板路径下等级由模板决定，展示与审批判断都用模板值
  const effectiveLevel = selectedTemplate
    ? selectedTemplate.requiredAutomationLevel
    : automationLevel;
  const isHighRisk = effectiveLevel === "L3" || effectiveLevel === "L4";

  /** 选择模板：自动回填名称/分类/描述/图标（用户仍可修改） */
  const handleTemplateChange = (nextId: string) => {
    setTemplateId(nextId);
    const t = templates.find((x) => x.id === nextId);
    if (t) {
      setName(t.name);
      setCategory(t.category);
      setDescription(t.description);
      setIconEmoji(t.iconEmoji);
    }
  };

  const handleSubmit = async () => {
    if (!name.trim() || !category) {
      toast.error("请填写名称和分类");
      return;
    }
    setSubmitting(true);
    try {
      const result = await apiClient.createConnector({
        name: name.trim(),
        category,
        description: description.trim(),
        iconEmoji: iconEmoji || "🔌",
        source,
        requiredAutomationLevel: effectiveLevel,
        templateId: templateId || undefined,
      });
      const connector = result.connector as Connector;
      if (result.approvalCheckpointId) {
        toast.success(
          `${effectiveLevel} 连接器已创建，已发起审批（请在审批中心放行后激活）`,
        );
        onCreated({
          connector,
          approvalCheckpointId: result.approvalCheckpointId,
          automationLevel: effectiveLevel,
        });
      } else {
        toast.success("连接器创建成功");
        onCreated({ connector, automationLevel: effectiveLevel });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/50" onClick={onClose} />
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
        <div className="bg-card border-border w-full max-w-md rounded-lg border shadow-lg pointer-events-auto animate-in zoom-in-95 duration-150">
          <div className="border-border flex items-center justify-between border-b px-5 py-4">
            <h2 className="text-foreground text-base font-semibold">
              新建连接器
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="text-muted-foreground hover:text-foreground hover:bg-accent rounded-lg p-1.5 transition-colors"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="space-y-4 p-5">
            <div className="bg-accent/50 border-border flex items-start gap-2 rounded-lg border px-3 py-2">
              <Plug className="text-hint mt-0.5 size-3.5 shrink-0" />
              <p className="text-hint text-[11px] leading-relaxed">
                连接器 = 授权接入的外部数据源（区别于给 Agent 装技能的「插件」）。
                推荐从模板创建（自带凭据表单与 OAuth 授权通道）；创建后需前往官网授权并填写凭据才能激活。
              </p>
            </div>
            <div>
              <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                从模板创建
                <span className="text-hint ml-1 font-normal">（推荐）</span>
              </label>
              <select
                value={templateId}
                onChange={(e) => handleTemplateChange(e.target.value)}
                className="bg-sidebar border-border text-foreground w-full rounded-md border px-3 py-2 text-sm outline-none focus:border-brand/50"
              >
                <option value="">自定义（空白连接器）</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.iconEmoji} {t.name} · {CATEGORY_LABEL[t.category] || t.category}
                    {t.requiredAutomationLevel === "L3" || t.requiredAutomationLevel === "L4"
                      ? " · 需审批"
                      : ""}
                  </option>
                ))}
              </select>
              {selectedTemplate && (
                <p className="text-hint mt-1.5 text-[11px] leading-relaxed">
                  模板将自动配置凭据表单{selectedTemplate.credentialKind === "oauth2" ? "与 OAuth 一键授权通道" : ""}
                  ，名称 / 分类 / 描述可修改，自动化等级以模板为准（{selectedTemplate.requiredAutomationLevel}）。
                </p>
              )}
            </div>
            <div>
              <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                名称
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：企业微信、Salesforce"
                className="bg-sidebar border-border text-foreground placeholder:text-hint w-full rounded-md border px-3 py-2 text-sm outline-none focus:border-brand/50"
              />
            </div>
            {selectedTemplate ? (
              /* 模板路径（2026-10-30 简化）：分类/描述/图标/等级全部由模板自动配置，
                 用户只改名称 —— 减少无效表单，创建后直接进凭据配置 */
              <div className="bg-accent/40 border-border/60 space-y-1.5 rounded-lg border px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="bg-card border-border text-foreground rounded border px-1.5 py-0.5 font-medium">
                    {selectedTemplate.iconEmoji} {selectedTemplate.name}
                  </span>
                  <span className="bg-card border-border text-muted-foreground rounded border px-1.5 py-0.5">
                    {CATEGORY_LABEL[selectedTemplate.category] || selectedTemplate.category}
                  </span>
                  <span className="bg-card border-border text-muted-foreground rounded border px-1.5 py-0.5">
                    {selectedTemplate.credentialKind === "oauth2" ? "OAuth2 一键授权" : "凭据表单"}
                  </span>
                  <span className={cn(
                    "rounded border px-1.5 py-0.5",
                    isHighRisk
                      ? "border-danger/30 bg-danger/5 text-danger"
                      : "border-border bg-card text-muted-foreground",
                  )}>
                    {selectedTemplate.requiredAutomationLevel}
                  </span>
                </div>
                <p className="text-hint text-[11px] leading-relaxed">
                  分类、描述、图标与凭据表单由模板自动配置，名称可按需修改。
                </p>
              </div>
            ) : (
              /* 自定义路径：保留完整表单 */
              <>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    分类
                  </label>
                  <select
                    value={category}
                    onChange={(e) =>
                      setCategory(e.target.value as ConnectorCategory)
                    }
                    className="bg-sidebar border-border text-foreground w-full rounded-md border px-3 py-2 text-sm outline-none focus:border-brand/50"
                  >
                    {(Object.entries(CATEGORY_LABEL) as [string, string][])
                      .filter(([k]) => k !== "all")
                      .map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    描述
                  </label>
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="简要描述此连接器的用途…"
                    rows={3}
                    className="bg-sidebar border-border text-foreground placeholder:text-hint w-full rounded-md border px-3 py-2 text-sm outline-none focus:border-brand/50 resize-none"
                  />
                </div>
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    图标 Emoji
                  </label>
                  <input
                    type="text"
                    value={iconEmoji}
                    onChange={(e) => setIconEmoji(e.target.value)}
                    className="bg-sidebar border-border text-foreground w-full rounded-md border px-3 py-2 text-sm outline-none focus:border-brand/50"
                  />
                </div>
                {/* R-02 修复（2026-07-19）：风险等级选择 + L3/L4 自动创建 ApprovalCheckpoint */}
                <div>
                  <label className="text-foreground mb-1 block text-xs font-semibold uppercase tracking-wide">
                    自动化等级
                    <span className="text-hint ml-1 font-normal">
                      （决定是否需审批激活）
                    </span>
                  </label>
                  <select
                    value={effectiveLevel}
                    onChange={(e) =>
                      setAutomationLevel(
                        e.target.value as "L1" | "L2" | "L3" | "L4",
                      )
                    }
                    className={cn(
                      "bg-sidebar border text-foreground w-full rounded-md border px-3 py-2 text-sm outline-none focus:border-brand/50 disabled:opacity-60",
                      isHighRisk
                        ? "border-danger/50"
                        : "border-border",
                    )}
                  >
                    {(Object.entries(AUTOMATION_LABEL) as [string, string][]).map(
                      ([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ),
                    )}
                  </select>
                </div>
              </>
            )}
            {isHighRisk && (
              <div className="bg-danger/5 border-danger/30 mt-2 flex items-start gap-2 rounded-lg border px-3 py-2">
                <ShieldAlert className="text-danger mt-0.5 size-3.5 shrink-0" />
                <p className="text-danger text-[11px] leading-relaxed">
                  <span className="font-semibold">
                    {effectiveLevel} 高风险连接器
                  </span>
                  ：创建后将自动发起审批工单，审批通过前连接器无法激活。
                  请在审批中心放行后，系统将自动跳转回此页并激活。
                </p>
              </div>
            )}
          </div>
          <div className="border-border flex items-center justify-end gap-2 border-t px-5 py-4">
            <button
              type="button"
              onClick={onClose}
              className="text-muted-foreground hover:text-foreground hover:bg-accent rounded-md px-4 py-2 text-sm font-medium transition-colors"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || !name.trim()}
              className="bg-brand text-brand-foreground hover:bg-brand/80 rounded-md px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {submitting
                ? "创建中…"
                : isHighRisk
                  ? "创建并发起审批"
                  : "创建"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

/** 智慧大脑 → 连接器 MCP 页 */
export default function ConnectorsPage() {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState<
    ConnectorCategory | "all"
  >("all");
  const [showConnected, setShowConnected] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  // 2026-10-17 审批流简化：L3 新建连接器后弹窗内就地审批（零跳转闭环）——
  // 批准 → 自动激活 → 直开凭据配置抽屉；拒绝 → 提示可删除重建
  const [inlineApproval, setInlineApproval] = useState<{
    checkpointId: string;
    connectorId: string;
    connectorName: string;
  } | null>(null);
  const [drawerConnector, setDrawerConnector] = useState<Connector | null>(
    null,
  );
  // R-03 修复（2026-07-19）：新建连接器后自动打开 Drawer.Config 引导
  //   - 默认 "overview"；创建成功时父组件置为 "config"，Drawer 读取后渲染对应 Tab
  //   - 关闭 Drawer 时重置回 "overview"，避免污染下次打开行为
  const [drawerInitialTab, setDrawerInitialTab] = useState<
    "overview" | "config" | "bindings" | "logs" | "harness" | "receipts"
  >("overview");

  const queryClient = useQueryClient();

  const { data: connectorsData } = useQuery({
    queryKey: ["brain-connectors"],
    queryFn: () => apiClient.getBrainConnectors(),
  });

  const connectors: Connector[] = (connectorsData?.connectors ||
    []) as Connector[];

  // 2026-10-05：模板目录（REAL_CONNECTORS 摘要，含被删除可重建的模板）
  const connectorTemplates: ConnectorTemplateOption[] = (
    connectorsData?.templates ?? []
  ) as ConnectorTemplateOption[];

  const toggleMutation = useMutation({
    mutationFn: async ({ id, status, approvalCheckpointId }: { id: string; status: string; approvalCheckpointId?: string }) => {
      // v3.44.10-dev：透传审批 checkpoint id 到 PATCH（高危 connector 激活门禁）
      return apiClient.toggleBrainConnector(id, status, approvalCheckpointId);
    },
    onMutate: async ({ id, status }) => {
      await queryClient.cancelQueries({ queryKey: ["brain-connectors"] });
      const previousData = queryClient.getQueryData(["brain-connectors"]);
      queryClient.setQueryData(["brain-connectors"], (old: any) => {
        if (!old || !old.connectors) return old;
        return {
          ...old,
          connectors: old.connectors.map((c: any) =>
            c.id === id ? { ...c, status } : c,
          ),
        };
      });
      return { previousData };
    },
    onError: (err, variables, context: any) => {
      if (context?.previousData) {
        queryClient.setQueryData(["brain-connectors"], context.previousData);
      }
      toast.error(err instanceof Error ? err.message : "状态更新失败");
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      try {
        return await apiClient.deleteConnector(id, false);
      } catch (err) {
        if (err instanceof ConfirmationRequiredError) {
          const confirmed = window.confirm(
            "确定要删除此连接器吗？此操作不可撤销。",
          );
          if (confirmed) {
            return await apiClient.deleteConnector(id, true);
          }
          throw new Error("已取消删除");
        }
        throw err;
      }
    },
    onSuccess: () => {
      toast.success("连接器已删除");
      queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });
      setDrawerConnector(null);
    },
    onError: (err) => {
      if (err instanceof Error && err.message !== "已取消删除") {
        toast.error(err.message);
      }
    },
  });

  // v3.44.10-dev 上线闭环：审批通过后回跳时携带 ?approved=...&connector=...
  // 解析后自动 PATCH 激活对应 connector → toast 提示 → 清参数
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const approvedCp = params.get("approved");
    const targetConnectorId = params.get("connector");
    if (!approvedCp || !targetConnectorId) return;
    if (connectors.length === 0) return; // 等列表加载
    if (!connectors.some((c) => c.id === targetConnectorId)) {
      // 参数错位，清掉即可
      window.history.replaceState({}, "", "/brain/connectors");
      return;
    }
    // 防重复触发：标记到 sessionStorage
    const autoKey = `brain-connector-auto:${targetConnectorId}:${approvedCp}`;
    if (sessionStorage.getItem(autoKey)) {
      window.history.replaceState({}, "", "/brain/connectors");
      return;
    }
    sessionStorage.setItem(autoKey, "1");
    toast.loading("正在自动激活连接器…");
    toggleMutation.mutate(
      { id: targetConnectorId, status: "connected", approvalCheckpointId: approvedCp },
      {
        onSettled: () => {
          window.history.replaceState({}, "", "/brain/connectors");
        },
        onSuccess: () => {
          toast.dismiss();
          toast.success("连接器已激活（审批通过 → 状态变更已闭环）");
          queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });
        },
        onError: (err) => {
          toast.dismiss();
          toast.error(`自动激活失败：${err instanceof Error ? err.message : "未知错误"}`);
          sessionStorage.removeItem(autoKey);
        },
      },
    );
  }, [connectors]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const decision = resolveConnectorDeepLink(
      window.location.search,
      connectors.map((c) => c.id),
    );
    if (
      !decision.openCreateModal &&
      !decision.drawerConnectorId &&
      !decision.shouldCleanupUrl
    ) {
      return;
    }
    queueMicrotask(() => {
      if (decision.openCreateModal) {
        setShowCreateModal(true);
      }
      if (decision.drawerConnectorId) {
        const target = connectors.find(
          (c) => c.id === decision.drawerConnectorId,
        );
        if (!target) return;
        setDrawerConnector(target);
        setDrawerInitialTab("config");
      }
      if (decision.shouldCleanupUrl) {
        window.history.replaceState({}, "", BRAIN_CONNECTORS_PATH);
      }
    });
  }, [connectors]);

  const handleToggle = (id: string, next: "connected" | "available") => {
    toggleMutation.mutate({ id, status: next });
    setDrawerConnector((prev) =>
      prev && prev.id === id ? { ...prev, status: next } : prev,
    );
  };

  const filtered = useMemo(() => {
    let list = [...connectors];

    if (activeCategory !== "all") {
      list = list.filter((c) => c.category === activeCategory);
    }

    if (showConnected) {
      list = list.filter((c) => c.status === "connected");
    }

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q),
      );
    }

    return list;
  }, [connectors, activeCategory, showConnected, search]);

  return (
    <PageTransition>
      <div className="w-full max-w-7xl mx-auto py-6 px-6 space-y-6">
        <PageHeader
          title="连接器"
          description="邮件、IM、CRM、ERP、文档与 API 的统一接入授权管理"
        />

        {/* 连接器 vs 插件 一句话引导 —— 消除用户混淆 */}
        <div className="bg-accent/50 border-border flex items-start gap-2 rounded-lg border px-4 py-3">
          <Plug className="text-brand mt-0.5 size-4 shrink-0" />
          <p className="text-muted-foreground text-xs leading-relaxed">
            <span className="text-foreground font-semibold">连接器</span>
            是先授权接入的外部数据源（需前往官网授权、填写凭据再激活）；
            <span className="text-foreground font-semibold">插件</span>
            是给 Agent 安装的技能。想用外部数据就配连接器，想给 Agent 加能力就装插件。
          </p>
        </div>

        {/* 顶部工具栏 */}
        <div className="flex items-center justify-between gap-4">
          <div className="relative flex-1 max-w-md">
            <Search className="text-hint pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索连接器…"
              autoComplete="off"
              className="bg-card border-border text-foreground placeholder:text-hint w-full rounded-md border py-2 pl-9 pr-4 text-sm outline-none transition-colors focus:border-brand/50"
            />
          </div>

          <div className="flex gap-1.5">
            {ALL_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory(cat)}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                  activeCategory === cat
                    ? "bg-brand/10 text-brand"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {CATEGORY_LABEL[cat]}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowConnected(!showConnected)}
            className={cn(
              "border-border inline-flex shrink-0 items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              showConnected
                ? "bg-success/10 text-success border-success/30"
                : "text-muted-foreground hover:bg-accent",
            )}
          >
            {showConnected ? "已连接" : "可用"}
          </button>

          <button
            type="button"
            onClick={() => router.push(buildSettingsConnectorsPath())}
            className="border-border text-muted-foreground hover:bg-accent hover:text-foreground inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
            title="前往 设置 → 连接器授权，管理连接开关与健康检查"
          >
            授权设置
          </button>

          {/* 2026-08-28：MCP Server 独立页（/brain/mcp）——
              连接器页提供「通过 MCP 接入」入口，打开独立的 MCP 管理页。
              2026-10-30：智慧大脑侧栏的 MCP 二级入口已移除，本按钮为唯一常规入口；
              仅支持 stdio 本地 Server（云端 SSE / Streamable HTTP 接入已停用） */}
          <button
            type="button"
            onClick={() => router.push("/brain/mcp")}
            className="border-border text-muted-foreground hover:bg-accent hover:text-foreground inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
            title="通过 MCP 协议接入本地工具 Server（stdio），注册后智能体对话可直接调用"
          >
            <Server className="size-3.5" />
            MCP 接入
          </button>

          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="bg-brand text-brand-foreground hover:bg-brand/80 inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
          >
            <Plus className="size-3.5" />
            新建
          </button>
        </div>

        {/* 卡片网格 */}
        {filtered.length === 0 ? (
          <EmptyState
            icon={Plug}
            title="未找到匹配的连接器"
            description="尝试调整分类筛选或输入其他搜索词"
          />
        ) : (
          <div className="grid grid-cols-3 gap-4">
            {filtered.map((connector) => (
              <div
                key={connector.id}
                onClick={() => {
                  setDrawerConnector(connector);
                  // 配置优先：未连接（待配置）的连接器点卡片先进「配置」Tab 解决授权，
                  // 连接成功后再点才看「概览」运行详情。
                  setDrawerInitialTab(
                    connector.status !== "connected" ? "config" : "overview",
                  );
                }}
                className="cursor-pointer"
              >
                <ConnectorCard
                  connector={connector}
                  onConnect={() => handleToggle(connector.id, "connected")}
                  onDisconnect={() => handleToggle(connector.id, "available")}
                  onStatusChange={handleToggle}
                />
              </div>
            ))}
          </div>
        )}

        {/* Drawer */}
        {drawerConnector && (
          <ConnectorDrawer
            connector={drawerConnector}
            initialTab={drawerInitialTab}
            onClose={() => {
              setDrawerConnector(null);
              setDrawerInitialTab("overview");
            }}
            onToggle={handleToggle}
            onDelete={(id) => deleteMutation.mutate(id)}
            isDeleting={deleteMutation.isPending}
            // 2026-08-27：放开 builtin/industry-pack 删除限制，所有连接器均可删（后端已同步放开）
            canDelete
          />
        )}

        {/* 新建弹窗 */}
        {showCreateModal && (
          <CreateConnectorModal
            onClose={() => setShowCreateModal(false)}
            templates={connectorTemplates}
            onCreated={async ({ connector, approvalCheckpointId, automationLevel }) => {
              setShowCreateModal(false);
              queryClient.invalidateQueries({
                queryKey: ["brain-connectors"],
              });

              if (approvalCheckpointId && automationLevel === "L3") {
                // 2026-10-17 审批流简化：L3 就地审批闭环 —— 不再整页跳审批中心，
                // 弹窗内直接批准（复用 decide 状态机 + 二次确认），批准后自动激活并
                // 打开凭据配置抽屉，全程零页面切换
                setInlineApproval({
                  checkpointId: approvalCheckpointId,
                  connectorId: connector.id,
                  connectorName: connector.name,
                });
                return;
              }
              if (approvalCheckpointId) {
                // L4：审批通道不放行（AGENTS.md §4.7），跳审批中心带回流参数处理上下文
                const url = `/approvals?checkpoint=${encodeURIComponent(
                  approvalCheckpointId,
                )}&returnTo=${encodeURIComponent("/brain/connectors")}`;
                router.push(url);
                return;
              }
              // R-03 修复（2026-07-19）：L1/L2 新建后自动打开 Drawer.Config 引导
              // 2026-10-05：POST 返回的是裸行（缺 envVars/applyUrl/registryType 等
              // config 派生字段），用富化后的最新数据开抽屉，否则凭据表单不渲染
              const list = await apiClient
                .getBrainConnectors()
                .catch(() => null);
              const enriched =
                (list?.connectors?.find(
                  (c: any) => c.id === connector.id,
                ) as Connector | undefined) ?? connector;
              setDrawerConnector(enriched);
              setDrawerInitialTab("config");
            }}
          />
        )}

        {/* L3 连接器就地审批弹层（2026-10-17 零跳转闭环） */}
        {inlineApproval && (
          <>
            <div className="fixed inset-0 z-50 bg-black/50" onClick={() => setInlineApproval(null)} />
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
              <div className="bg-card border-border w-full max-w-md rounded-lg border shadow-lg pointer-events-auto animate-in zoom-in-95 duration-150 p-5 space-y-4">
                <div>
                  <h2 className="text-foreground text-base font-semibold">
                    「{inlineApproval.connectorName}」待审批激活
                  </h2>
                  <p className="text-hint text-[11px] mt-1 leading-relaxed">
                    L3 连接器创建成功，批准后自动激活并进入凭据配置；拒绝可稍后删除重建。
                  </p>
                </div>
                <InlineApprovalCard
                  checkpointId={inlineApproval.checkpointId}
                  returnTo="/brain/connectors"
                  onDecided={async (decision) => {
                    if (decision === "rejected") {
                      toast.info("已拒绝激活", {
                        description: "连接器保留在列表中，可删除后重建或重新发起审批。",
                      });
                      setInlineApproval(null);
                      return;
                    }
                    // 批准 → 自动激活（与 ?approved= 回跳链路同一 PATCH）→ 直开配置抽屉
                    const { checkpointId, connectorId } = inlineApproval;
                    setInlineApproval(null);
                    toast.loading("审批通过，正在激活连接器…", { id: "activate-connector" });
                    try {
                      await apiClient.toggleBrainConnector(connectorId, "connected", checkpointId);
                      toast.success("连接器已激活（审批通过 → 状态变更已闭环）", { id: "activate-connector" });
                      queryClient.invalidateQueries({ queryKey: ["brain-connectors"] });
                      const list = await apiClient.getBrainConnectors().catch(() => null);
                      const enriched =
                        (list?.connectors?.find((c: any) => c.id === connectorId) as Connector | undefined) ?? null;
                      if (enriched) {
                        setDrawerConnector(enriched);
                        setDrawerInitialTab("config");
                      }
                    } catch (err) {
                      toast.error(err instanceof Error ? `激活失败：${err.message}` : "激活失败", { id: "activate-connector" });
                    }
                  }}
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setInlineApproval(null)}
                    className="rounded-md border border-border px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    稍后处理（审批中心可见）
                  </button>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </PageTransition>
  );
}
