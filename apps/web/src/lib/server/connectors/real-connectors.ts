/**
 * Real Connectors — 真实可接入 / 真实可申请的连接器目录（v3.44.10-dev）
 *
 * 三域归属：OpenClaw Execution Runtime（连接器元数据真相源）
 *
 * 设计目标：
 * - 零 mock：所有条目均有真实凭据来源 / 官方申请入口 / 文档链接
 * - 单一真相源：与 apps/web/src/lib/server/connectors/connector-schema.ts 的
 *   ConnectorType 注册表保持一致，避免并行实现
 * - 上线可交付：13 条条目覆盖「开箱即用 5 条」 + 「需先申请凭据 6 条」 + Zoho 2 条
 *
 * 上线前事实声明（v3.44.10-dev）：
 * - 旧的 mock-data.ts 中 20 条 fake connector 全部下线（conn-001~conn-010、
 *   conn-ft-001~conn-ft-010、conn-builtin-search 等均为展示标签，无真实执行路径）
 * - 真实注册到 CapabilityRegistry 的 connectorType 为 13 个：
 *   5 builtin（email/http/openclaw-gateway/github/openclaw-chat）
 *   + 6 OAuth/API Key（gmail/outlook/slack/notion/sendgrid/hubspot）+ 2 Zoho
 * - 6 个 OAuth/API Key 类 connector 当前通过 OpenClaw Gateway 6 通道路由，
 *   或由 http-connector 直接转发；本页提供「申请凭据入口」
 *
 * R-04 修复（2026-07-19）：为 OAuth/API Key 连接器分配 registryType
 *   并注册到 CapabilityRegistry，使其可在审批 / 租约 / Harness 链路中统一引用
 *
 * 2026-10-30 连接器大清理（与行业包/企业诊断罗盘对齐，稳定简单快速连通）：
 *   - 下线 conn-real-stripe：无业务调用链（billing/* 走 Invoice 表，不经连接器）、
 *     L4 极高风险（真实扣款）却无执行价值
 *   - 下线 conn-real-code-executor：执行器模块在 apps/web 内零调用方、无执行路由，
 *     spawnSync 任意代码属最高风险面；模块 code-executor-connector.ts 一并删除
 *   - slack / notion / hubspot 补齐 OAuth2 一键授权通道（2026-10-05 Zoho 模式）：
 *     Client ID/Secret 两字段 + 回调地址登记即可完成授权
 *
 * UIRR 决策（CLAUDE.md §16）：
 *   L1 Industry Pack 扩展 ❌ 行业包机制不能改写连接器元数据
 *   L2 Harness 治理对象 ❌ WorkflowTemplate 不能驱动连接器目录
 *   L3 OpenClaw 上游 ✅ connectorType 注册表已对齐
 *   L4 Hermes Agent 上游 ❌ 无内置连接器目录能力
 *   L5 既有 adapter ✅ connector-schema.ts 已存在
 *   结论：仅新增真相源文件，不重写既有 registry / schema
 *
 * @module apps/web
 */

import type { ConnectorCategory, ConnectorSource } from "@/types/connector"
import type { Prisma } from "@/generated/prisma-v3/client"

/** 凭据来源类型 */
export type CredentialKind = "env-vars" | "oauth2" | "public-api" | "none"

/** 凭据环境变量定义 */
export interface CredentialEnvVar {
  /** 环境变量 key（如 EMAIL_SMTP_HOST） */
  key: string
  /** 人类可读标签 */
  label: string
  /** 是否必填（true = 缺则 connector 无法使用） */
  required: boolean
  /** 占位提示（如 Gmail OAuth client secret） */
  placeholder?: string
}

/** 凭据来源描述 */
export interface CredentialSource {
  kind: CredentialKind
  envVars: CredentialEnvVar[]
  /** 官方申请入口 URL（OAuth 应用 / API Key 控制台） */
  applyUrl?: string
  /** 官方文档 URL */
  docsUrl: string
  /** 申请流程简述（中文，1-2 句） */
  applyHint: string
}

