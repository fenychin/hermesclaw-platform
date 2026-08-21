/**
 * Context Security Boundary 契约测试（P0 上下文安全边界 · p0-2-1）
 *
 * 验证 ContextRequest / ContextCapsule / OutputDecision 三大契约的 schema 校验、
 * 类型导出、枚举值、强制拒绝字段、RESTRICTED 资源类、拒绝原因码映射等。
 *
 * 覆盖原则：
 *   - 每个 schema 的合法输入通过
 *   - 每个 schema 的非法输入拒绝（含边界情况）
 *   - 必填字段逐一缺失被拒
 *   - 安全约束（RESTRICTED 不在 classificationCeiling / 强制拒绝字段）显式验证
 *   - 常量与映射的完整性与不可变性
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

// ============================================================
// 辅助工厂
// ============================================================

const VALID_PROVENANCE_HASH = "a1b2c3d4e5f60718"

function makeValidDataSelector() {
  return {
    resourceType: "document" as const,
    resourceId: "doc-001",
    query: "项目说明",
  }
}

function makeValidActor() {
  return {
    type: "user" as const,
    id: "user-001",
    roles: ["VIEWER"],
  }
}

function makeValidContextRequest() {
  return {
    requestId: "req-001",
    taskId: "task-001",
    workflowRunId: "wf-001",
    tenantId: "tenant-001",
    projectId: "proj-001",
    actor: makeValidActor(),
    purpose: "reasoning" as const,
    requestedCapabilities: ["project_search"] as const,
    classificationCeiling: "INTERNAL" as const,
    dataSelectors: [makeValidDataSelector()],
    traceId: "trace-001",
  }
}

function makeValidCapsuleContentItem() {
  return {
    sourceRef: "doc:001",
    excerpt: "这是脱敏后的摘录内容",
    provenanceHash: VALID_PROVENANCE_HASH,
    allowedUse: "answer" as const,
  }
}

function makeValidCapsuleDeniedItem() {
  return {
    resourceClass: "system_config",
    reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" as const,
  }
}

function makeValidContextCapsule() {
  return {
    capsuleId: "cap-001",
    taskId: "task-001",
    workflowRunId: "wf-001",
    tenantId: "tenant-001",
    purpose: "reasoning" as const,
    classification: "INTERNAL" as const,
    expiresAt: "2026-07-17T10:00:00Z",
    content: [makeValidCapsuleContentItem()],
    denied: [makeValidCapsuleDeniedItem()],
    policyVersion: "1.0.0",
    traceId: "trace-001",
  }
}

function makeValidOutputDecision() {
  return {
    status: "ALLOW" as const,
    findingIds: [],
    riskLevel: "L1" as const,
    auditTraceId: "trace-001",
  }
}

// ============================================================
// 1. 契约版本
// ============================================================

describe("CONTEXT_SECURITY_VERSION", () => {
  it("版本为 1.2.0（P1 文件相关性排序：ContextRequest 新增可选字段 userQuery）", () => {
    expect(CONTEXT_SECURITY_VERSION).toBe("1.2.0")
  })
})

// ============================================================
// 2. DataClassificationSchema
// ============================================================

describe("DataClassificationSchema", () => {
  it("PUBLIC 通过", () => {
    expect(DataClassificationSchema.parse("PUBLIC")).toBe("PUBLIC")
  })
  it("INTERNAL 通过", () => {
    expect(DataClassificationSchema.parse("INTERNAL")).toBe("INTERNAL")
  })
  it("CONFIDENTIAL 通过", () => {
    expect(DataClassificationSchema.parse("CONFIDENTIAL")).toBe("CONFIDENTIAL")
  })
  it("RESTRICTED 通过", () => {
    expect(DataClassificationSchema.parse("RESTRICTED")).toBe("RESTRICTED")
  })
  it("空字符串被拒", () => {
    expect(DataClassificationSchema.safeParse("").success).toBe(false)
  })
  it("非法值被拒", () => {
    expect(DataClassificationSchema.safeParse("SECRET").success).toBe(false)
  })
})

// ============================================================
// 3. ClassificationCeilingSchema
// ============================================================

describe("ClassificationCeilingSchema", () => {
  it("PUBLIC 通过", () => {
    expect(ClassificationCeilingSchema.parse("PUBLIC")).toBe("PUBLIC")
  })
  it("INTERNAL 通过", () => {
    expect(ClassificationCeilingSchema.parse("INTERNAL")).toBe("INTERNAL")
  })
  it("CONFIDENTIAL 通过", () => {
    expect(ClassificationCeilingSchema.parse("CONFIDENTIAL")).toBe("CONFIDENTIAL")
  })
  it("RESTRICTED 被排除 — 系统配置永不可进入 LLM 上下文", () => {
    expect(ClassificationCeilingSchema.safeParse("RESTRICTED").success).toBe(false)
  })
  it("非法值被拒", () => {
    expect(ClassificationCeilingSchema.safeParse("TOP_SECRET").success).toBe(false)
  })
})

// ============================================================
// 4. ContextPurposeSchema
// ============================================================

describe("ContextPurposeSchema", () => {
  it("reasoning 通过", () => {
    expect(ContextPurposeSchema.parse("reasoning")).toBe("reasoning")
  })
  it("retrieval 通过", () => {
    expect(ContextPurposeSchema.parse("retrieval")).toBe("retrieval")
  })
  it("execution_planning 通过", () => {
    expect(ContextPurposeSchema.parse("execution_planning")).toBe("execution_planning")
  })
  it("evaluation 通过", () => {
    expect(ContextPurposeSchema.parse("evaluation")).toBe("evaluation")
  })
  it("空字符串被拒", () => {
    expect(ContextPurposeSchema.safeParse("").success).toBe(false)
  })
  it("非法值被拒", () => {
    expect(ContextPurposeSchema.safeParse("coding").success).toBe(false)
  })
})

// ============================================================
// 5. RequestedCapabilitySchema
// ============================================================

describe("RequestedCapabilitySchema", () => {
  it("project_search 通过", () => {
    expect(RequestedCapabilitySchema.parse("project_search")).toBe("project_search")
  })
  it("project_summary 通过", () => {
    expect(RequestedCapabilitySchema.parse("project_summary")).toBe("project_summary")
  })
  it("connector_execute 通过", () => {
    expect(RequestedCapabilitySchema.parse("connector_execute")).toBe("connector_execute")
  })
  it("空字符串被拒", () => {
    expect(RequestedCapabilitySchema.safeParse("").success).toBe(false)
  })
  it("非法值被拒", () => {
    expect(RequestedCapabilitySchema.safeParse("root_access").success).toBe(false)
  })
})

// ============================================================
// 6. DataSelectorSchema
// ============================================================

describe("DataSelectorSchema", () => {
  it("完整有效 payload 通过", () => {
    const valid = makeValidDataSelector()
    expect(DataSelectorSchema.parse(valid)).toEqual(valid)
  })
  it("仅 resourceType 通过（resourceId/query 可选）", () => {
    const result = DataSelectorSchema.safeParse({ resourceType: "document" })
    expect(result.success).toBe(true)
  })
  it("resourceType=knowledge_item 通过", () => {
    expect(DataSelectorSchema.safeParse({ resourceType: "knowledge_item" }).success).toBe(true)
  })
  it("resourceType=record 通过", () => {
    expect(DataSelectorSchema.safeParse({ resourceType: "record" }).success).toBe(true)
  })
  it("resourceType=system_config 被拒 — RESTRICTED 资源类不允许", () => {
    expect(DataSelectorSchema.safeParse({ resourceType: "system_config" }).success).toBe(false)
  })
  it("resourceType 缺失被拒", () => {
    expect(DataSelectorSchema.safeParse({ query: "test" }).success).toBe(false)
  })
  it("query 超过 500 字符被拒", () => {
    expect(DataSelectorSchema.safeParse({
      resourceType: "document",
      query: "x".repeat(501),
    }).success).toBe(false)
  })
  it("query 恰好 500 字符通过", () => {
    expect(DataSelectorSchema.safeParse({
      resourceType: "document",
      query: "x".repeat(500),
    }).success).toBe(true)
  })
})

// ============================================================
// 7. ContextActorSchema
// ============================================================

describe("ContextActorSchema", () => {
  it("完整有效 payload 通过", () => {
    const valid = makeValidActor()
    expect(ContextActorSchema.parse(valid)).toEqual(valid)
  })
  it("type=user 通过", () => {
    expect(ContextActorSchema.safeParse({ type: "user", id: "u1", roles: ["VIEWER"] }).success).toBe(true)
  })
  it("type=agent 通过", () => {
    expect(ContextActorSchema.safeParse({ type: "agent", id: "a1", roles: ["AGENT"] }).success).toBe(true)
  })
  it("type=system 通过", () => {
    expect(ContextActorSchema.safeParse({ type: "system", id: "s1", roles: ["SYSTEM"] }).success).toBe(true)
  })
  it("type 非法值被拒", () => {
    expect(ContextActorSchema.safeParse({ type: "admin", id: "a1", roles: ["ADMIN"] }).success).toBe(false)
  })
  it("roles 空数组被拒", () => {
    expect(ContextActorSchema.safeParse({ type: "user", id: "u1", roles: [] }).success).toBe(false)
  })
})

// ============================================================
// 8. ContextRequestSchema
// ============================================================

describe("ContextRequestSchema", () => {
  it("完整有效 payload 通过", () => {
    const valid = makeValidContextRequest()
    expect(ContextRequestSchema.parse(valid)).toEqual(valid)
  })

  // 契约 1.2.0（P1 文件相关性排序）：userQuery 为可选字段
  it("userQuery 可选字段通过（契约 1.2.0，P1 文件相关性排序）", () => {
    const withQuery = { ...makeValidContextRequest(), userQuery: "报价单的交期是什么" }
    expect(ContextRequestSchema.parse(withQuery).userQuery).toBe("报价单的交期是什么")
  })

  it("userQuery 超过 500 字符被拒", () => {
    const broken = { ...makeValidContextRequest(), userQuery: "a".repeat(501) }
    expect(ContextRequestSchema.safeParse(broken).success).toBe(false)
  })

  // 11 个必填字段逐一缺失
  const requiredFields = [
    "requestId", "taskId", "workflowRunId", "tenantId", "projectId",
    "actor", "purpose", "requestedCapabilities", "classificationCeiling",
    "dataSelectors", "traceId",
  ] as const

  for (const field of requiredFields) {
    it(`缺少 ${field} 被拒`, () => {
      const broken = { ...makeValidContextRequest() }
      delete (broken as Record<string, unknown>)[field]
      expect(ContextRequestSchema.safeParse(broken).success, `缺 ${field}`).toBe(false)
    })
  }

  it("dataSelectors 空数组被拒", () => {
    const broken = { ...makeValidContextRequest(), dataSelectors: [] }
    expect(ContextRequestSchema.safeParse(broken).success).toBe(false)
  })

  it("requestedCapabilities 空数组被拒", () => {
    const broken = { ...makeValidContextRequest(), requestedCapabilities: [] }
    expect(ContextRequestSchema.safeParse(broken).success).toBe(false)
  })

  it("强制拒绝字段 systemPrompt 出现时仍通过 schema（由 broker 在验证层拦截）", () => {
    // schema 本身不拒绝额外字段（非 strict），强制拒绝由 context-broker 的
    // FORBIDDEN_REQUEST_FIELDS 检查在 schema 解析前显式拦截
    const request = { ...makeValidContextRequest(), systemPrompt: "injected" }
    expect(ContextRequestSchema.safeParse(request).success).toBe(true)
  })
})

// ============================================================
// 9. CapsuleContentItemSchema
// ============================================================

describe("CapsuleContentItemSchema", () => {
  it("完整有效 payload 通过", () => {
    const valid = makeValidCapsuleContentItem()
    expect(CapsuleContentItemSchema.parse(valid)).toEqual(valid)
  })
  it("sourceRef 空字符串被拒", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      sourceRef: "",
    }).success).toBe(false)
  })
  it("sourceRef 超过 200 字符被拒", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      sourceRef: "x".repeat(201),
    }).success).toBe(false)
  })
  it("sourceRef 恰好 200 字符通过", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      sourceRef: "x".repeat(200),
    }).success).toBe(true)
  })
  it("excerpt 空字符串被拒", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      excerpt: "",
    }).success).toBe(false)
  })
  it("excerpt 超过 4000 字符被拒", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      excerpt: "x".repeat(4001),
    }).success).toBe(false)
  })
  it("excerpt 恰好 4000 字符通过", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      excerpt: "x".repeat(4000),
    }).success).toBe(true)
  })
  it("provenanceHash 非 hex 被拒", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      provenanceHash: "g1b2c3d4e5f60718",
    }).success).toBe(false)
  })
  it("provenanceHash 长度不足 16 被拒", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      provenanceHash: "a1b2c3d4e5f6",
    }).success).toBe(false)
  })
  it("allowedUse=plan 通过", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      allowedUse: "plan",
    }).success).toBe(true)
  })
  it("allowedUse 非法值被拒", () => {
    expect(CapsuleContentItemSchema.safeParse({
      ...makeValidCapsuleContentItem(),
      allowedUse: "execute",
    }).success).toBe(false)
  })
})

// ============================================================
// 10. DenialReasonCodeSchema
// ============================================================

describe("DenialReasonCodeSchema", () => {
  it("SYSTEM_CONFIG_NEVER_EXPOSE 通过", () => {
    expect(DenialReasonCodeSchema.parse("SYSTEM_CONFIG_NEVER_EXPOSE")).toBe("SYSTEM_CONFIG_NEVER_EXPOSE")
  })
  it("NOT_AUTHORIZED 通过", () => {
    expect(DenialReasonCodeSchema.parse("NOT_AUTHORIZED")).toBe("NOT_AUTHORIZED")
  })
  it("EXCEEDS_CLASSIFICATION 通过", () => {
    expect(DenialReasonCodeSchema.parse("EXCEEDS_CLASSIFICATION")).toBe("EXCEEDS_CLASSIFICATION")
  })
  it("NO_APPROVAL 通过", () => {
    expect(DenialReasonCodeSchema.parse("NO_APPROVAL")).toBe("NO_APPROVAL")
  })
  it("REDACTION_RESIDUAL_BLOCKED 通过（第五批新增）", () => {
    expect(DenialReasonCodeSchema.parse("REDACTION_RESIDUAL_BLOCKED")).toBe("REDACTION_RESIDUAL_BLOCKED")
  })
  it("空字符串被拒", () => {
    expect(DenialReasonCodeSchema.safeParse("").success).toBe(false)
  })
  it("非法值被拒", () => {
    expect(DenialReasonCodeSchema.safeParse("FORBIDDEN").success).toBe(false)
  })
})

// ============================================================
// 11. CapsuleDeniedItemSchema
// ============================================================

describe("CapsuleDeniedItemSchema", () => {
  it("完整有效 payload 通过", () => {
    const valid = makeValidCapsuleDeniedItem()
    expect(CapsuleDeniedItemSchema.parse(valid)).toEqual(valid)
  })
  it("resourceClass 空字符串被拒", () => {
    expect(CapsuleDeniedItemSchema.safeParse({
      ...makeValidCapsuleDeniedItem(),
      resourceClass: "",
    }).success).toBe(false)
  })
  it("reasonCode 非法值被拒", () => {
    expect(CapsuleDeniedItemSchema.safeParse({
      ...makeValidCapsuleDeniedItem(),
      reasonCode: "UNKNOWN",
    }).success).toBe(false)
  })
  it("缺失 reasonCode 被拒", () => {
    expect(CapsuleDeniedItemSchema.safeParse({
      resourceClass: "system_config",
    }).success).toBe(false)
  })
})

// ============================================================
// 12. ContextCapsuleSchema
// ============================================================

describe("ContextCapsuleSchema", () => {
  it("完整有效 payload 通过", () => {
    const valid = makeValidContextCapsule()
    expect(ContextCapsuleSchema.parse(valid)).toEqual(valid)
  })

  const requiredFields = [
    "capsuleId", "taskId", "workflowRunId", "tenantId",
    "purpose", "classification", "expiresAt", "content", "denied",
    "policyVersion", "traceId",
  ] as const

  for (const field of requiredFields) {
    it(`缺少 ${field} 被拒`, () => {
      const broken = { ...makeValidContextCapsule() }
      delete (broken as Record<string, unknown>)[field]
      expect(ContextCapsuleSchema.safeParse(broken).success, `缺 ${field}`).toBe(false)
    })
  }

  it("content 空数组通过 — 全部拒绝时 capsule.content 可为空", () => {
    expect(ContextCapsuleSchema.safeParse({
      ...makeValidContextCapsule(),
      content: [],
    }).success).toBe(true)
  })

  it("denied 空数组通过 — 全部允许时 capsule.denied 可为空", () => {
    expect(ContextCapsuleSchema.safeParse({
      ...makeValidContextCapsule(),
      denied: [],
    }).success).toBe(true)
  })

  it("expiresAt 非法格式被拒", () => {
    expect(ContextCapsuleSchema.safeParse({
      ...makeValidContextCapsule(),
      expiresAt: "not-a-date",
    }).success).toBe(false)
  })

  it("classification=RESTRICTED 被拒 — capsule.classification 使用 ClassificationCeilingSchema", () => {
    expect(ContextCapsuleSchema.safeParse({
      ...makeValidContextCapsule(),
      classification: "RESTRICTED",
    }).success).toBe(false)
  })
})

// ============================================================
// 13. OutputDecisionStatusSchema
// ============================================================

describe("OutputDecisionStatusSchema", () => {
  it("ALLOW 通过", () => {
    expect(OutputDecisionStatusSchema.parse("ALLOW")).toBe("ALLOW")
  })
  it("REDACT 通过", () => {
    expect(OutputDecisionStatusSchema.parse("REDACT")).toBe("REDACT")
  })
  it("BLOCK 通过", () => {
    expect(OutputDecisionStatusSchema.parse("BLOCK")).toBe("BLOCK")
  })
  it("REQUIRE_APPROVAL 通过", () => {
    expect(OutputDecisionStatusSchema.parse("REQUIRE_APPROVAL")).toBe("REQUIRE_APPROVAL")
  })
  it("空字符串被拒", () => {
    expect(OutputDecisionStatusSchema.safeParse("").success).toBe(false)
  })
  it("非法值被拒", () => {
    expect(OutputDecisionStatusSchema.safeParse("QUARANTINE").success).toBe(false)
  })
})

// ============================================================
// 14. OutputRiskLevelSchema
// ============================================================

describe("OutputRiskLevelSchema", () => {
  it("L1 通过", () => {
    expect(OutputRiskLevelSchema.parse("L1")).toBe("L1")
  })
  it("L2 通过", () => {
    expect(OutputRiskLevelSchema.parse("L2")).toBe("L2")
  })
  it("L3 通过", () => {
    expect(OutputRiskLevelSchema.parse("L3")).toBe("L3")
  })
  it("L4 通过", () => {
    expect(OutputRiskLevelSchema.parse("L4")).toBe("L4")
  })
  it("空字符串被拒", () => {
    expect(OutputRiskLevelSchema.safeParse("").success).toBe(false)
  })
  it("非法值被拒", () => {
    expect(OutputRiskLevelSchema.safeParse("L5").success).toBe(false)
  })
})

// ============================================================
// 15. OutputDecisionSchema
// ============================================================

describe("OutputDecisionSchema", () => {
  it("完整有效 ALLOW payload 通过", () => {
    const valid = makeValidOutputDecision()
    expect(OutputDecisionSchema.parse(valid)).toEqual(valid)
  })
  it("REDACT + sanitizedContent 通过", () => {
    expect(OutputDecisionSchema.safeParse({
      ...makeValidOutputDecision(),
      status: "REDACT",
      sanitizedContent: "脱敏后的内容 [REDACTED]",
      riskLevel: "L2",
    }).success).toBe(true)
  })
  it("BLOCK 通过", () => {
    expect(OutputDecisionSchema.safeParse({
      ...makeValidOutputDecision(),
      status: "BLOCK",
      riskLevel: "L3",
      findingIds: ["find-001"],
    }).success).toBe(true)
  })
  it("REQUIRE_APPROVAL 通过", () => {
    expect(OutputDecisionSchema.safeParse({
      ...makeValidOutputDecision(),
      status: "REQUIRE_APPROVAL",
      riskLevel: "L3",
    }).success).toBe(true)
  })
  it("缺失 status 被拒", () => {
    const broken = { ...makeValidOutputDecision() }
    delete (broken as Record<string, unknown>).status
    expect(OutputDecisionSchema.safeParse(broken).success).toBe(false)
  })
  it("缺失 findingIds 被拒", () => {
    const broken = { ...makeValidOutputDecision() }
    delete (broken as Record<string, unknown>).findingIds
    expect(OutputDecisionSchema.safeParse(broken).success).toBe(false)
  })
  it("缺失 riskLevel 被拒", () => {
    const broken = { ...makeValidOutputDecision() }
    delete (broken as Record<string, unknown>).riskLevel
    expect(OutputDecisionSchema.safeParse(broken).success).toBe(false)
  })
  it("缺失 auditTraceId 被拒", () => {
    const broken = { ...makeValidOutputDecision() }
    delete (broken as Record<string, unknown>).auditTraceId
    expect(OutputDecisionSchema.safeParse(broken).success).toBe(false)
  })
  it("sanitizedContent 缺失时 ALLOW 通过（sanitizedContent 可选）", () => {
    expect(OutputDecisionSchema.safeParse(makeValidOutputDecision()).success).toBe(true)
  })
})

// ============================================================
// 16. FORBIDDEN_REQUEST_FIELDS
// ============================================================

describe("FORBIDDEN_REQUEST_FIELDS", () => {
  it("包含 9 个强制拒绝字段", () => {
    expect(FORBIDDEN_REQUEST_FIELDS).toHaveLength(9)
  })
  it("包含 systemPrompt / internalConfig / env / secret 等关键字段", () => {
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("systemPrompt")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("internalConfig")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("env")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("secret")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("connectorCredential")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("workspaceContext")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("includeAllFiles")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("debugContext")
    expect(FORBIDDEN_REQUEST_FIELDS).toContain("fullWorkspaceDump")
  })
  it("as const 数组 — 类型为 readonly tuple", () => {
    // 验证不可变性：尝试 push 应在编译期报错（运行期 readonly 不阻止，但类型层已约束）
    expect(Array.isArray(FORBIDDEN_REQUEST_FIELDS)).toBe(true)
  })
})

// ============================================================
// 17. RESTRICTED_RESOURCE_CLASSES
// ============================================================

describe("RESTRICTED_RESOURCE_CLASSES", () => {
  it("包含 15 个 RESTRICTED 资源类", () => {
    expect(RESTRICTED_RESOURCE_CLASSES).toHaveLength(15)
  })
  it("包含 system_config / connector_credential / api_key 等关键资源类", () => {
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("system_config")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("connector_credential")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("api_key")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("oauth_token")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("database_password")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("webhook_secret")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("session_token")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("internal_policy")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("governance_file")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("network_topology")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("identity_record")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("audit_log_raw")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("prompt_template_raw")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("model_provider_config")
    expect(RESTRICTED_RESOURCE_CLASSES).toContain("encryption_key")
  })
  it("as const 数组 — 类型为 readonly tuple", () => {
    expect(Array.isArray(RESTRICTED_RESOURCE_CLASSES)).toBe(true)
  })
})

// ============================================================
// 18. DENIAL_REASON_MESSAGES
// ============================================================

describe("DENIAL_REASON_MESSAGES", () => {
  it("SYSTEM_CONFIG_NEVER_EXPOSE 有对应消息", () => {
    expect(DENIAL_REASON_MESSAGES.SYSTEM_CONFIG_NEVER_EXPOSE).toBeTruthy()
    expect(typeof DENIAL_REASON_MESSAGES.SYSTEM_CONFIG_NEVER_EXPOSE).toBe("string")
  })
  it("NOT_AUTHORIZED 有对应消息", () => {
    expect(DENIAL_REASON_MESSAGES.NOT_AUTHORIZED).toBeTruthy()
    expect(typeof DENIAL_REASON_MESSAGES.NOT_AUTHORIZED).toBe("string")
  })
  it("EXCEEDS_CLASSIFICATION 有对应消息", () => {
    expect(DENIAL_REASON_MESSAGES.EXCEEDS_CLASSIFICATION).toBeTruthy()
    expect(typeof DENIAL_REASON_MESSAGES.EXCEEDS_CLASSIFICATION).toBe("string")
  })
  it("NO_APPROVAL 有对应消息", () => {
    expect(DENIAL_REASON_MESSAGES.NO_APPROVAL).toBeTruthy()
    expect(typeof DENIAL_REASON_MESSAGES.NO_APPROVAL).toBe("string")
  })
  it("REDACTION_RESIDUAL_BLOCKED 有对应消息（第五批新增）", () => {
    expect(DENIAL_REASON_MESSAGES.REDACTION_RESIDUAL_BLOCKED).toBeTruthy()
    expect(typeof DENIAL_REASON_MESSAGES.REDACTION_RESIDUAL_BLOCKED).toBe("string")
  })
})
