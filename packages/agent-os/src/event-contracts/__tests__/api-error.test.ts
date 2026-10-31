/**
 * B2 契约测试：API 错误契约（三段式）
 */
import { describe, it, expect } from "vitest"
import {
  API_ERROR_CONTRACT_VERSION,
  API_ERROR_HTTP_STATUS,
  ApiErrorCodeSchema,
  ApiErrorSchema,
  createApiError,
} from "../api-error"

describe("API_ERROR_CONTRACT_VERSION", () => {
  it("为合法 semver", () => {
    expect(API_ERROR_CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe("ApiErrorSchema", () => {
  it("合法三段式错误通过", () => {
    const error = {
      code: "approval.required",
      message: "这个操作需要审批授权才能执行",
      reason: "该操作属于需要人工确认的高风险动作",
      nextStep: "审批请求已发送到审批中心，请前往处理",
    }
    expect(() => ApiErrorSchema.parse(error)).not.toThrow()
  })

  it("允许可选 traceId", () => {
    const parsed = ApiErrorSchema.parse({
      code: "internal.error",
      message: "系统遇到未预期的问题",
      reason: "服务端处理过程中发生内部错误",
      nextStep: "请稍后重试",
      traceId: "tr_abc",
    })
    expect(parsed.traceId).toBe("tr_abc")
  })

  it("非法错误码被拒", () => {
    expect(() =>
      ApiErrorSchema.parse({
        code: "unknown.code",
        message: "x",
        reason: "y",
        nextStep: "z",
      }),
    ).toThrow()
  })

  it("缺少 reason / nextStep 被拒（三段式完整性）", () => {
    expect(() =>
      ApiErrorSchema.parse({ code: "internal.error", message: "x" }),
    ).toThrow()
  })
})

describe("createApiError", () => {
  it("按错误码补齐默认三段式文案", () => {
    const error = createApiError("rbac.denied")
    expect(error.code).toBe("rbac.denied")
    expect(error.message.length).toBeGreaterThan(0)
    expect(error.reason.length).toBeGreaterThan(0)
    expect(error.nextStep.length).toBeGreaterThan(0)
  })

  it("允许覆盖具体业务描述并保留结构", () => {
    const error = createApiError("osVersion.incompatible", {
      message: "这个外贸包与当前系统不兼容",
      nextStep: "请联系交付团队升级该包",
      traceId: "tr_os",
    })
    expect(error.message).toBe("这个外贸包与当前系统不兼容")
    expect(error.nextStep).toBe("请联系交付团队升级该包")
    expect(error.traceId).toBe("tr_os")
  })
})

describe("API_ERROR_HTTP_STATUS", () => {
  it("覆盖全部错误码", () => {
    for (const code of ApiErrorCodeSchema.options) {
      expect(API_ERROR_HTTP_STATUS[code]).toBeTypeOf("number")
    }
  })

  it("关键错误码状态正确", () => {
    expect(API_ERROR_HTTP_STATUS["approval.required"]).toBe(202)
    expect(API_ERROR_HTTP_STATUS["rbac.denied"]).toBe(403)
    expect(API_ERROR_HTTP_STATUS["llm.unavailable"]).toBe(503)
  })
})