/** 真实可接入 / 可申请的连接器定义 */
export interface RealConnectorDef {
  /** 内部 DB 主键（snake_case，避免与历史 mock ID 冲突） */
  id: string
  /** 展示名 */
  name: string
  /** 图标 emoji */
  iconEmoji: string
  /** 描述（中文，1-2 句） */
  description: string
  /** 分类 */
  category: ConnectorCategory
  /** 来源：builtin = 系统内置；custom = 用户自建 */
  source: ConnectorSource
  /** 平台内部执行面（2026-11-01）：true = 底座自有 I/O 通道（Edge Chat/Gateway 等），
   *  非用户可配置的外部集成——不出现在连接器控制台与「从模板创建」列表，
   *  DB 行保留（chat-capability/channel-bridge 等运行时按 id/registryType 消费不受影响） */
  internal?: boolean
  /** 认证类型 */
  authType: "none" | "apikey" | "oauth2" | "basic" | "webhook-secret" | "smtp"
  /** 权限范围 */
  authScope: "readonly" | "readwrite"
  /** 所需自动化等级 */
  requiredAutomationLevel: "L1" | "L2" | "L3" | "L4"
  /** 权限列表 */
  permissions: string[]
  /** 凭据来源（关键：真实可申请的入口） */
  credentialSource: CredentialSource
  /**
   * 对应 connector-schema.ts 的 ConnectorType（如果已注册到 CapabilityRegistry）
   * undefined = 尚未实现执行器，但凭据来源已就绪
   *
   * R-04 修复（2026-07-19）：扩展 union 至 13 个类型
   *   原 6 builtin 类型 + 7 OAuth/API Key 类型
   */
  registryType?:
    // 5 builtin
    | "email"
    | "http"
    | "openclaw-gateway"
    | "github"
    | "openclaw-chat"
    // 6 OAuth/API Key（R-04）
    | "gmail"
    | "outlook"
    | "slack"
    | "notion"
    | "sendgrid"
    | "hubspot"
    // 2026-10-05 Zoho 接入（OAuth2 一键授权双通道）
    | "zoho-crm"
    | "zoho-mail"
  /**
   * 免认证 HTTP GET 探针端点（2xx 视为可达），供自检/健康路由 ping。
   * 省略 = 该连接器不适用 HTTP ping（如 SMTP 协议连接器），自检跳过该项。
   * 支持 ${ENV_VAR} 占位符（沿用 health 路由解析约定）。
   */
  healthCheckUrl?: string
  /** 关联行业包 ID（用于 industry-pack 过滤） */
  packId?: string
  /** 默认状态：available = 待配置 / connected = 已接入 */
  defaultStatus: "available" | "connected"
}

// =====================================================================
// 真实可立即接入的 5 条 connector（与 connector-schema.ts 的 5 个 builtin
// ConnectorType 对应；code-executor 已于 2026-10-30 下线 —— 无执行路由 + 最高风险面）
// =====================================================================

const EMAIL_SMTP: RealConnectorDef = {
  id: "conn-real-email-smtp",
  name: "Email (SMTP)",
  iconEmoji: "📧",
  description: "SMTP 邮件发送连接器，支持模板、附件、退订链接，凭证从环境变量注入。",
  category: "email",
  source: "builtin",
  authType: "smtp",
  authScope: "readwrite",
  requiredAutomationLevel: "L2",
  permissions: ["send", "templates", "attachments"],
  credentialSource: {
    kind: "env-vars",
    envVars: [
      { key: "EMAIL_SMTP_HOST", label: "SMTP 主机地址", required: true, placeholder: "smtp.gmail.com" },
      { key: "EMAIL_SMTP_PORT", label: "SMTP 端口", required: false, placeholder: "587" },
      { key: "EMAIL_USER", label: "发件邮箱", required: true, placeholder: "noreply@yourcompany.com" },
      { key: "EMAIL_PASS", label: "SMTP 密码 / App Password", required: true, placeholder: "xxxx xxxx xxxx xxxx" },
      { key: "EMAIL_SMTP_TLS", label: "启用 TLS（true/false）", required: false, placeholder: "true" },
    ],
    docsUrl: "https://nodemailer.com/smtp/",
    applyHint: "Gmail 需开启两步验证后生成 App Password；Outlook 使用账户密码或 OAuth；自建 SMTP 直接配置即可。",
  },
  registryType: "email",
  defaultStatus: "available",
}

