/**
 * ScenarioPack 运行时校验器
 *
 * 三域归属：Hermes / Governance
 *
 * 职责：
 *   1. 校验用户 input 是否符合 ScenarioPack.inputSchema
 *   2. 校验 tokenPolicy 是否被违反（与 BudgetPolicy 联动）
 *   3. 返回详细的校验错误信息
 *
 * 设计说明：
 *   - inputSchema 采用 JSON Schema 风格（type/required/properties/enum/minLength 等）
 *   - textarea / select / text 均基于 type=string + ui:widget，校验逻辑统一走 string 分支
 *   - tokenPolicy 默认值（maxRealLlmCalls=0 / allowedLlmNodeIds=[]）表示
 *     "场景级不做限制，由 BudgetPolicy 接管"，此时校验器放行
 */

import type { ScenarioTokenPolicy } from "@orrix/agent-os/event-contracts"

// ─── inputSchema 类型定义 ────────────────────────────────────────────────

interface JsonSchemaProperty {
  type?: string
  title?: string
  description?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  enum?: unknown[]
  default?: unknown
  "ui:widget"?: string
}

interface JsonSchemaObject {
  type?: string
  required?: string[]
  properties?: Record<string, JsonSchemaProperty>
}

// ─── inputSchema 校验结果 ───────────────────────────────────────────────

export interface InputValidationError {
  field: string
  message: string
  /** REQUIRED / INVALID_TYPE / INVALID_OPTION / OUT_OF_RANGE */
  code: "REQUIRED" | "INVALID_TYPE" | "INVALID_OPTION" | "OUT_OF_RANGE"
}

export interface InputValidationResult {
  valid: boolean
  errors: InputValidationError[]
}

/**
 * 根据 ScenarioPack.inputSchema 校验用户输入。
 *
 * inputSchema 格式（JSON Schema 风格）：
 *   {
 *     type: "object",
 *     required: ["inquiryText", "productCategory"],
 *     properties: {
 *       inquiryText: { type: "string", minLength: 20, "ui:widget": "textarea" },
 *       productCategory: { type: "string", enum: [...], "ui:widget": "select" },
 *       ...
 *     }
 *   }
 *
 * 校验规则：
 *   1. required 字段必须存在且非空（非 undefined/null/""）
 *   2. string 类型校验 typeof，并校验 minLength / maxLength / enum
 *   3. number 类型校验 typeof，并校验 minimum / maximum
 *   4. boolean 类型校验 typeof
 *   5. 非必填字段为空时跳过约束校验
 *
 * @param input - 用户提交的输入
 * @param inputSchema - ScenarioPack.inputSchema
 */
