/**
 * Connector 统一 Schema（U3 — v3.44.10-dev）
 *
 * 职责：为 13 个 connector（6 builtin + 7 OAuth/API Key）定义统一的输入/输出 schema，
 *       基于 §3.1.1 CapabilityRegistration。
 *
 * 设计原则：
 *   - 不重写既有 connector 的实现（避免破坏既有调用方）
 *   - 仅提供统一 schema + 适配器（normalizeInput → 各 connector 原生 input）
 *   - 注册到 CapabilityRegistry 时使用统一 schema
 *
 * R-04 修复（2026-07-19）：扩展 ConnectorType 从 6 到 13
 *   - 原 6 个 builtin：email / http / openclaw-gateway / github / openclaw-chat / code-executor
 *   - 新增 7 个 OAuth/API Key：gmail / outlook / slack / notion / stripe / sendgrid / hubspot
 *   - 7 个新 connector 当前通过 OpenClaw Gateway 或 http-connector 转发执行
 *   - 注册到 CapabilityRegistry 后，可在审批 / 租约 / Harness 链路中统一引用
 *
 * UIRR 决策表（§12.7 强制）：
 *   L2 Harness 治理 ✅ CapabilityRegistry 已是治理对象（§3.1.1）
 *   L5 既有 adapter ✅ 13 个 connector 均已存在 REAL_CONNECTORS 元数据
 *   结论：仅加适配层 + 扩展注册表，不自研
 *
 * @module apps/web
 */

import type { CapabilityType } from "@orrix/agent-os/event-contracts"

// ==============================
// 统一 Connector Schema
// ==============================

/**
 * 统一的 connector 标识符
 *
 * R-04 修复（2026-07-19）：从 6 扩展到 13
 *   - 6 builtin: email / http / openclaw-gateway / github / openclaw-chat / code-executor
 *   - 7 OAuth/API Key: gmail / outlook / slack / notion / stripe / sendgrid / hubspot
 */
export type ConnectorType =
  // 6 builtin（直接可执行）
  | "email"
  | "http"
  | "openclaw-gateway"
  | "github"
  | "openclaw-chat"
  | "code-executor"
  // 7 OAuth/API Key（凭据就绪后通过 OpenClaw Gateway 或 http-connector 调用）
  | "gmail"
  | "outlook"
  | "slack"
  | "notion"
  | "stripe"
  | "sendgrid"
  | "hubspot"
  // 2026-10-05 Zoho 接入（OAuth2 一键授权，CRM / 企业邮箱双通道共用一对 Client 凭据）
  | "zoho-crm"
  | "zoho-mail"

/** 统一的 connector 输入 schema（所有 connector 共用） */
export interface UnifiedConnectorInput {
  /** Connector 类型 */
  connectorType: ConnectorType
  /** 工作区 ID */
  workspaceId: string
  /** Connector ID（可选，用于多实例场景） */
  connectorId?: string
  /** 操作类型（各 connector 自定义） */
  action: string
  /** 输入参数（各 connector 自定义） */
  params: Record<string, unknown>
  /** 关联的 taskId */
  taskId?: string
  /** 关联的 workflowRunId */
  workflowRunId?: string
  /** 关联的 traceId */
  traceId?: string
  /** Agent ID */
  agentId?: string
}

/** 统一的 connector 输出 schema */
export interface UnifiedConnectorOutput {
  /** 是否成功 */
  success: boolean
  /** Connector 类型 */
  connectorType: ConnectorType
  /** 操作类型 */
  action: string
  /** 结果数据（各 connector 自定义） */
  data?: Record<string, unknown>
  /** 错误码（失败时） */
  errorCode?: string
  /** 错误消息（失败时） */
  errorMessage?: string
  /** 耗时（毫秒） */
  latencyMs: number
  /** ActionReceipt ID（如有） */
  receiptId?: string
}

// ==============================
// CapabilityRegistration schema 模板
// ==============================