const HTTP_WEBHOOK: RealConnectorDef = {
  id: "conn-real-http-webhook",
  name: "HTTP Webhook",
  iconEmoji: "🌐",
  description: "通用 HTTP/HTTPS POST 连接器（带 SSRF 内网防护），可用于回调、Webhook、自建 API。",
  category: "api",
  source: "builtin",
  authType: "none",
  authScope: "readwrite",
  requiredAutomationLevel: "L2",
  permissions: ["post", "webhook"],
  credentialSource: {
    kind: "env-vars",
    envVars: [],
    docsUrl: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Methods/POST",
    applyHint: "调用方在每次请求中传入目标 URL，无需预置凭据；目标地址禁止内网 IP（SSRF 防护）。",
  },
  registryType: "http",
  defaultStatus: "available",
}

const OPENCLAW_GATEWAY: RealConnectorDef = {
  id: "conn-real-openclaw-gateway",
  // 平台内部执行面：网关地址/密钥属部署级配置（OPENCLAW_GATEWAY_* env），非用户可配置集成
  internal: true,
  // 品牌治理：id/registryType 为技术标识保持不变；name/description/applyHint 为用户可见面，
  // 统一 ORRIX Edge 品牌（apps/web/src/lib/branding.ts），禁止出现上游品牌词
  name: "ORRIX Edge Gateway",
  iconEmoji: "🦾",
  description: "ORRIX Edge 网关 6 通道统一路由（email/whatsapp/wechat/dingtalk/sms/webhook）。",
  category: "api",
  source: "builtin",
  authType: "apikey",
  authScope: "readwrite",
  requiredAutomationLevel: "L3",
  permissions: ["send", "channel:email", "channel:whatsapp", "channel:wechat", "channel:dingtalk", "channel:sms", "channel:webhook"],
  credentialSource: {
    kind: "env-vars",
    envVars: [
      { key: "OPENCLAW_GATEWAY_BASE_URL", label: "Gateway Base URL", required: true, placeholder: "https://gateway.openclaw.dev" },
      { key: "OPENCLAW_GATEWAY_API_KEY", label: "Gateway API Key", required: true, placeholder: "gwk_xxxxxxxxxxxxx" },
      { key: "OPENCLAW_GATEWAY_TIMEOUT_MS", label: "请求超时（毫秒）", required: false, placeholder: "10000" },
    ],
    applyUrl: "",
    docsUrl: "",
    applyHint: "内置网关连接器：由平台统一配置 OPENCLAW_GATEWAY_* 环境变量后启用，6 个通道共享同一网关，无需单独申请。",
  },
  registryType: "openclaw-gateway",
  defaultStatus: "available",
}

