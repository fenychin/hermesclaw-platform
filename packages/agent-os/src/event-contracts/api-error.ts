/**
 * API 错误契约（B2 契约冻结）
 *
 * 三域归属：event-contracts（跨域共享底层）
 *
 * 约束（CLAUDE.md §14.4 / SPEC.md §5.7）：
 *   - 所有面向用户的错误必须三段式：发生了什么 / 为什么 / 下一步做什么；
 *   - 错误码为稳定契约，禁止用错误码代替业务语言；
 *   - `traceId` 可选，用于关联 AuditLog / ExecutionEvent 排查。
 */

import { z } from "zod"

/** 错误契约自身版本。 */
export const API_ERROR_CONTRACT_VERSION = "1.0.0"

/** 稳定错误码集合（新增只允许追加，禁止改语义）。 */
export const ApiErrorCodeSchema = z.enum([
  "auth.unauthorized",
  "rbac.denied",
  "signature.invalid",
  "osVersion.incompatible",
  "approval.required",
  "approval.expired",
  "idempotency.conflict",
  "pack.not.installed",
  "pack.operation.unknown",
  "schema.provision.failed",
  "connector.receipt.missing",
  "llm.unavailable",
  "license.expired",
  "internal.error",
])
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>

/**
 * 统一错误响应体（API Route / Server Action 共用）。
 *
 * 注意：`message` 面向业务用户，`reason` 与 `nextStep` 必须为可读业务语言，
 * 禁止把内部错误码、堆栈、taskId 直接暴露为 message。
 */
export const ApiErrorSchema = z.object({
  code: ApiErrorCodeSchema,
  message: z.string().min(1),
  reason: z.string().min(1),
  nextStep: z.string().min(1),
  traceId: z.string().min(1).optional(),
})
export type ApiError = z.infer<typeof ApiErrorSchema>

/** 错误码 → HTTP 状态码映射（API Route 统一使用）。 */
export const API_ERROR_HTTP_STATUS = {
  "auth.unauthorized": 401,
  "rbac.denied": 403,
  "signature.invalid": 403,
  "osVersion.incompatible": 409,
  "approval.required": 202,
  "approval.expired": 409,
  "idempotency.conflict": 409,
  "pack.not.installed": 503,
  "pack.operation.unknown": 404,
  "schema.provision.failed": 500,
  "connector.receipt.missing": 502,
  "llm.unavailable": 503,
  "license.expired": 403,
  "internal.error": 500,
} as const satisfies Record<ApiErrorCode, number>

interface ApiErrorCopy {
  message: string
  reason: string
  nextStep: string
}

/**
 * 默认三段式文案（业务语言）。
 * 调用方可在保持三段式结构的前提下覆盖为更具体的业务描述。
 */
const DEFAULT_API_ERROR_COPY: Record<ApiErrorCode, ApiErrorCopy> = {
  "auth.unauthorized": {
    message: "需要登录后才能继续",
    reason: "当前会话未登录或登录已过期",
    nextStep: "请重新登录后重试",
  },
  "rbac.denied": {
    message: "当前账号没有执行这个操作的权限",
    reason: "该操作需要的角色权限高于当前账号",
    nextStep: "请联系工作区管理员授权，或切换到有权限的账号",
  },
  "signature.invalid": {
    message: "这个插件包未通过安全校验",
    reason: "包签名无效、缺失或与登记的公钥不匹配",
    nextStep: "请使用官方签名的包，或联系包提供方重新签名",
  },
  "osVersion.incompatible": {
    message: "这个插件包与当前系统版本不兼容",
    reason: "包声明的兼容版本范围不包含当前 ORRIX OS 版本",
    nextStep: "请升级插件包，或联系包提供方适配当前系统版本",
  },
  "approval.required": {
    message: "这个操作需要审批授权才能执行",
    reason: "该操作属于需要人工确认的高风险动作",
    nextStep: "审批请求已发送到审批中心，请前往处理",
  },
  "approval.expired": {
    message: "审批已超时，操作已取消",
    reason: "审批检查点已超过有效期",
    nextStep: "如需继续，请重新发起任务并审批",
  },
  "idempotency.conflict": {
    message: "检测到重复提交但内容不一致",
    reason: "相同的幂等键被用于了不同的请求内容",
    nextStep: "请刷新页面后重新提交，或使用新的幂等键",
  },
  "pack.not.installed": {
    message: "当前工作区尚未安装这个能力包",
    reason: "该能力包未安装或已停用，相关操作不可用",
    nextStep: "请先在「能力包管理」中安装并启用该包",
  },
  "pack.operation.unknown": {
    message: "这个操作不属于当前能力包提供的范围",
    reason: "请求的操作未在包的 manifest 白名单中声明",
    nextStep: "请检查调用方使用的操作名，或联系包提供方更新声明",
  },
  "schema.provision.failed": {
    message: "插件包的数据初始化失败，已完成回滚",
    reason: "包声明的数据表无法按规范创建",
    nextStep: "请联系包提供方检查 schema 声明后再安装",
  },
  "connector.receipt.missing": {
    message: "外部系统没有返回执行回执，操作结果未确认",
    reason: "写入动作超时或对端未返回回执，系统不会声称成功",
    nextStep: "请在回执中心查看详情，必要时重试该任务",
  },
  "llm.unavailable": {
    message: "模型服务暂时不可用",
    reason: "所有已配置的模型供应商均无响应，且没有可用的缓存结果",
    nextStep: "请稍后重试，或联系管理员检查模型供应商配置",
  },
  "license.expired": {
    message: "当前授权已到期",
    reason: "工作区的使用授权不在有效期内",
    nextStep: "请联系管理员续期后继续使用",
  },
  "internal.error": {
    message: "系统遇到未预期的问题",
    reason: "服务端处理过程中发生内部错误",
    nextStep: "请稍后重试；如持续出现，请联系管理员并提供 traceId",
  },
}

/**
 * 构造统一错误对象（自动补齐默认三段式文案）。
 *
 * 用法：`createApiError("approval.required", { traceId })`
 */
export function createApiError(
  code: ApiErrorCode,
  overrides: Partial<Omit<ApiError, "code">> = {},
): ApiError {
  const defaults = DEFAULT_API_ERROR_COPY[code]
  return ApiErrorSchema.parse({
    code,
    ...defaults,
    ...overrides,
  })
}
