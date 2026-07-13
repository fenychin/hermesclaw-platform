/**
 * Connector 统一 Schema（U3 — v3.44.10-dev）
 *
 * 职责：为 6 个 connector（email/http/openclaw-gateway/github/openclaw-chat/code-executor）
 *       定义统一的输入/输出 schema，基于 §3.1.1 CapabilityRegistration。
 *
 * 设计原则：
 *   - 不重写 6 个 connector 的实现（避免破坏既有调用方）
 *   - 仅提供统一 schema + 适配器（normalizeInput → 各 connector 原生 input）
 *   - 注册到 CapabilityRegistry 时使用统一 schema
 *
 * UIRR 决策表（§12.7 强制）：
 *   L2 Harness 治理 ✅ CapabilityRegistry 已是治理对象（§3.1.1）
 *   L5 既有 adapter ✅ 6 个 connector 均已存在
 *   结论：仅加适配层，不自研
 *
 * @module apps/web
 */

import type { CapabilityType } from "@hermesclaw/event-contracts"

// ==============================
// 统一 Connector Schema
// ==============================

/** 统一的 connector 标识符 */
export type ConnectorType =
  | "email"
  | "http"
  | "openclaw-gateway"
  | "github"
  | "openclaw-chat"
  | "code-executor"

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

/** 6 个 connector 的元数据 */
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
    displayName: "OpenClaw Gateway Connector",
    description: "OpenClaw Gateway CLI Bridge 连接器 — 调用 openclaw gateway call",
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
    displayName: "OpenClaw Chat Executor",
    description: "OpenClaw 聊天执行器 — 通过 OpenClaw Gateway 发送聊天消息",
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