const GITHUB: RealConnectorDef = {
  id: "conn-real-github",
  name: "GitHub",
  iconEmoji: "🐙",
  description: "GitHub 公开仓库 URL 抓取、Raw 文件下载、Issue/PR 读取。支持 OAuth App 一键授权（提升速率/访问私有仓库），也可降级为手动填 PAT。",
  category: "api",
  source: "builtin",
  authType: "oauth2",
  authScope: "readonly",
  requiredAutomationLevel: "L1",
  permissions: ["read:repo", "read:raw", "read:issues", "read:search"],
  credentialSource: {
    kind: "oauth2",
    envVars: [
      // 2026-10-31：补 Client ID/Secret 表单字段 —— #027 泛化遗漏收口；
      // required=false：服务端 env 已配置时无需填写，PAT 降级路径也不受影响
      { key: "GITHUB_CLIENT_ID", label: "GitHub OAuth App Client ID（一键授权用，可选）", required: false, placeholder: "Ov23lixxxxxxxxxxxxxxxx / Iv1.xxxxxxxxxxxxxxxx" },
      { key: "GITHUB_CLIENT_SECRET", label: "GitHub OAuth App Client Secret（一键授权用，可选）", required: false, placeholder: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
      { key: "GITHUB_TOKEN", label: "GitHub Personal Access Token（可选，降级方案）", required: false, placeholder: "ghp_xxxxxxxxxxxxx" },
    ],
    applyUrl: "https://github.com/settings/tokens",
    docsUrl: "https://docs.github.com/en/rest",
    applyHint: "在 GitHub OAuth App 的 Authorization callback URL 登记本页 Config 展示的统一回调地址（该地址对本平台所有 GitHub 连接器通用，新实例零登记）；填 Client ID/Secret 后点「GitHub 一键授权」；未配置 OAuth 时创建 Fine-grained PAT 填入下方字段。",
  },
  registryType: "github",
  defaultStatus: "available",
}

const OPENCLAW_CHAT: RealConnectorDef = {
  id: "conn-real-openclaw-chat",
  // 平台内部执行面：对话内 URL 抓取/搜索/深度研究/Cron 的底座自有通道，零用户凭据
  internal: true,
  name: "ORRIX Edge Chat Executor",
  iconEmoji: "💬",
  description: "Chat 外部 I/O 边界：URL 抓取 / DuckDuckGo 搜索 / 深度研究 / Cron 调度的统一执行入口。",
  category: "api",
  source: "builtin",
  authType: "none",
  authScope: "readonly",
  requiredAutomationLevel: "L2",
  permissions: ["web:fetch", "web:search", "research:deep", "cron:schedule"],
  credentialSource: {
    kind: "env-vars",
    envVars: [],
    docsUrl: "",
    applyHint: "通过 ORRIX Edge 网关调用；无需单独凭据，但需要先配置 OPENCLAW_GATEWAY_*。",
  },
  registryType: "openclaw-chat",
  defaultStatus: "available",
}

// =====================================================================
// 真实可申请的 6 条 connector（OAuth / API Key，凭据就绪后即可调用）
// 这些 connector 当前通过 OpenClaw Gateway 6 通道路由，或由 http-connector
// 直接转发；本页提供「申请官方凭据入口」与 OAuth2 一键授权
// =====================================================================

const GMAIL: RealConnectorDef = {
  id: "conn-real-gmail",
  name: "Gmail",
  iconEmoji: "📧",
  description: "Google Workspace 邮件连接器（Gmail API），支持收发、标签、附件。OAuth2 授权后通过 ORRIX Edge 网关通道发送。",
  category: "email",
  source: "custom",
  authType: "oauth2",
  authScope: "readwrite",
  requiredAutomationLevel: "L3",
  permissions: ["read", "send", "labels", "attachments"],
  credentialSource: {
    kind: "oauth2",
    envVars: [
      // 2026-11-01 纠偏：键名对齐代码读取名（GOOGLE_OAUTH_*，原 GMAIL_OAUTH_* 错位致 env 路径失效）；
      //   required=false（服务端 env 已配置时无需填写）；移除 Refresh Token 字段（回调自动写入加密区，
      //   原字段 required=true 构成「无 token 无法授权、授权才有 token」死循环）
      { key: "GOOGLE_OAUTH_CLIENT_ID", label: "Google OAuth Client ID（一键授权用，可选）", required: false, placeholder: "xxxxx.apps.googleusercontent.com" },
      { key: "GOOGLE_OAUTH_CLIENT_SECRET", label: "Google OAuth Client Secret（一键授权用，可选）", required: false, placeholder: "GOCSPX-xxxxxxxxxxxxx" },
    ],
    applyUrl: "https://console.cloud.google.com/apis/credentials",
    docsUrl: "https://developers.google.com/gmail/api/auth/about-auth",
    applyHint: "在 Google Cloud Console 创建 OAuth 2.0 Client，并在「已获授权的重定向 URI」登记本页 Config 展示的统一回调地址（该地址对本平台所有 Gmail 连接器通用，新实例零登记）；开启 Gmail API，授权范围包含 gmail.send + gmail.readonly。",
  },
  // R-04 修复（2026-07-19）：注册到 CapabilityRegistry，capabilityId=connector:gmail
  registryType: "gmail",
  defaultStatus: "available",
}

const OUTLOOK: RealConnectorDef = {
  id: "conn-real-outlook",
  name: "Microsoft Graph (Outlook)",
  iconEmoji: "📨",
  description: "Microsoft 365 邮件连接器（Graph API），支持 Outlook 收发、日历、联系人。OAuth2 授权。",
  category: "email",
  source: "custom",
  authType: "oauth2",
  authScope: "readwrite",
  requiredAutomationLevel: "L3",
  permissions: ["read", "send", "calendar", "contacts"],
  credentialSource: {
    kind: "oauth2",
    envVars: [
      // 2026-11-01 纠偏：键名对齐代码读取名（MS_AUTH_*，原 MS_GRAPH_* 错位）；TENANT_ID 缺省 common
      { key: "MS_AUTH_CLIENT_ID", label: "Azure AD Client ID（一键授权用，可选）", required: false, placeholder: "xxxxx-xxxx-xxxx" },
      { key: "MS_AUTH_CLIENT_SECRET", label: "Azure AD Client Secret（一键授权用，可选）", required: false, placeholder: "xxxxxxxxxxxxx" },
      { key: "MS_AUTH_TENANT_ID", label: "Azure AD Tenant ID（可选，缺省 common）", required: false, placeholder: "common 或具体租户 ID" },
    ],
    applyUrl: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
    docsUrl: "https://learn.microsoft.com/en-us/graph/auth-v2-user",
    applyHint: "在 Entra ID 注册应用，并在「身份验证 → 重定向 URI」登记本页 Config 展示的统一回调地址（该地址对本平台所有 Outlook 连接器通用，新实例零登记）；授予 Mail.Read/Mail.Send/Calendars.Read 委托权限，使用 authorization code 流程一键授权。",
  },
  // R-04 修复（2026-07-19）：注册到 CapabilityRegistry，capabilityId=connector:outlook
  registryType: "outlook",
  defaultStatus: "available",
}

const SLACK: RealConnectorDef = {
  id: "conn-real-slack",
  name: "Slack",
  iconEmoji: "💬",
  description: "Slack 团队协作连接器（Web API），支持频道消息、文件、回调。通过 ORRIX Edge 网关发送。",
  category: "im",
  source: "custom",
  authType: "oauth2",
  authScope: "readwrite",
  requiredAutomationLevel: "L3",
  permissions: ["read", "write", "files", "channels"],
  credentialSource: {
    kind: "oauth2",
    envVars: [
      { key: "SLACK_CLIENT_ID", label: "OAuth Client ID（一键授权用，Slack App Credentials 页）", required: true, placeholder: "1234567890.1234567890" },
      { key: "SLACK_CLIENT_SECRET", label: "OAuth Client Secret（一键授权用）", required: true, placeholder: "xxxxxxxxxxxxxxxxxxxxxxxx" },
      { key: "SLACK_BOT_TOKEN", label: "Bot OAuth Token（手动降级方案，xoxb- 开头）", required: false, placeholder: "xoxb-xxxxxxxxxxxxx" },
      { key: "SLACK_SIGNING_SECRET", label: "Signing Secret（手动降级方案，用于回调校验）", required: false, placeholder: "xxxxxxxxxxxxx" },
    ],
    applyUrl: "https://api.slack.com/apps",
    docsUrl: "https://api.slack.com/authentication/oauth-v2",
    applyHint: "在 Slack App → OAuth & Permissions 的 Redirect URLs 登记本页 Config 展示的统一回调地址（该地址对本平台所有 Slack 连接器通用，新实例零登记），并添加 Bot Token Scopes（chat:write / channels:read 等）；填 Client ID/Secret 后点「一键授权」即可自动完成，无需手动获取 Bot Token。",
  },
  // R-04 修复（2026-07-19）：注册到 CapabilityRegistry，capabilityId=connector:slack
  // 2026-10-30：接入 OAuth2 一键授权通道（slack provider，2026-10-05 Zoho 模式）
  registryType: "slack",
  // Slack 免认证探针（api.test 无需凭据，GET 返回 200 + ok:true）
  healthCheckUrl: "https://slack.com/api/api.test",
  defaultStatus: "available",
}

const NOTION: RealConnectorDef = {
  id: "conn-real-notion",
  name: "Notion",
  iconEmoji: "📝",
  description: "Notion 工作空间连接器（Notion API），支持页面、数据库、块操作。OAuth2 授权。",
  category: "document",
  source: "custom",
  authType: "oauth2",
  authScope: "readwrite",
  requiredAutomationLevel: "L2",
  permissions: ["read", "write", "databases", "pages"],
  credentialSource: {
    kind: "oauth2",
    envVars: [
      { key: "NOTION_CLIENT_ID", label: "OAuth Client ID（一键授权用，Integration 的 OAuth 域名+ID）", required: true, placeholder: "xxxxxxxxxxxxx" },
      { key: "NOTION_CLIENT_SECRET", label: "OAuth Client Secret（一键授权用）", required: true, placeholder: "secret_xxxxxxxxxxxxx" },
      { key: "NOTION_INTEGRATION_TOKEN", label: "Internal Integration Token（手动降级方案）", required: false, placeholder: "secret_xxxxxxxxxxxxx" },
    ],
    applyUrl: "https://www.notion.so/profile/integrations",
    docsUrl: "https://developers.notion.com/docs/authorization",
    applyHint: "在 Notion Integrations 创建公开集成（Integration 类型选 Public），在「Redirect URIs」登记本页 Config 展示的统一回调地址（该地址对本平台所有 Notion 连接器通用，新实例零登记），填 Client ID/Secret 后点「一键授权」即可；也可改用 Internal Integration Token 手动接入。",
  },
  // R-04 修复（2026-07-19）：注册到 CapabilityRegistry，capabilityId=connector:notion
  // 2026-10-30：接入 OAuth2 一键授权通道（notion provider，2026-10-05 Zoho 模式）
  registryType: "notion",
  // Notion 官方站点免认证探针（GET 200；Notion API 无免认证 ping 端点）
  healthCheckUrl: "https://www.notion.so/",
  defaultStatus: "available",
}

const SENDGRID: RealConnectorDef = {
  id: "conn-real-sendgrid",
  name: "SendGrid",
  iconEmoji: "✉️",
  description: "SendGrid 事务邮件 API 连接器（v3），支持模板、附件、营销活动。API Key 认证。",
  category: "email",
  source: "custom",
  authType: "apikey",
  authScope: "readwrite",
  requiredAutomationLevel: "L2",
  permissions: ["send", "templates", "marketing"],
  credentialSource: {
    kind: "env-vars",
    envVars: [
      { key: "SENDGRID_API_KEY", label: "SendGrid API Key", required: true, placeholder: "SG.xxxxxxxxxxxxx" },
    ],
    applyUrl: "https://app.sendgrid.com/settings/api_keys",
    docsUrl: "https://docs.sendgrid.com/api-reference/how-to-use-the-sendgrid-v3-api/authentication",
    applyHint: "在 SendGrid 控制台 → Settings → API Keys 创建 Full Access 或 Restricted Access Key。",
  },
  // R-04 修复（2026-07-19）：注册到 CapabilityRegistry，capabilityId=connector:sendgrid
  registryType: "sendgrid",
  defaultStatus: "available",
}

const HUBSPOT: RealConnectorDef = {
  id: "conn-real-hubspot",
  name: "HubSpot",
  iconEmoji: "🟠",
  description: "HubSpot CRM 连接器，支持联系人、交易、活动、邮件营销。OAuth2 或 Private App Token。",
  category: "crm",
  source: "custom",
  authType: "oauth2",
  authScope: "readwrite",
  requiredAutomationLevel: "L3",
  permissions: ["contacts", "deals", "tasks", "emails"],
  credentialSource: {
    kind: "oauth2",
    envVars: [
      { key: "HUBSPOT_CLIENT_ID", label: "OAuth Client ID（一键授权用，Public App 凭据）", required: true, placeholder: "xxxxxxxxxxxxx" },
      { key: "HUBSPOT_CLIENT_SECRET", label: "OAuth Client Secret（一键授权用）", required: true, placeholder: "xxxxxxxxxxxxx" },
      { key: "HUBSPOT_ACCESS_TOKEN", label: "Private App Access Token（手动降级方案）", required: false, placeholder: "pat-na1-xxxxxxxxxxxxx" },
    ],
    // 2026-08-27 修正：旧 API key 已于 2022-11 停用，官方现行入口是 Private Apps 创建页
    applyUrl: "https://app.hubspot.com/l/private-apps",
    docsUrl: "https://developers.hubspot.com/docs/api/overview",
    applyHint: "推荐一键授权：在 HubSpot 开发者账号创建 Public App（app.hubspot.com/develop-apps），登记本页 Config 展示的回调地址与 scopes，填 Client ID/Secret 后点「一键授权」；也可在 Private Apps 创建 Access Token 手动接入。",
  },
  // R-04 修复（2026-07-19）：注册到 CapabilityRegistry，capabilityId=connector:hubspot
  // 2026-10-30：接入 OAuth2 一键授权通道（hubspot provider，2026-10-05 Zoho 模式）
  registryType: "hubspot",
  // HubSpot 官方站点免认证探针（GET 200；API 需凭据，探针仅验证连通性）
  healthCheckUrl: "https://www.hubspot.com/",
  defaultStatus: "available",
}

// =====================================================================
// Zoho 接入（2026-10-05，用户反馈修复）
//
// 背景：Zoho 企业邮箱 / Zoho CRM 此前无法接入 —— 既无预置模板，也无 OAuth 通道，
// 且 UI 不展示回调地址，用户在 Zoho API Console 登记 Authorized Redirect URI 时
// 无从下手。以下两条模板 + zoho-oauth.ts provider + Config 页回调地址展示共同修复。
//
// Zoho Client 说明：
//   - 在 https://api-console.zoho.com 创建「Server-based Applications」Client
//   - Authorized Redirect URI 填 {origin}/api/connectors/{connectorId}/oauth/callback
//     （连接器 Config 页已提供一键复制）
//   - 一个 Client 同时服务 CRM 与 Mail（scope 授权时按次请求）
//   - 数据中心非 US 时需在服务端配 ZOHO_OAUTH_ACCOUNTS_URL（如 accounts.zoho.eu）
// =====================================================================

const ZOHO_CRM: RealConnectorDef = {
  id: "conn-real-zoho-crm",
  name: "Zoho CRM",
  iconEmoji: "🟣",
  description: "Zoho CRM 连接器，支持客户、联系人、交易与模块记录读写。OAuth2 一键授权，也可手动填 Client 凭据。",
  category: "crm",
  source: "custom",
  authType: "oauth2",
  authScope: "readwrite",
  requiredAutomationLevel: "L3",
  permissions: ["contacts", "deals", "modules", "search"],
  credentialSource: {
    kind: "oauth2",
    envVars: [
      { key: "ZOHO_CRM_CLIENT_ID", label: "Zoho Client ID（API Console 创建）", required: true, placeholder: "1000.XXXXXXXXXXXXXX" },
      { key: "ZOHO_CRM_CLIENT_SECRET", label: "Zoho Client Secret", required: true, placeholder: "xxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
      { key: "ZOHO_CRM_REFRESH_TOKEN", label: "Refresh Token（保存后点「跳转授权」自动获取，无需手填）", required: false, placeholder: "自动获取" },
      { key: "ZOHO_DC", label: "数据中心（CN=中国版 zoho.com.cn，COM=国际版 zoho.com；留空默认 CN）", required: false, placeholder: "CN" },
    ],
    applyUrl: "https://api-console.zoho.com/",
    docsUrl: "https://www.zoho.com/crm/developer/api/api-introduction/",
    applyHint: "Client 必须与数据中心同域创建：中国版在 api-console.zoho.com.cn、国际版在 api-console.zoho.com。填 Client ID/Secret + 数据中心后点「跳转授权」即可自动完成授权，无需手动获取 Refresh Token。",
  },
  registryType: "zoho-crm",
  // OAuth 账号服务器免认证探针（GET 跟随重定向 200）；CRM/Mail 共用同一 accounts 域
  healthCheckUrl: "https://accounts.zoho.com/oauth/v2/auth",
  defaultStatus: "available",
}

const ZOHO_MAIL: RealConnectorDef = {
  id: "conn-real-zoho-mail",
  name: "Zoho Mail（企业邮箱）",
  iconEmoji: "📮",
  description: "Zoho 企业邮箱连接器，支持邮件收发、文件夹与账户信息。OAuth2 一键授权，也可手动填 Client 凭据。",
  category: "email",
  source: "custom",
  authType: "oauth2",
  authScope: "readwrite",
  requiredAutomationLevel: "L3",
  permissions: ["read", "send", "folders", "accounts"],
  credentialSource: {
    kind: "oauth2",
    envVars: [
      { key: "ZOHO_MAIL_CLIENT_ID", label: "Zoho Client ID（API Console 创建）", required: true, placeholder: "1000.XXXXXXXXXXXXXX" },
      { key: "ZOHO_MAIL_CLIENT_SECRET", label: "Zoho Client Secret", required: true, placeholder: "xxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
      { key: "ZOHO_MAIL_REFRESH_TOKEN", label: "Refresh Token（保存后点「跳转授权」自动获取，无需手填）", required: false, placeholder: "自动获取" },
      { key: "ZOHO_DC", label: "数据中心（CN=中国版 zoho.com.cn，COM=国际版 zoho.com；留空默认 CN）", required: false, placeholder: "CN" },
    ],
    applyUrl: "https://api-console.zoho.com/",
    docsUrl: "https://www.zoho.com/mail/help/api/",
    applyHint: "Client 必须与数据中心同域创建：中国版在 api-console.zoho.com.cn、国际版在 api-console.zoho.com。填 Client ID/Secret + 数据中心后点「跳转授权」即可自动完成授权，无需手动获取 Refresh Token。",
  },
  registryType: "zoho-mail",
  // OAuth 账号服务器免认证探针（GET 跟随重定向 200）；CRM/Mail 共用同一 accounts 域
  healthCheckUrl: "https://accounts.zoho.com/oauth/v2/auth",
  defaultStatus: "available",
}

// =====================================================================
// 总目录（13 条 = 5 真实 + 6 真实可申请 + 2 Zoho）
// 2026-10-30 清理：CODE_EXECUTOR / STRIPE 下线（无执行路由 / 无业务调用链 + 高风险）
// =====================================================================

export const REAL_CONNECTORS: readonly RealConnectorDef[] = Object.freeze([
  // 5 真实可立即接入
  EMAIL_SMTP,
  HTTP_WEBHOOK,
  OPENCLAW_GATEWAY,
  GITHUB,
  OPENCLAW_CHAT,
  // 6 真实可申请（凭据到位后通过 OpenClaw Gateway 或 http-connector 调用）
  GMAIL,
  OUTLOOK,
  SLACK,
  NOTION,
  SENDGRID,
  HUBSPOT,
  // 2026-10-05 Zoho 接入（CRM / 企业邮箱）
  ZOHO_CRM,
  ZOHO_MAIL,
])

/** 按 ID 索引查找 */
export const REAL_CONNECTORS_BY_ID: Readonly<Record<string, RealConnectorDef>> = Object.freeze(
  Object.fromEntries(REAL_CONNECTORS.map((c) => [c.id, c])),
)

/**
 * 由模板定义构造 Connector.config JSON（首启 seed 与「从模板新建」共用，单一真相源）。
 *
 * 消费方：
 *   - /api/brain/connectors GET ensureRealConnectorsSeeded
 *   - POST /api/connectors（templateId 按模板建档，2026-10-05）
 */
export function buildConnectorConfigFromDef(
  c: RealConnectorDef,
): Prisma.InputJsonValue {
  return {
    // 模板溯源 ID（≠ 行主键）：模板创建的行用全新随机 UUID 做主键，
    // 冲突检查按 workspaceId + config.templateId 判定（2026-10-05 修复跨
    // workspace 主键碰撞 —— conn-real-* 曾被直接用作全局 @id，导致
    // 「其他工作区已创建 → 本工作区 409 但列表看不到」）
    templateId: c.id,
    authType: c.authType,
    riskLevel:
      c.requiredAutomationLevel === "L3" || c.requiredAutomationLevel === "L4"
        ? "high"
        : c.requiredAutomationLevel === "L2"
          ? "medium"
          : "low",
    requiresApproval: c.requiredAutomationLevel === "L3" || c.requiredAutomationLevel === "L4",
    applyUrl: c.credentialSource.applyUrl ?? null,
    docsUrl: c.credentialSource.docsUrl,
    applyHint: c.credentialSource.applyHint,
    envVars: c.credentialSource.envVars as unknown as Prisma.InputJsonValue,
    registryType: c.registryType ?? null,
    credentialKind: c.credentialSource.kind,
    // 2026-10-06：透传免认证探针端点；未声明（如 SMTP 等不适用 HTTP ping 的连接器）
    // 保持 null，自检路由对该情况判 skip 而非 fail（与 health 路由 unconfigured 语义对齐）
    healthCheckUrl: c.healthCheckUrl ?? null,
    // 平台内部执行面标记（连接器控制台按此过滤；null 序列化后不占 JSON 键）
    internal: c.internal ?? null,
  }
}

/** 按 category 分组（用于 page.tsx 的 grouped 字段） */
export function groupByCategory(): Record<ConnectorCategory, RealConnectorDef[]> {
  const out: Record<string, RealConnectorDef[]> = {}
  for (const c of REAL_CONNECTORS) {
    if (!out[c.category]) out[c.category] = []
    out[c.category]!.push(c)
  }
  return out as Record<ConnectorCategory, RealConnectorDef[]>
}