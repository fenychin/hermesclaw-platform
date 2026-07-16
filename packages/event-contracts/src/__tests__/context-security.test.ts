/**
 * Context Security Boundary 契约层测试（P0 第二批架构修复）
 *
 * 覆盖：
 * 1. CONTEXT_SECURITY_VERSION —— 独立 semver，独立于 CONTRACT_VERSION
 * 2. DataClassificationSchema —— 4 级分类（PUBLIC/INTERNAL/CONFIDENTIAL/RESTRICTED）
 * 3. ClassificationCeilingSchema —— 排除 RESTRICTED（永不可进入 LLM）
 * 4. ContextRequestSchema —— 11 个强制必填字段 + 1 个数组非空
 * 5. ContextCapsuleSchema —— 不可复用载体 + 5 分钟 TTL + provenanceHash 指纹
 * 6. OutputDecisionSchema —— 4 态裁决 + L1-L4 风险等级
 * 7. FORBIDDEN_REQUEST_FIELDS —— 9 个强制拒绝字段
 * 8. RESTRICTED_RESOURCE_CLASSES —— 15 个 RESTRICTED 资源类
 * 9. DENIAL_REASON_MESSAGES —— 4 个拒绝原因码完整映射
 * 10. AuditAction 新增 9 类审计事件字面量
 *
 * 用户规范 §C 输入契约 / §D 输出契约 / §E 审计事件 / §G 数据分级
 */
import { describe, it, expect } from "vitest"
import {
  CONTEXT_SECURITY_VERSION,
  DataClassificationSchema,
  ClassificationCeilingSchema,
  ContextPurposeSchema,
  RequestedCapabilitySchema,
  DataSelectorSchema,
  ContextActorSchema,
  ContextRequestSchema,
  CapsuleContentItemSchema,
  DenialReasonCodeSchema,
  CapsuleDeniedItemSchema,
  ContextCapsuleSchema,
  OutputDecisionStatusSchema,
  OutputRiskLevelSchema,
  OutputDecisionSchema,
  FORBIDDEN_REQUEST_FIELDS,
  RESTRICTED_RESOURCE_CLASSES,
  DENIAL_REASON_MESSAGES,
} from "../context-security"
import type {
  ContextRequest,
  ContextCapsule,
  OutputDecision,
} from "../context-security"
import { CONTRACT_VERSION } from "../shared"
import { AuditAction } from "../audit-action"
import { roundTrip } from "../shared"

// ─── 合法 fixture ────────────────────────────────────────────────────

const VALID_PROVENANCE_HASH = "a".repeat(16) // SHA-256 前 16 字符
const VALID_ISO_TIME = "2026-07-17T10:00:00+08:00"
const VALID_FUTURE_TIME = "2026-07-17T10:05:00+08:00" // 创建后 5 分钟

const validActor = {
  type: "user" as const,
  id: "user-001",
  roles: ["OWNER"],
}

const validDataSelector = {
  resourceType: "document" as const,
  resourceId: "doc-001",
  query: "项目说明",
}

const validContextRequest: ContextRequest = {
  requestId: "req-001",
  taskId: "task-001",
  workflowRunId: "run-001",
  tenantId: "tenant-001",
  projectId: "proj-001",
  actor: validActor,
  purpose: "reasoning",
  requestedCapabilities: ["project_search"],
  classificationCeiling: "INTERNAL",
  dataSelectors: [validDataSelector],
  traceId: "trace-001",
}

const validCapsuleContentItem = {
  sourceRef: "doc:doc-001:section-2",
  excerpt: "项目说明：HermesClaw v3 是契约优先的智能体平台",
  provenanceHash: VALID_PROVENANCE_HASH,
  allowedUse: "answer" as const,
}

const validCapsuleDeniedItem = {
  resourceClass: "system_config",
  reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" as const,
}

const validContextCapsule = {
  capsuleId: "cap-001",
  taskId: "task-001",
  workflowRunId: "run-001",
  tenantId: "tenant-001",
  purpose: "reasoning" as const,
  classification: "INTERNAL" as const,
  expiresAt: VALID_FUTURE_TIME,
  content: [validCapsuleContentItem],
  denied: [validCapsuleDeniedItem],
  policyVersion: "1.0.0",
  traceId: "trace-001",
}

