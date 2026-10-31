/**
 * Pack Runtime 契约（B3.1）
 *
 * 三域归属：event-contracts（跨域共享底层）
 *
 * 依据 SPEC §5 / ADR-041：
 *   - 行业包不再自带 Next.js 路由；所有包能力经通用路由
 *     `/api/pack-runtime/[packId]/[operation]` 调用；
 *   - 包通过 manifest `operations[]` 声明可用操作（白名单）；
 *   - 宿主注入 `PackRuntimeContext`（workspaceId / traceId / 包自己的 db / 平台服务）。
 *
 * 边界：
 *   - 本文件只定义契约形状，不 import Prisma / Next.js / 宿主任意模块；
 *   - `db` 为包独立 Prisma Client（类型由包生成），宿主不解析其类型。
 */

import { z } from "zod"
import { AutomationLevelSchema, RiskLevelSchema } from "./shared"
import type { AutomationLevel, RiskLevel } from "./shared"

/** Pack Runtime 契约自身版本。 */
export const PACK_RUNTIME_CONTRACT_VERSION = "1.1.0"

/**
 * 包操作声明（manifest.operations[]）。
 *
 * operation 形如 `demo.list`（命名空间.动作），全局唯一；
 * 宿主只允许调用 manifest 中声明过的 operation（白名单，fail-closed）。
 */
export const PackOperationDeclarationSchema = z.object({
  /** 操作键：`<namespace>.<action>`，如 demo.list / demo.create。 */
  operation: z
    .string()
    .regex(
      /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9-]*)+$/,
      "operation 必须形如 namespace.action（小写字母/数字，点分隔；action 允许 camelCase）",
    ),
  /** HTTP 方法（POST 为默认；GET 仅用于无副作用查询）。 */
  method: z.enum(["POST", "GET"]).default("POST"),
  /** 业务可读描述。 */
  description: z.string().default(""),
  /** 输入 schema 引用（如 schema://orrix/demo/input@1）。 */
  inputSchemaRef: z.string().optional(),
  /** 输出 schema 引用。 */
  outputSchemaRef: z.string().optional(),
  /** 该操作允许的最低自动化等级（宿主做策略裁决）。 */
  automationLevel: AutomationLevelSchema.default("L1"),
  /** 风险等级（宿主据此决定审批/审计强度）。 */
  riskLevel: RiskLevelSchema.default("low"),
  /** 审计动作名（默认 pack.runtime.invoke）。 */
  auditAction: z.string().optional(),
})
export type PackOperationDeclaration = z.infer<typeof PackOperationDeclarationSchema>

/** 包强 schema 表声明的列类型白名单（SPEC §4.4；v1.1.0 增加 Prisma 大数/精确数类型）。 */
export const PackSchemaColumnTypeSchema = z.enum([
  "String",
  "Int",
  "Float",
  "Boolean",
  "DateTime",
  "Json",
  "BigInt",
  "Decimal",
  "Bytes",
])
export type PackSchemaColumnType = z.infer<typeof PackSchemaColumnTypeSchema>

/** 包强 schema 表声明的列。 */
export const PackSchemaColumnSchema = z.object({
  name: z.string().regex(/^[a-z][a-zA-Z0-9_]*$/, "列名必须为 camelCase/snake_case"),
  type: PackSchemaColumnTypeSchema,
  required: z.boolean().default(true),
})
export type PackSchemaColumn = z.infer<typeof PackSchemaColumnSchema>

/**
 * 包强 schema 表声明（manifest.schemaDeclarations[]）。
 *
 * 安装器据此生成 `pack_<id>` schema 下的受控建表 SQL；
 * 表名与列名必须通过白名单校验，禁止外键指向底座表。
 */
export const PackSchemaDeclarationSchema = z.object({
  table: z.string().regex(/^[a-z][a-z0-9_]*$/, "表名必须为 snake_case"),
  columns: z.array(PackSchemaColumnSchema).min(1),
})
export type PackSchemaDeclaration = z.infer<typeof PackSchemaDeclarationSchema>

// ─── 宿主注入服务接口（类型契约，不绑定具体实现）────────────────────

/** LLM 服务（Phase 1 由宿主 LLM Gateway 提供；B6 前为最小实现）。 */
export interface PackRuntimeLlmService {
  complete(input: {
    systemPrompt: string
    userPrompt: string
    maxTokens?: number
  }): Promise<string>
}

/** 审计服务（二阶段审计由宿主实现）。 */
export interface PackRuntimeAuditService {
  write(input: {
    action: string
    targetType: string
    targetId: string
    detail?: string
    riskLevel?: RiskLevel
  }): Promise<void>
}

/** 连接器执行服务（外部写必须回执）。 */
export interface PackRuntimeConnectorService {
  execute(input: {
    connectorId: string
    action: string
    payload: Record<string, unknown>
  }): Promise<{ receiptId?: string; result: unknown }>
}

/** 记忆服务（project/org 级记忆读写）。 */
export interface PackRuntimeMemoryService {
  read(input: { scope: "session" | "project" | "org"; query: string }): Promise<unknown>
  write(input: {
    scope: "session" | "project" | "org"
    content: string
    metadata?: Record<string, unknown>
  }): Promise<void>
}

/** 工件服务（包产物登记）。 */
export interface PackRuntimeArtifactService {
  put(input: {
    name: string
    mimeType: string
    content: string | Uint8Array
  }): Promise<{ artifactId: string }>
}

/** 宿主注入给包的全部平台服务。 */
export interface PackRuntimeServices {
  llm: PackRuntimeLlmService
  audit: PackRuntimeAuditService
  connectors: PackRuntimeConnectorService
  memory: PackRuntimeMemoryService
  artifacts: PackRuntimeArtifactService
}

/**
 * 包运行时上下文（宿主唯一注入入口）。
 *
 * 安全约束：
 *   - `workspaceId` 由宿主强制注入，包不得跨 workspace；
 *   - `db` 是包自己的 Prisma Client（独立 schema），不得访问底座表；
 *   - 包不得 import 底座 Prisma / Next.js / apps 代码（CI `check:pack-boundary` 校验）。
 */
export interface PackRuntimeContext {
  packId: string
  packVersion: string
  workspaceId: string
  traceId: string
  /** 触发者（宿主注入；用于包内审计/审批发起人，B3.2b-2 起） */
  actor?: string
  db: unknown
  services: PackRuntimeServices
}

/** 包运行时操作处理器。 */
export type PackOperationHandler = (
  input: unknown,
  ctx: PackRuntimeContext,
) => Promise<unknown>

/** 包运行时入口模块形状（`industry-packs/<id>/src/runtime.ts` 默认导出）。 */
export interface PackRuntimeModule {
  operations: Record<string, PackOperationHandler>
}

/** 操作声明 + 自动化等级便捷类型。 */
export type PackOperationLevel = AutomationLevel