/** 为 connector 生成 CapabilityRegistration 的 inputSchema */
export function buildConnectorInputSchema(connectorType: ConnectorType): Record<string, unknown> {
  const baseSchema = {
    type: "object",
    properties: {
      connectorType: { type: "string", const: connectorType },
      workspaceId: { type: "string" },
      action: { type: "string" },
      taskId: { type: "string" },
      workflowRunId: { type: "string" },
      traceId: { type: "string" },
    },
    required: ["connectorType", "workspaceId", "action"],
  }

  // 各 connector 特有的 params schema
  const paramsSchema: Record<ConnectorType, Record<string, unknown>> = {
    email: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
        bodyHtml: { type: "string" },
        from: { type: "string" },
      },
    },
    http: {
      type: "object",
      properties: {
        url: { type: "string" },
        method: { type: "string" },
        headers: { type: "object" },
        body: { type: "string" },
      },
    },
    "openclaw-gateway": {
      type: "object",
      properties: {
        method: { type: "string" },
        args: { type: "array", items: { type: "string" } },
      },
    },
    github: {
      type: "object",
      properties: {
        repoUrl: { type: "string" },
        filePath: { type: "string" },
      },
    },
    "openclaw-chat": {
      type: "object",
      properties: {
        channelId: { type: "string" },
        message: { type: "string" },
      },
    },
    "code-executor": {
      type: "object",
      properties: {
        code: { type: "string" },
        language: { type: "string" },
      },
    },
    // R-04 修复（2026-07-19）：7 个 OAuth/API Key connector 的 params schema
    gmail: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
        bodyHtml: { type: "string" },
        threadId: { type: "string" },
        labelIds: { type: "array", items: { type: "string" } },
      },
    },
    outlook: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
        bodyHtml: { type: "string" },
        calendarEvent: { type: "object" },
      },
    },
    slack: {
      type: "object",
      properties: {
        channelId: { type: "string" },
        message: { type: "string" },
        threadTs: { type: "string" },
        blocks: { type: "object" },
      },
    },
    notion: {
      type: "object",
      properties: {
        pageId: { type: "string" },
        databaseId: { type: "string" },
        blockId: { type: "string" },
        content: { type: "string" },
      },
    },
    stripe: {
      type: "object",
      properties: {
        customerId: { type: "string" },
        amount: { type: "number" },
        currency: { type: "string" },
        description: { type: "string" },
        invoiceId: { type: "string" },
      },
    },
    sendgrid: {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" } },
        from: { type: "string" },
        subject: { type: "string" },
        templateId: { type: "string" },
        dynamicTemplateData: { type: "object" },
      },
    },
    hubspot: {
      type: "object",
      properties: {
        contactId: { type: "string" },
        dealId: { type: "string" },
        properties: { type: "object" },
        email: { type: "string" },
      },
    },
    "zoho-crm": {
      type: "object",
      properties: {
        module: { type: "string" },
        recordId: { type: "string" },
        query: { type: "string" },
        properties: { type: "object" },
      },
    },
    "zoho-mail": {
      type: "object",
      properties: {
        to: { type: "array", items: { type: "string" } },
        subject: { type: "string" },
        bodyHtml: { type: "string" },
        folderId: { type: "string" },
      },
    },
  }

  return {
    ...baseSchema,
    properties: {
      ...baseSchema.properties,
      params: paramsSchema[connectorType],
    },
  }
}

/** 为 connector 生成 CapabilityRegistration 的 outputSchema */
export function buildConnectorOutputSchema(): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      success: { type: "boolean" },
      connectorType: { type: "string" },
      action: { type: "string" },
      data: { type: "object" },
      errorCode: { type: "string" },
      errorMessage: { type: "string" },
      latencyMs: { type: "number" },
      receiptId: { type: "string" },
    },
    required: ["success", "connectorType", "action", "latencyMs"],
  }
}

// ==============================
// Connector 元数据
// ==============================

export interface ConnectorMetadata {
  connectorType: ConnectorType
  displayName: string
  description: string
  /** 对应的 CapabilityType（用于 CapabilityRegistry 注册） */
  capabilityType: CapabilityType
  /** 默认版本 */
  defaultVersion: string
  /** 标签 */
  tags: string[]
}