export function validateScenarioInput(
  input: Record<string, unknown>,
  inputSchema: Record<string, unknown>,
): InputValidationResult {
  const errors: InputValidationError[] = []

  const schema = inputSchema as JsonSchemaObject
  const properties: Record<string, JsonSchemaProperty> = schema.properties ?? {}
  const required: string[] = schema.required ?? []

  // 1. required 字段存在性与非空校验
  for (const field of required) {
    const value = input[field]
    if (value === undefined || value === null || value === "") {
      errors.push({
        field,
        message: `字段 '${field}' 必填`,
        code: "REQUIRED",
      })
    }
  }

  // 2. 字段类型与约束校验
  for (const [field, propSchema] of Object.entries(properties)) {
    const value = input[field]
    // 非必填字段为空时跳过（必填已在上面检查）
    if (value === undefined || value === null || value === "") {
      continue
    }

    const type = propSchema.type

    if (type === "string") {
      if (typeof value !== "string") {
        errors.push({
          field,
          message: `字段 '${field}' 必须为字符串`,
          code: "INVALID_TYPE",
        })
        continue
      }
      if (
        typeof propSchema.minLength === "number" &&
        value.length < propSchema.minLength
      ) {
        errors.push({
          field,
          message: `字段 '${field}' 长度不得少于 ${propSchema.minLength} 个字符`,
          code: "OUT_OF_RANGE",
        })
      }
      if (
        typeof propSchema.maxLength === "number" &&
        value.length > propSchema.maxLength
      ) {
        errors.push({
          field,
          message: `字段 '${field}' 长度不得超过 ${propSchema.maxLength} 个字符`,
          code: "OUT_OF_RANGE",
        })
      }
      if (
        Array.isArray(propSchema.enum) &&
        propSchema.enum.length > 0 &&
        !propSchema.enum.includes(value)
      ) {
        errors.push({
          field,
          message: `字段 '${field}' 的值不在允许选项内`,
          code: "INVALID_OPTION",
        })
      }
    } else if (type === "number") {
      if (typeof value !== "number" || Number.isNaN(value)) {
        errors.push({
          field,
          message: `字段 '${field}' 必须为数字`,
          code: "INVALID_TYPE",
        })
        continue
      }
      if (
        typeof propSchema.minimum === "number" &&
        value < propSchema.minimum
      ) {
        errors.push({
          field,
          message: `字段 '${field}' 不得小于 ${propSchema.minimum}`,
          code: "OUT_OF_RANGE",
        })
      }
      if (
        typeof propSchema.maximum === "number" &&
        value > propSchema.maximum
      ) {
        errors.push({
          field,
          message: `字段 '${field}' 不得大于 ${propSchema.maximum}`,
          code: "OUT_OF_RANGE",
        })
      }
    } else if (type === "boolean") {
      if (typeof value !== "boolean") {
        errors.push({
          field,
          message: `字段 '${field}' 必须为布尔值`,
          code: "INVALID_TYPE",
        })
      }
    }
    // textarea / select / text 均基于 type=string + ui:widget，已在 string 分支处理
  }

  return { valid: errors.length === 0, errors }
}

// ─── tokenPolicy 校验结果 ───────────────────────────────────────────────

export interface TokenPolicyCheckResult {
  allowed: boolean
  reason: "ok" | "node_not_allowed" | "max_calls_exceeded"
  remainingCalls: number
}

/**
 * 校验 tokenPolicy 约束。
 *
 * - 检查节点是否在 allowedLlmNodeIds 内（空白名单表示场景级不做限制，由 BudgetPolicy 接管）
 * - 检查累计 LLM 调用次数是否超过 maxRealLlmCalls（maxRealLlmCalls=0 表示不限）
 *
 * @param tokenPolicy - ScenarioPack.tokenPolicy
 * @param nodeType - 当前请求调用 LLM 的节点类型
 * @param currentCallCount - 当日该 binding 已发生的 LLM 调用次数
 */
export function checkTokenPolicy(
  tokenPolicy: ScenarioTokenPolicy,
  nodeType: string,
  currentCallCount: number,
): TokenPolicyCheckResult {
  const { maxRealLlmCalls, allowedLlmNodeIds } = tokenPolicy

  // 1. 白名单检查（空白名单 = 不做场景级限制）
  if (
    allowedLlmNodeIds.length > 0 &&
    !allowedLlmNodeIds.includes(nodeType)
  ) {
    return {
      allowed: false,
      reason: "node_not_allowed",
      remainingCalls: Math.max(0, maxRealLlmCalls - currentCallCount),
    }
  }

  // 2. 调用次数检查（maxRealLlmCalls=0 = 不限，由 BudgetPolicy 接管）
  if (maxRealLlmCalls > 0 && currentCallCount >= maxRealLlmCalls) {
    return {
      allowed: false,
      reason: "max_calls_exceeded",
      remainingCalls: 0,
    }
  }

  return {
    allowed: true,
    reason: "ok",
    remainingCalls:
      maxRealLlmCalls > 0
        ? Math.max(0, maxRealLlmCalls - currentCallCount)
        : 0,
  }
}
