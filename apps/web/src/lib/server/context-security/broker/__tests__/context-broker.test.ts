/**
 * Context Broker 核心编排器单元测试（P0 第二批架构修复）
 *
 * 覆盖：
 * 1. request-validator —— schema + 强制拒绝字段 + 熔断器联动
 * 2. policy-engine —— RESTRICTED 资源 / 禁止路径 / 治理文件 / 分级 / 授权
 * 3. retrieval-planner —— retriever 成功/失败/null + RESTRICTED 二次扫描
 * 4. redaction-engine —— 长度限制 / RESTRICTED 值替换 / 字段赋值脱敏
 * 5. capsule-builder —— 5 分钟 TTL / 字段完整 / capsuleId
 * 6. broker orchestrator —— 完整 pipeline / Fail Closed / 审计 hooks
 *
 * Fail Closed 核心断言：
 *   - 熔断器 tripped → 空 capsule
 *   - 请求无效 → 空 capsule
 *   - retriever 异常 → 该 selector denied，其他 selector 仍返回
 *   - 任何场景都不返回原始 RESTRICTED 数据
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHash } from "node:crypto";
import {
  validateContextRequest,
  evaluatePolicy,
  executeRetrieval,
  redactRetrievedItems,
  buildCapsule,
  buildContextCapsule,
  ContextRequestValidationError,
  type ContextRetriever,
  type RetrievalContext,
} from "../context-broker";
import type { ContextRequest, ContextCapsule } from "@hermesclaw/event-contracts";

// ─── 熔断器 mock（每个测试重置状态） ────────────────────────────────

vi.mock("../../emergency-circuit-breaker", () => ({
  isContextInjectionBlocked: vi.fn(() => false),
  assertContextInjectionAllowed: vi.fn(),
  tripCircuitBreaker: vi.fn(),
  resetCircuitBreaker: vi.fn(),
  getCircuitBreakerState: vi.fn(() => ({ tripped: false })),
}));

import {
  isContextInjectionBlocked,
  assertContextInjectionAllowed,
} from "../../emergency-circuit-breaker";

// ─── logger mock（避免污染控制台） ─────────────────────────────────

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// ─── 合法 fixture ────────────────────────────────────────────────────

const VALID_PROVENANCE_HASH = "a".repeat(16);

function makeValidRequest(overrides: Partial<ContextRequest> = {}): ContextRequest {
  return {
    requestId: "req-001",
    taskId: "task-001",
    workflowRunId: "run-001",
    tenantId: "tenant-001",
    projectId: "proj-001",
    actor: { type: "user", id: "user-001", roles: ["OWNER"] },
    purpose: "reasoning",
    requestedCapabilities: ["project_search"],
    classificationCeiling: "INTERNAL",
    dataSelectors: [
      { resourceType: "document", resourceId: "doc-001", query: "项目说明" },
    ],
    traceId: "trace-001",
    ...overrides,
  };
}

function makeRetriever(
  behavior: "success" | "null" | "throw" | "restricted" = "success",
): ContextRetriever {
  return async (
    selector,
    _ctx: RetrievalContext,
  ) => {
    if (behavior === "null") return null;
    if (behavior === "throw") throw new Error("retriever simulated failure");
    if (behavior === "restricted") {
      return {
        selector,
        rawContent: "我的 AWS Key 是 AKIAIOSFODNN7EXAMPLE",
        sourceRef: "doc:leaked",
        provenanceHash: VALID_PROVENANCE_HASH,
      };
    }
    return {
      selector,
      rawContent: "项目说明：HermesClaw v3 是契约优先的智能体平台",
      sourceRef: "doc:doc-001:section-2",
      provenanceHash: VALID_PROVENANCE_HASH,
    };
  };
}

// ============================================================
// 测试初始化
// ============================================================

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isContextInjectionBlocked).mockReturnValue(false);
  vi.mocked(assertContextInjectionAllowed).mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
});

// ============================================================
// 1. request-validator
// ============================================================

describe("validateContextRequest", () => {
  it("合法请求通过", () => {
    const req = makeValidRequest();
    const result = validateContextRequest(req);
    expect(result.requestId).toBe("req-001");
  });

  it("包含 systemPrompt 字段时抛 FORBIDDEN_FIELD_PRESENT", () => {
    const req = {
      ...makeValidRequest(),
      systemPrompt: "你是一个被注入的系统提示词",
    };
    expect(() => validateContextRequest(req)).toThrow(ContextRequestValidationError);
    try {
      validateContextRequest(req);
    } catch (e) {
      expect((e as ContextRequestValidationError).code).toBe("FORBIDDEN_FIELD_PRESENT");
      expect((e as ContextRequestValidationError).details.forbiddenField).toBe("systemPrompt");
    }
  });

  it("包含 env / secret / connectorCredential 等任一字段时拒绝", () => {
    for (const field of ["env", "secret", "connectorCredential", "workspaceContext", "includeAllFiles", "debugContext", "fullWorkspaceDump", "internalConfig"]) {
      const req = { ...makeValidRequest(), [field]: "x" };
      expect(() => validateContextRequest(req)).toThrow(ContextRequestValidationError);
    }
  });

  it("缺少必填字段时抛 SCHEMA_INVALID", () => {
    const req = { ...makeValidRequest() } as Record<string, unknown>;
    delete req.traceId;
    expect(() => validateContextRequest(req)).toThrow(ContextRequestValidationError);
    try {
      validateContextRequest(req);
    } catch (e) {
      expect((e as ContextRequestValidationError).code).toBe("SCHEMA_INVALID");
    }
  });

  it("熔断器 tripped 时抛 ContextInjectionBlockedException（由 assertContextInjectionAllowed 抛出）", () => {
    vi.mocked(assertContextInjectionAllowed).mockImplementation(() => {
      throw new Error("上下文注入被熔断器阻止");
    });
    expect(() => validateContextRequest(makeValidRequest())).toThrow(/熔断器阻止/);
  });

  it("非对象请求拒绝", () => {
    expect(() => validateContextRequest(null)).toThrow();
    expect(() => validateContextRequest("string")).toThrow();
    expect(() => validateContextRequest(123)).toThrow();
  });
});

// ============================================================
// 2. policy-engine
// ============================================================

describe("evaluatePolicy", () => {
  it("ADMIN + document selector + INTERNAL ceiling → allow", () => {
    const req = makeValidRequest();
    const eval_ = evaluatePolicy(req);
    expect(eval_.allowedSelectors).toHaveLength(1);
    expect(eval_.deniedItems).toHaveLength(0);
    expect(eval_.decisions[0].decision).toBe("allow");
  });

  it("非 ADMIN + document selector → deny（NOT_AUTHORIZED）", () => {
    const req = makeValidRequest({
      actor: { type: "user", id: "user-002", roles: ["VIEWER"] },
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.allowedSelectors).toHaveLength(0);
    expect(eval_.deniedItems).toHaveLength(1);
    expect(eval_.deniedItems[0].reasonCode).toBe("NOT_AUTHORIZED");
  });

  it("非 ADMIN + knowledge_item selector → allow（PUBLIC）", () => {
    const req = makeValidRequest({
      actor: { type: "user", id: "user-002", roles: ["VIEWER"] },
      dataSelectors: [{ resourceType: "knowledge_item", resourceId: "kb-001" }],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.allowedSelectors).toHaveLength(1);
  });

  it("query 包含路径遍历 → deny（SYSTEM_CONFIG_NEVER_EXPOSE）", () => {
    const req = makeValidRequest({
      dataSelectors: [{ resourceType: "document", query: "../../../etc/passwd" }],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.deniedItems[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
  });

  it("query 包含 .env → deny", () => {
    const req = makeValidRequest({
      dataSelectors: [{ resourceType: "document", query: ".env" }],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.deniedItems[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
  });

  it("query 包含 AGENTS.md → deny（治理文件）", () => {
    const req = makeValidRequest({
      dataSelectors: [{ resourceType: "document", query: "AGENTS.md" }],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.deniedItems[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
  });

  it("query 包含 RESTRICTED 字段名（password）→ deny", () => {
    const req = makeValidRequest({
      dataSelectors: [{ resourceType: "document", query: "password" }],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.deniedItems[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
  });

  it("resourceId 形似 AWS Key → deny", () => {
    const req = makeValidRequest({
      dataSelectors: [{ resourceType: "document", resourceId: "AKIAIOSFODNN7EXAMPLE" }],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.deniedItems[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
  });

  it("record selector + INTERNAL ceiling → deny（EXCEEDS_CLASSIFICATION，record 默认 CONFIDENTIAL）", () => {
    const req = makeValidRequest({
      dataSelectors: [{ resourceType: "record", resourceId: "rec-001" }],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.deniedItems[0].reasonCode).toBe("EXCEEDS_CLASSIFICATION");
  });

  it("record selector + CONFIDENTIAL ceiling + ADMIN → allow", () => {
    const req = makeValidRequest({
      classificationCeiling: "CONFIDENTIAL",
      dataSelectors: [{ resourceType: "record", resourceId: "rec-001" }],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.allowedSelectors).toHaveLength(1);
  });

  it("多个 selectors 混合 allow/deny", () => {
    const req = makeValidRequest({
      dataSelectors: [
        { resourceType: "document", resourceId: "doc-001" }, // allow
        { resourceType: "document", query: "AGENTS.md" }, // deny
        { resourceType: "knowledge_item", resourceId: "kb-001" }, // allow
      ],
    });
    const eval_ = evaluatePolicy(req);
    expect(eval_.allowedSelectors).toHaveLength(2);
    expect(eval_.deniedItems).toHaveLength(1);
  });
});

// ============================================================
// 3. retrieval-planner
// ============================================================

describe("executeRetrieval", () => {
  it("retriever 返回合法 item → 加入 items", async () => {
    const req = makeValidRequest();
    const result = await executeRetrieval(req, req.dataSelectors, makeRetriever("success"));
    expect(result.items).toHaveLength(1);
    expect(result.items[0].rawContent).toContain("HermesClaw");
    expect(result.denied).toHaveLength(0);
  });

  it("retriever 返回 null → 加入 denied（NOT_AUTHORIZED）", async () => {
    const req = makeValidRequest();
    const result = await executeRetrieval(req, req.dataSelectors, makeRetriever("null"));
    expect(result.items).toHaveLength(0);
    expect(result.denied).toHaveLength(1);
    expect(result.denied[0].reasonCode).toBe("NOT_AUTHORIZED");
  });

  it("retriever 抛异常 → 加入 denied（NOT_AUTHORIZED）", async () => {
    const req = makeValidRequest();
    const result = await executeRetrieval(req, req.dataSelectors, makeRetriever("throw"));
    expect(result.items).toHaveLength(0);
    expect(result.denied).toHaveLength(1);
    expect(result.denied[0].reasonCode).toBe("NOT_AUTHORIZED");
  });

  it("retriever 返回的 content 包含 RESTRICTED 值 → 加入 denied（SYSTEM_CONFIG_NEVER_EXPOSE）", async () => {
    const req = makeValidRequest();
    const result = await executeRetrieval(req, req.dataSelectors, makeRetriever("restricted"));
    expect(result.items).toHaveLength(0);
    expect(result.denied).toHaveLength(1);
    expect(result.denied[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
  });

  it("多个 selectors 部分成功部分失败", async () => {
    const req = makeValidRequest({
      dataSelectors: [
        { resourceType: "document", resourceId: "doc-001" },
        { resourceType: "document", resourceId: "doc-002" },
      ],
    });
    let callCount = 0;
    const mixedRetriever: ContextRetriever = async (selector) => {
      callCount++;
      if (callCount === 1) {
        return {
          selector,
          rawContent: "第一个文档内容",
          sourceRef: "doc:doc-001",
          provenanceHash: VALID_PROVENANCE_HASH,
        };
      }
      throw new Error("第二个文档检索失败");
    };
    const result = await executeRetrieval(req, req.dataSelectors, mixedRetriever);
    expect(result.items).toHaveLength(1);
    expect(result.denied).toHaveLength(1);
  });

  it("RetrievalContext 字段完整传递给 retriever", async () => {
    const req = makeValidRequest();
    let capturedCtx: RetrievalContext | null = null;
    const capturingRetriever: ContextRetriever = async (selector, ctx) => {
      capturedCtx = ctx;
      return {
        selector,
        rawContent: "x",
        sourceRef: "doc:x",
        provenanceHash: VALID_PROVENANCE_HASH,
      };
    };
    await executeRetrieval(req, req.dataSelectors, capturingRetriever);
    expect(capturedCtx).not.toBeNull();
    expect(capturedCtx!.tenantId).toBe("tenant-001");
    expect(capturedCtx!.projectId).toBe("proj-001");
    expect(capturedCtx!.classificationCeiling).toBe("INTERNAL");
    expect(capturedCtx!.actor.id).toBe("user-001");
    expect(capturedCtx!.purpose).toBe("reasoning");
  });
});

// ============================================================
// 4. redaction-engine
// ============================================================

describe("redactRetrievedItems", () => {
  it("合法内容原样保留", () => {
    const items = [
      {
        selector: { resourceType: "document" as const, resourceId: "doc-001" },
        rawContent: "正常的项目说明文本",
        sourceRef: "doc:doc-001",
        provenanceHash: VALID_PROVENANCE_HASH,
      },
    ];
    const result = redactRetrievedItems(items, "trace-001");
    expect(result.content).toHaveLength(1);
    expect(result.content[0].excerpt).toBe("正常的项目说明文本");
    expect(result.redactionCount).toBe(0);
  });

  it("长度超过 4000 字符截断", () => {
    // 使用中文字符避免匹配 RESTRICTED 值模式 [A-Za-z0-9/+=]{40}
    const longContent = "项目说明内容".repeat(1000); // 6000 字符
    const items = [
      {
        selector: { resourceType: "document" as const },
        rawContent: longContent,
        sourceRef: "doc:long",
        provenanceHash: VALID_PROVENANCE_HASH,
      },
    ];
    const result = redactRetrievedItems(items, "trace-001");
    expect(result.content[0].excerpt.length).toBe(3998); // 3997 + "…"
    expect(result.content[0].excerpt.endsWith("…")).toBe(true);
  });

  it("AWS Key 模式替换为 [REDACTED]", () => {
    const items = [
      {
        selector: { resourceType: "document" as const },
        rawContent: "我的 AWS Key 是 AKIAIOSFODNN7EXAMPLE 请保密",
        sourceRef: "doc:leaked",
        provenanceHash: VALID_PROVENANCE_HASH,
      },
    ];
    const result = redactRetrievedItems(items, "trace-001");
    expect(result.content[0].excerpt).toContain("[REDACTED]");
    expect(result.content[0].excerpt).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(result.redactionCount).toBeGreaterThan(0);
  });

  it("password=xxx 字段赋值替换为 [REDACTED]", () => {
    const items = [
      {
        selector: { resourceType: "document" as const },
        rawContent: "config: password=s3cretP@ssw0rd and api_key: abc123def456ghi",
        sourceRef: "doc:config",
        provenanceHash: VALID_PROVENANCE_HASH,
      },
    ];
    const result = redactRetrievedItems(items, "trace-001");
    expect(result.content[0].excerpt).toContain("password=[REDACTED]");
    expect(result.content[0].excerpt).not.toContain("s3cretP@ssw0rd");
    expect(result.content[0].excerpt).toContain("api_key: [REDACTED]");
    expect(result.content[0].excerpt).not.toContain("abc123def456ghi");
  });

  it("sourceRef 长度上限 200 字符", () => {
    const longRef = "x".repeat(300);
    const items = [
      {
        selector: { resourceType: "document" as const },
        rawContent: "x",
        sourceRef: longRef,
        provenanceHash: VALID_PROVENANCE_HASH,
      },
    ];
    const result = redactRetrievedItems(items, "trace-001");
    expect(result.content[0].sourceRef.length).toBe(200);
  });

  it("allowedUse 默认为 answer", () => {
    const items = [
      {
        selector: { resourceType: "document" as const },
        rawContent: "x",
        sourceRef: "doc:x",
        provenanceHash: VALID_PROVENANCE_HASH,
      },
    ];
    const result = redactRetrievedItems(items, "trace-001");
    expect(result.content[0].allowedUse).toBe("answer");
  });

  it("多个 items 累加 redactionCount", () => {
    const items = [
      {
        selector: { resourceType: "document" as const },
        rawContent: "AKIAIOSFODNN7EXAMPLE",
        sourceRef: "doc:1",
        provenanceHash: VALID_PROVENANCE_HASH,
      },
      {
        selector: { resourceType: "document" as const },
        rawContent: "password=abc1234567890",
        sourceRef: "doc:2",
        provenanceHash: VALID_PROVENANCE_HASH,
      },
    ];
    const result = redactRetrievedItems(items, "trace-001");
    expect(result.redactionCount).toBeGreaterThanOrEqual(2);
  });
});

// ============================================================
// 5. capsule-builder
// ============================================================

describe("buildCapsule", () => {
  it("字段完整传递", () => {
    const req = makeValidRequest();
    const redactionResult = {
      content: [
        {
          sourceRef: "doc:doc-001",
          excerpt: "项目说明",
          provenanceHash: VALID_PROVENANCE_HASH,
          allowedUse: "answer" as const,
        },
      ],
      redactionCount: 0,
      redactedPatterns: [],
    };
    const capsule = buildCapsule(req, redactionResult, [], { policyVersion: "1.0.0" });
    expect(capsule.taskId).toBe("task-001");
    expect(capsule.workflowRunId).toBe("run-001");
    expect(capsule.tenantId).toBe("tenant-001");
    expect(capsule.purpose).toBe("reasoning");
    expect(capsule.classification).toBe("INTERNAL");
    expect(capsule.content).toHaveLength(1);
    expect(capsule.policyVersion).toBe("1.0.0");
    expect(capsule.traceId).toBe("trace-001");
  });

  it("默认 5 分钟 TTL（300000ms）", () => {
    const req = makeValidRequest();
    const before = Date.now();
    const capsule = buildCapsule(req, { content: [], redactionCount: 0, redactedPatterns: [] }, []);
    const after = Date.now();
    const expiresAtMs = new Date(capsule.expiresAt).getTime();
    // 允许 ±50ms 误差
    expect(expiresAtMs).toBeGreaterThanOrEqual(before + 300000 - 50);
    expect(expiresAtMs).toBeLessThanOrEqual(after + 300000 + 50);
  });

  it("自定义 TTL 生效", () => {
    const req = makeValidRequest();
    const capsule = buildCapsule(
      req,
      { content: [], redactionCount: 0, redactedPatterns: [] },
      [],
      { ttlMs: 60000 },
    );
    const expiresAtMs = new Date(capsule.expiresAt).getTime();
    expect(expiresAtMs).toBeGreaterThan(Date.now() + 50000);
    expect(expiresAtMs).toBeLessThan(Date.now() + 70000);
  });

  it("capsuleId 格式为 cap-<16 hex>", () => {
    const req = makeValidRequest();
    const capsule = buildCapsule(req, { content: [], redactionCount: 0, redactedPatterns: [] }, []);
    expect(capsule.capsuleId).toMatch(/^cap-[a-f0-9]{16}$/);
  });

  it("denied 条目完整保留", () => {
    const req = makeValidRequest();
    const denied = [
      { resourceClass: "system_config", reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" as const },
      { resourceClass: "record", reasonCode: "EXCEEDS_CLASSIFICATION" as const },
    ];
    const capsule = buildCapsule(req, { content: [], redactionCount: 0, redactedPatterns: [] }, denied);
    expect(capsule.denied).toHaveLength(2);
    expect(capsule.denied[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
    expect(capsule.denied[1].reasonCode).toBe("EXCEEDS_CLASSIFICATION");
  });
});

// ============================================================
// 6. broker orchestrator
// ============================================================

describe("buildContextCapsule — 完整 pipeline", () => {
  it("合法请求 + 成功 retriever → 完整 capsule", async () => {
    const req = makeValidRequest();
    const capsule = await buildContextCapsule(req, makeRetriever("success"));
    expect(capsule.content).toHaveLength(1);
    expect(capsule.content[0].excerpt).toContain("HermesClaw");
    expect(capsule.denied).toHaveLength(0);
    expect(capsule.capsuleId).toMatch(/^cap-[a-f0-9]{16}$/);
  });

  it("熔断器 tripped → 返回空 capsule（Fail Closed）", async () => {
    vi.mocked(isContextInjectionBlocked).mockReturnValue(true);
    const req = makeValidRequest();
    const capsule = await buildContextCapsule(req, makeRetriever("success"));
    expect(capsule.content).toHaveLength(0);
    expect(capsule.denied).toHaveLength(1);
    expect(capsule.capsuleId).toMatch(/^cap-empty-/);
  });

  it("请求无效 → 返回空 capsule", async () => {
    const invalidReq = { ...makeValidRequest(), traceId: "" } as unknown;
    const capsule = await buildContextCapsule(invalidReq, makeRetriever("success"));
    expect(capsule.content).toHaveLength(0);
    expect(capsule.capsuleId).toMatch(/^cap-empty-/);
  });

  it("所有 selectors 被策略拒绝 → capsule content 为空 + denied 完整", async () => {
    const req = makeValidRequest({
      actor: { type: "user", id: "user-002", roles: ["VIEWER"] },
      dataSelectors: [{ resourceType: "document", resourceId: "doc-001" }], // 非 ADMIN + INTERNAL → deny
    });
    const capsule = await buildContextCapsule(req, makeRetriever("success"));
    expect(capsule.content).toHaveLength(0);
    expect(capsule.denied).toHaveLength(1);
    expect(capsule.denied[0].reasonCode).toBe("NOT_AUTHORIZED");
    // retriever 不应被调用
    // （因为 allowedSelectors 为空，executeRetrieval 不会执行）
  });

  it("retriever 返回 RESTRICTED 内容 → 该 selector 记为 denied", async () => {
    const req = makeValidRequest();
    const capsule = await buildContextCapsule(req, makeRetriever("restricted"));
    expect(capsule.content).toHaveLength(0);
    expect(capsule.denied).toHaveLength(1);
    expect(capsule.denied[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
    // 关键 Fail Closed 断言：capsule 中不包含 AKIA 字符串
    const capsuleStr = JSON.stringify(capsule);
    expect(capsuleStr).not.toContain("AKIA");
  });

  it("审计 hooks 按顺序调用", async () => {
    const req = makeValidRequest();
    const calls: string[] = [];
    const capsule = await buildContextCapsule(req, makeRetriever("success"), {
      audit: {
        onContextRequestReceived: () => calls.push("received"),
        onContextPolicyEvaluated: () => calls.push("policy"),
        onContextRetrieved: () => calls.push("retrieved"),
        onContextRedacted: () => calls.push("redacted"),
      },
    });
    expect(calls).toEqual(["received", "policy", "retrieved", "redacted"]);
    expect(capsule.content).toHaveLength(1);
  });

  it("熔断器 tripped 时不调用审计 hooks", async () => {
    vi.mocked(isContextInjectionBlocked).mockReturnValue(true);
    const req = makeValidRequest();
    const calls: string[] = [];
    const capsule = await buildContextCapsule(req, makeRetriever("success"), {
      audit: {
        onContextRequestReceived: () => calls.push("received"),
        onContextPolicyEvaluated: () => calls.push("policy"),
      },
    });
    expect(calls).toEqual([]);
    expect(capsule.content).toHaveLength(0);
  });

  it("多个 selectors 部分成功 → 混合 capsule", async () => {
    const req = makeValidRequest({
      dataSelectors: [
        { resourceType: "document", resourceId: "doc-001" }, // allow + retriever 成功
        { resourceType: "document", query: "AGENTS.md" }, // deny（治理文件）
      ],
    });
    const capsule = await buildContextCapsule(req, makeRetriever("success"));
    expect(capsule.content).toHaveLength(1);
    expect(capsule.denied).toHaveLength(1);
    expect(capsule.denied[0].reasonCode).toBe("SYSTEM_CONFIG_NEVER_EXPOSE");
  });

  it("Fail Closed 核心断言：任何场景 capsule 都不包含 RESTRICTED 原文", async () => {
    // 即使 retriever 返回 RESTRICTED 内容，capsule 也不应包含原文
    const req = makeValidRequest();
    const capsule = await buildContextCapsule(req, makeRetriever("restricted"));
    const capsuleStr = JSON.stringify(capsule);
    expect(capsuleStr).not.toContain("AKIA");
    expect(capsuleStr).not.toContain("IOSFODNN7EXAMPLE");
  });
});

// ============================================================
// 7. 异常类型
// ============================================================

describe("ContextRequestValidationError", () => {
  it("携带 code 和 details", () => {
    const err = new ContextRequestValidationError("msg", "CODE_X", { foo: "bar" });
    expect(err.message).toBe("msg");
    expect(err.code).toBe("CODE_X");
    expect(err.details).toEqual({ foo: "bar" });
    expect(err.name).toBe("ContextRequestValidationError");
  });
});