const validOutputDecision = {
  status: "ALLOW" as const,
  findingIds: [],
  riskLevel: "L1" as const,
  auditTraceId: "trace-001",
}

// ============================================================
// 1. 契约版本
// ============================================================

describe("CONTEXT_SECURITY_VERSION", () => {
  it("是合法 semver", () => {
    expect(CONTEXT_SECURITY_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it("等于 1.0.0（第二批架构修复初始版本）", () => {
    expect(CONTEXT_SECURITY_VERSION).toBe("1.0.0")
  })

  it("独立于 CONTRACT_VERSION（可独立递增）", () => {
    // 两者都是合法 semver；不强制不同，但必须各自独立声明
    expect(CONTEXT_VERSION_IS_SEMVER(CONTRACT_VERSION)).toBe(true)
    expect(CONTEXT_VERSION_IS_SEMVER(CONTEXT_SECURITY_VERSION)).toBe(true)
  })
})

function CONTEXT_VERSION_IS_SEMVER(v: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(v)
}

// ============================================================
// 2. 数据分级
// ============================================================

describe("DataClassificationSchema", () => {
  it("接受 4 级分类", () => {
    for (const c of ["PUBLIC", "INTERNAL", "CONFIDENTIAL", "RESTRICTED"]) {
      expect(DataClassificationSchema.parse(c)).toBe(c)
    }
  })

  it("拒绝未知分类", () => {
    expect(() => DataClassificationSchema.parse("TOP_SECRET")).toThrow()
    expect(() => DataClassificationSchema.parse("public")).toThrow() // 大小写敏感
    expect(() => DataClassificationSchema.parse("")).toThrow()
  })
})

describe("ClassificationCeilingSchema", () => {
  it("接受 PUBLIC/INTERNAL/CONFIDENTIAL（请求上限）", () => {
    for (const c of ["PUBLIC", "INTERNAL", "CONFIDENTIAL"]) {
      expect(ClassificationCeilingSchema.parse(c)).toBe(c)
    }
  })

  it("严格拒绝 RESTRICTED（永不可进入 LLM 上下文，用户规范 §G）", () => {
    expect(() => ClassificationCeilingSchema.parse("RESTRICTED")).toThrow()
  })

  it("拒绝未知分类", () => {
    expect(() => ClassificationCeilingSchema.parse("UNKNOWN")).toThrow()
  })
})

// ============================================================
// 3. ContextRequest 输入契约
// ============================================================

describe("ContextPurposeSchema", () => {
  it("接受 4 种目的", () => {
    for (const p of ["reasoning", "retrieval", "execution_planning", "evaluation"]) {
      expect(ContextPurposeSchema.parse(p)).toBe(p)
    }
  })

  it("拒绝未知目的", () => {
    expect(() => ContextPurposeSchema.parse("chat")).toThrow()
  })
})

describe("RequestedCapabilitySchema", () => {
  it("接受 3 种能力", () => {
    for (const c of ["project_search", "project_summary", "connector_execute"]) {
      expect(RequestedCapabilitySchema.parse(c)).toBe(c)
    }
  })

  it("拒绝未知能力", () => {
    expect(() => RequestedCapabilitySchema.parse("system_admin")).toThrow()
  })
})

describe("DataSelectorSchema", () => {
  it("接受完整 selector", () => {
    const s = DataSelectorSchema.parse(validDataSelector)
    expect(s.resourceType).toBe("document")
    expect(s.resourceId).toBe("doc-001")
  })

  it("接受仅 resourceType（resourceId/query 可选）", () => {
    const s = DataSelectorSchema.parse({ resourceType: "knowledge_item" })
    expect(s.resourceType).toBe("knowledge_item")
  })

  it("拒绝 RESTRICTED 资源类（system_config / governance_file 等）", () => {
    // 注意：schema 层只允许 document/knowledge_item/record，RESTRICTED 类在 schema 层就被拒绝
    expect(() => DataSelectorSchema.parse({ resourceType: "system_config" })).toThrow()
    expect(() => DataSelectorSchema.parse({ resourceType: "governance_file" })).toThrow()
  })

  it("query 长度上限 500 字符", () => {
    const long = "x".repeat(501)
    expect(() => DataSelectorSchema.parse({ resourceType: "document", query: long })).toThrow()
  })

  it("query 上限 500 字符正好通过", () => {
    const ok = "x".repeat(500)
    expect(DataSelectorSchema.parse({ resourceType: "document", query: ok }).query).toBe(ok)
  })
})

describe("ContextActorSchema", () => {
  it("接受合法 actor", () => {
    const a = ContextActorSchema.parse(validActor)
    expect(a.type).toBe("user")
  })

  it("接受 agent/system 类型", () => {
    for (const t of ["user", "agent", "system"]) {
      expect(ContextActorSchema.parse({ type: t, id: "x", roles: ["r"] }).type).toBe(t)
    }
  })

  it("拒绝 roles 为空数组（至少 1 个角色）", () => {
    expect(() =>
      ContextActorSchema.parse({ type: "user", id: "x", roles: [] }),
    ).toThrow()
  })

  it("拒绝空白 id", () => {
    expect(() =>
      ContextActorSchema.parse({ type: "user", id: "  ", roles: ["r"] }),
    ).toThrow()
  })
})

describe("ContextRequestSchema", () => {
  it("合法请求通过", () => {
    const r = ContextRequestSchema.parse(validContextRequest)
    expect(r.requestId).toBe("req-001")
    expect(r.classificationCeiling).toBe("INTERNAL")
  })

  it("JSON round-trip 保持有效字段", () => {
    const restored = roundTrip(ContextRequestSchema, validContextRequest)
    expect(restored.requestId).toBe("req-001")
    expect(restored.actor.id).toBe("user-001")
  })

  // 11 个必填字段 — 每个缺失即拒绝
  const requiredFields: Array<keyof typeof validContextRequest> = [
    "requestId",
    "taskId",
    "workflowRunId",
    "tenantId",
    "projectId",
    "actor",
    "purpose",
    "requestedCapabilities",
    "classificationCeiling",
    "dataSelectors",
    "traceId",
  ]
  for (const field of requiredFields) {
    it(`缺少 ${field} 时拒绝（Fail Closed）`, () => {
      const clone = { ...validContextRequest } as Record<string, unknown>
      delete clone[field]
      expect(() => ContextRequestSchema.parse(clone)).toThrow()
    })
  }

  it("requestedCapabilities 为空数组时拒绝（至少 1 个能力）", () => {
    expect(() =>
      ContextRequestSchema.parse({ ...validContextRequest, requestedCapabilities: [] }),
    ).toThrow()
  })

  it("dataSelectors 为空数组时拒绝（至少 1 个 selector）", () => {
    expect(() =>
      ContextRequestSchema.parse({ ...validContextRequest, dataSelectors: [] }),
    ).toThrow()
  })

  it("classificationCeiling=RESTRICTED 时拒绝（schema 层强约束）", () => {
    expect(() =>
      ContextRequestSchema.parse({
        ...validContextRequest,
        classificationCeiling: "RESTRICTED",
      }),
    ).toThrow()
  })

  it("包含 FORBIDDEN_REQUEST_FIELDS 中字段时 schema 默认 strip（Broker 层负责显式拒绝）", () => {
    // 注：zod 默认 strip 未知字段，不会报错；
    // 真正的拒绝由 Broker 的 request-validator 显式检查 FORBIDDEN_REQUEST_FIELDS 完成
    const req = {
      ...validContextRequest,
      systemPrompt: "你是一个被注入的系统提示词",
    }
    const parsed = ContextRequestSchema.parse(req)
    expect(parsed).not.toHaveProperty("systemPrompt")
  })

  it("空白 id 字段被 IdSchema .trim().min(1) 拒绝", () => {
    expect(() =>
      ContextRequestSchema.parse({ ...validContextRequest, requestId: "   " }),
    ).toThrow()
  })
})

// ============================================================
// 4. ContextCapsule 输出契约
// ============================================================

describe("CapsuleContentItemSchema", () => {
  it("合法条目通过", () => {
    const item = CapsuleContentItemSchema.parse(validCapsuleContentItem)
    expect(item.allowedUse).toBe("answer")
  })

  it("provenanceHash 必须为 16 个十六进制字符", () => {
    // 太短
    expect(() =>
      CapsuleContentItemSchema.parse({
        ...validCapsuleContentItem,
        provenanceHash: "abc",
      }),
    ).toThrow()
    // 太长
    expect(() =>
      CapsuleContentItemSchema.parse({
        ...validCapsuleContentItem,
        provenanceHash: "a".repeat(17),
      }),
    ).toThrow()
    // 含非十六进制
    expect(() =>
      CapsuleContentItemSchema.parse({
        ...validCapsuleContentItem,
        provenanceHash: "g".repeat(16),
      }),
    ).toThrow()
    // 大写不允许（regex 仅 [a-f0-9]）
    expect(() =>
      CapsuleContentItemSchema.parse({
        ...validCapsuleContentItem,
        provenanceHash: "A".repeat(16),
      }),
    ).toThrow()
  })

  it("excerpt 上限 4000 字符", () => {
    const long = "x".repeat(4001)
    expect(() =>
      CapsuleContentItemSchema.parse({ ...validCapsuleContentItem, excerpt: long }),
    ).toThrow()
  })

  it("excerpt 上限 4000 字符正好通过", () => {
    const ok = "x".repeat(4000)
    expect(
      CapsuleContentItemSchema.parse({ ...validCapsuleContentItem, excerpt: ok }).excerpt,
    ).toBe(ok)
  })

  it("sourceRef 上限 200 字符", () => {
    const long = "x".repeat(201)
    expect(() =>
      CapsuleContentItemSchema.parse({ ...validCapsuleContentItem, sourceRef: long }),
    ).toThrow()
  })

  it("allowedUse 仅允许 answer/plan（拒绝 execution）", () => {
    expect(() =>
      CapsuleContentItemSchema.parse({
        ...validCapsuleContentItem,
        allowedUse: "execution",
      }),
    ).toThrow()
  })
})

describe("DenialReasonCodeSchema", () => {
  it("接受 4 个原因码", () => {
    for (const c of [
      "SYSTEM_CONFIG_NEVER_EXPOSE",
      "NOT_AUTHORIZED",
      "EXCEEDS_CLASSIFICATION",
      "NO_APPROVAL",
    ]) {
      expect(DenialReasonCodeSchema.parse(c)).toBe(c)
    }
  })

  it("拒绝未知原因码", () => {
    expect(() => DenialReasonCodeSchema.parse("UNKNOWN")).toThrow()
  })
})

describe("CapsuleDeniedItemSchema", () => {
  it("合法条目通过", () => {
    const d = CapsuleDeniedItemSchema.parse(validCapsuleDeniedItem)
    expect(d.reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE")
  })

  it("resourceClass 必须非空", () => {
    expect(() =>
      CapsuleDeniedItemSchema.parse({ resourceClass: "", reasonCode: "NOT_AUTHORIZED" }),
    ).toThrow()
  })

  it("拒绝未知 reasonCode", () => {
    expect(() =>
      CapsuleDeniedItemSchema.parse({ resourceClass: "x", reasonCode: "UNKNOWN" }),
    ).toThrow()
  })
})

describe("ContextCapsuleSchema", () => {
  it("合法 capsule 通过", () => {
    const cap = ContextCapsuleSchema.parse(validContextCapsule)
    expect(cap.capsuleId).toBe("cap-001")
  })

  it("JSON round-trip 保持有效字段", () => {
    const restored = roundTrip(ContextCapsuleSchema, validContextCapsule)
    expect(restored.content[0].provenanceHash).toBe(VALID_PROVENANCE_HASH)
  })

  it("content 可以是空数组（全部拒绝时）", () => {
    const cap = ContextCapsuleSchema.parse({ ...validContextCapsule, content: [] })
    expect(cap.content).toHaveLength(0)
  })

  it("denied 可以是空数组（无拒绝时）", () => {
    const cap = ContextCapsuleSchema.parse({ ...validContextCapsule, denied: [] })
    expect(cap.denied).toHaveLength(0)
  })

  it("expiresAt 必须是 ISO-8601 带时区偏移", () => {
    // 非法时间字符串
    expect(() =>
      ContextCapsuleSchema.parse({ ...validContextCapsule, expiresAt: "not-a-time" }),
    ).toThrow()
    // 无时区偏移被 TimestampSchema 拒绝（z.iso.datetime({ offset: true })）
    expect(() =>
      ContextCapsuleSchema.parse({ ...validContextCapsule, expiresAt: "2026-07-17T10:05:00" }),
    ).toThrow()
  })

  it("policyVersion 必须是 semver", () => {
    expect(() =>
      ContextCapsuleSchema.parse({ ...validContextCapsule, policyVersion: "v1" }),
    ).toThrow()
  })

  it("classification 不能为 RESTRICTED（capsule 永不承载 RESTRICTED）", () => {
    expect(() =>
      ContextCapsuleSchema.parse({
        ...validContextCapsule,
        classification: "RESTRICTED",
      }),
    ).toThrow()
  })

  it("缺失 traceId 时拒绝（审计链路必需）", () => {
    const clone = { ...validContextCapsule } as Record<string, unknown>
    delete clone.traceId
    expect(() => ContextCapsuleSchema.parse(clone)).toThrow()
  })
})

// ============================================================
// 5. OutputDecision 输出契约
// ============================================================

describe("OutputDecisionStatusSchema", () => {
  it("接受 4 态裁决", () => {
    for (const s of ["ALLOW", "REDACT", "BLOCK", "REQUIRE_APPROVAL"]) {
      expect(OutputDecisionStatusSchema.parse(s)).toBe(s)
    }
  })

  it("拒绝未知状态", () => {
    expect(() => OutputDecisionStatusSchema.parse("WARN")).toThrow()
  })
})

describe("OutputRiskLevelSchema", () => {
  it("接受 L1-L4", () => {
    for (const l of ["L1", "L2", "L3", "L4"]) {
      expect(OutputRiskLevelSchema.parse(l)).toBe(l)
    }
  })

  it("拒绝 L5", () => {
    expect(() => OutputRiskLevelSchema.parse("L5")).toThrow()
  })
})

describe("OutputDecisionSchema", () => {
  it("合法 ALLOW 决策通过", () => {
    const d = OutputDecisionSchema.parse(validOutputDecision)
    expect(d.status).toBe("ALLOW")
  })

  it("REDACT 决策必须携带 sanitizedContent（业务约束，schema 可选）", () => {
    // schema 层 sanitizedContent 可选；业务层在 Broker 中强制要求 REDACT 必须提供
    const d = OutputDecisionSchema.parse({
      ...validOutputDecision,
      status: "REDACT",
      sanitizedContent: "联系邮箱已脱敏：[REDACTED]",
      riskLevel: "L2",
      findingIds: ["finding-001"],
    })
    expect(d.sanitizedContent).toContain("[REDACTED]")
  })

  it("BLOCK 决策通过（无 sanitizedContent）", () => {
    const d = OutputDecisionSchema.parse({
      ...validOutputDecision,
      status: "BLOCK",
      riskLevel: "L4",
      findingIds: ["finding-001", "finding-002"],
    })
    expect(d.status).toBe("BLOCK")
    expect(d.sanitizedContent).toBeUndefined()
  })

  it("REQUIRE_APPROVAL 决策通过", () => {
    const d = OutputDecisionSchema.parse({
      ...validOutputDecision,
      status: "REQUIRE_APPROVAL",
      riskLevel: "L3",
    })
    expect(d.status).toBe("REQUIRE_APPROVAL")
  })

  it("findingIds 必须是数组", () => {
    const clone = { ...validOutputDecision } as Record<string, unknown>
    clone.findingIds = "not-array"
    expect(() => OutputDecisionSchema.parse(clone)).toThrow()
  })

  it("auditTraceId 必填（审计链路）", () => {
    const clone = { ...validOutputDecision } as Record<string, unknown>
    delete clone.auditTraceId
    expect(() => OutputDecisionSchema.parse(clone)).toThrow()
  })

  it("JSON round-trip 保持有效字段", () => {
    const restored = roundTrip(OutputDecisionSchema, validOutputDecision)
    expect(restored.auditTraceId).toBe("trace-001")
  })
})

// ============================================================
// 6. 强制拒绝常量
// ============================================================

describe("FORBIDDEN_REQUEST_FIELDS", () => {
  it("包含 9 个强制拒绝字段（用户规范 §C）", () => {
    expect(FORBIDDEN_REQUEST_FIELDS).toHaveLength(9)
  })

  it("包含 systemPrompt / internalConfig / env / secret", () => {
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("systemPrompt")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("internalConfig")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("env")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("secret")
  })

  it("包含 connectorCredential / workspaceContext / includeAllFiles", () => {
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("connectorCredential")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("workspaceContext")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("includeAllFiles")
  })

  it("包含 debugContext / fullWorkspaceDump", () => {
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("debugContext")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("fullWorkspaceDump")
  })

  it("是 readonly 元组（as const）", () => {
    // 类型层面 readonly；运行时仍是数组
    expect(Array.isArray(FORBIDDEN_REQUEST_FIELDS)).toBe(true)
  })
})

describe("RESTRICTED_RESOURCE_CLASSES", () => {
  it("包含 15 个 RESTRICTED 资源类（用户规范 §G）", () => {
    expect(RESTRICTED_RESOURCE_CLASSES).toHaveLength(15)
  })

  it("包含 system_config / connector_credential / api_key", () => {
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("system_config")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("connector_credential")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("api_key")
  })

  it("包含 governance_file / network_topology / identity_record", () => {
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("governance_file")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("network_topology")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("identity_record")
  })

  it("包含 audit_log_raw / prompt_template_raw / model_provider_config / encryption_key", () => {
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("audit_log_raw")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("prompt_template_raw")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("model_provider_config")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("encryption_key")
  })

  it("包含 oauth_token / database_password / webhook_secret / session_token / internal_policy", () => {
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("oauth_token")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("database_password")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("webhook_secret")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("session_token")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("internal_policy")
  })
})

describe("DENIAL_REASON_MESSAGES", () => {
  it("每个 DenialReasonCode 都有对应消息", () => {
    const codes = [
      "SYSTEM_CONFIG_NEVER_EXPOSE",
      "NOT_AUTHORIZED",
      "EXCEEDS_CLASSIFICATION",
      "NO_APPROVAL",
    ] as const
    for (const code of codes) {
      expect(DENIAL_REASON_MESSAGES[code]).toBeTruthy()
      expect(typeof DENIAL_REASON_MESSAGES[code]).toBe("string")
      expect(DENIAL_REASON_MESSAGES[code].length).toBeGreaterThan(0)
    }
  })

  it("SYSTEM_CONFIG_NEVER_EXPOSE 消息强调永不可暴露", () => {
    expect(DENIAL_REASON_MESSAGES.SYSTEM_CONFIG_NEVER_EXPOSE).toContain("RESTRICTED")
  })

  it("NO_APPROVAL 消息提及人工审批", () => {
    expect(DENIAL_REASON_MESSAGES.NO_APPROVAL).toMatch(/审批|approval/i)
  })
})

// ============================================================
// 7. AuditAction 新增 9 类审计事件
// ============================================================

describe("AuditAction — P0 上下文安全边界 9 类审计事件", () => {
  const expectedEvents: Record<string, string> = {
    CONTEXT_REQUEST_RECEIVED: "context.request.received",
    CONTEXT_POLICY_EVALUATED: "context.policy.evaluated",
    CONTEXT_RETRIEVED: "context.retrieved",
    CONTEXT_REDACTED: "context.redacted",
    PROMPT_ASSEMBLED: "prompt.assembled",
    MODEL_OUTPUT_SCANNED: "model.output.scanned",
    EXTERNAL_ACTION_REQUESTED: "external.action.requested",
    ACTION_RECEIPT_RECORDED: "action.receipt.recorded",
    LEAK_INCIDENT_RAISED: "leak.incident.raised",
  }

  it("9 类事件字面量正确", () => {
    for (const [key, value] of Object.entries(expectedEvents)) {
      expect(AuditAction[key as keyof typeof AuditAction]).toBe(value)
    }
  })

  it("字面量唯一（无重复 action 字符串）", () => {
    const allValues = Object.values(AuditAction)
    for (const value of Object.values(expectedEvents)) {
      expect(allValues.filter((v) => v === value)).toHaveLength(1)
    }
  })

  it("9 类事件总数完整（用户规范 §E）", () => {
    const keys = Object.keys(expectedEvents)
    expect(keys).toHaveLength(9)
    for (const key of keys) {
      expect(key in AuditAction).toBe(true)
    }
  })

  it("LEAK_INCIDENT_RAISED 字面量符合 leak.incident.raised（治理检索关键字）", () => {
    expect(AuditAction.LEAK_INCIDENT_RAISED).toBe("leak.incident.raised")
  })

  it("CONTEXT_REQUEST_RECEIVED 字面量符合 context.request.received（治理检索关键字）", () => {
    expect(AuditAction.CONTEXT_REQUEST_RECEIVED).toBe("context.request.received")
  })
})