/** 13 个 connector 的元数据（R-04 修复：从 6 扩展到 13） */
export const CONNECTOR_METADATA: Record<ConnectorType, ConnectorMetadata> = {
  email: {
    connectorType: "email",
    displayName: "Email Connector",
    description: "SMTP 邮件发送连接器 — 支持模板、附件、退订链接",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "email", "smtp"],
  },
  http: {
    connectorType: "http",
    displayName: "HTTP Connector",
    description: "通用 HTTP/HTTPS 请求连接器 — 支持 GET/POST/PUT/DELETE",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "http", "webhook"],
  },
  "openclaw-gateway": {
    connectorType: "openclaw-gateway",
    // 品牌治理：connectorType/tags 为技术标识保持不变；displayName/description 用户可见
    displayName: "ORRIX Edge Gateway",
    description: "ORRIX Edge Gateway CLI Bridge 连接器 — 调用 openclaw gateway call",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "openclaw", "gateway"],
  },
  github: {
    connectorType: "github",
    displayName: "GitHub Connector",
    description: "GitHub 仓库操作连接器 — 抓取 repo/file/raw 内容",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "github", "scrape"],
  },
  "openclaw-chat": {
    connectorType: "openclaw-chat",
    displayName: "ORRIX Edge Chat Executor",
    description: "ORRIX Edge 聊天执行器 — 通过 ORRIX Edge Gateway 发送聊天消息",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "openclaw", "chat"],
  },
  "code-executor": {
    connectorType: "code-executor",
    displayName: "Code Executor",
    description: "代码执行连接器 — 沙箱内执行代码片段",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "code", "sandbox"],
  },
  // R-04 修复（2026-07-19）：7 个 OAuth/API Key connector 元数据
  // 当前通过 OpenClaw Gateway 或 http-connector 转发执行；
  // 注册到 CapabilityRegistry 后，可在审批 / 租约 / Harness 链路中统一引用。
  gmail: {
    connectorType: "gmail",
    displayName: "Gmail Connector",
    description: "Google Workspace 邮件连接器（Gmail API）— OAuth2 授权后通过 ORRIX Edge 网关通道发送",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "gmail", "oauth2", "email"],
  },
  outlook: {
    connectorType: "outlook",
    displayName: "Microsoft Graph (Outlook) Connector",
    description: "Microsoft 365 邮件 / 日历 / 联系人连接器 — Graph API OAuth2 授权",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "outlook", "oauth2", "microsoft"],
  },
  slack: {
    connectorType: "slack",
    displayName: "Slack Connector",
    description: "Slack 团队协作连接器（Web API）— 频道消息、文件、回调",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "slack", "oauth2", "im"],
  },
  notion: {
    connectorType: "notion",
    displayName: "Notion Connector",
    description: "Notion 工作空间连接器 — 页面、数据库、块操作",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "notion", "oauth2", "document"],
  },
  stripe: {
    connectorType: "stripe",
    displayName: "Stripe Connector",
    description: "Stripe 支付与结算 API 连接器 — 账单支付、订阅、发票生成（L4 极高风险）",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "stripe", "apikey", "payment"],
  },
  sendgrid: {
    connectorType: "sendgrid",
    displayName: "SendGrid Connector",
    description: "SendGrid 事务邮件 API 连接器（v3）— 模板、附件、营销活动",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "sendgrid", "apikey", "email"],
  },
  hubspot: {
    connectorType: "hubspot",
    displayName: "HubSpot Connector",
    description: "HubSpot CRM 连接器 — 联系人、交易、活动、邮件营销",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "hubspot", "oauth2", "crm"],
  },
  // 2026-10-05 Zoho 接入（用户反馈：Zoho CRM / Zoho 企业邮箱无法绑定，回调地址无处可查）
  "zoho-crm": {
    connectorType: "zoho-crm",
    displayName: "Zoho CRM Connector",
    description: "Zoho CRM 连接器 — 客户、联系人、交易、模块记录读写（OAuth2 一键授权）",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "zoho", "oauth2", "crm"],
  },
  "zoho-mail": {
    connectorType: "zoho-mail",
    displayName: "Zoho Mail Connector",
    description: "Zoho 企业邮箱连接器 — 邮件收发、文件夹、账户信息（OAuth2 一键授权）",
    capabilityType: "connector",
    defaultVersion: "1.0.0",
    tags: ["connector", "zoho", "oauth2", "email"],
  },
}

// ==============================
// 统一输出构造工具
// ==============================

/** 构造统一的成功输出 */
export function buildSuccessOutput(
  connectorType: ConnectorType,
  action: string,
  startTime: number,
  data?: Record<string, unknown>,
  receiptId?: string,
): UnifiedConnectorOutput {
  return {
    success: true,
    connectorType,
    action,
    data,
    latencyMs: Date.now() - startTime,
    receiptId,
  }
}

/** 构造统一的失败输出 */
export function buildFailureOutput(
  connectorType: ConnectorType,
  action: string,
  startTime: number,
  error: { code: string; message: string },
  receiptId?: string,
): UnifiedConnectorOutput {
  return {
    success: false,
    connectorType,
    action,
    errorCode: error.code,
    errorMessage: error.message,
    latencyMs: Date.now() - startTime,
    receiptId,
  }
}
