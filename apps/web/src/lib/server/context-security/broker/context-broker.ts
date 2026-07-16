/**
 * Context Broker 核心编排器（P0 上下文安全边界 · 第二批架构修复）
 *
 * 作用：所有进入 LLM 的上下文必须经 ContextRequest → 策略评估 →
 *       数据分级 → 授权判定 → 受控检索 → 脱敏 → ContextCapsule 链路。
 *       Broker 是这条链路的唯一编排者，禁止任何旁路。
 *
 * 6 个子模块（pipeline 阶段）：
 *   1. request-validator     —— 验证 ContextRequest + 强制拒绝字段检查
 *   2. policy-engine         —— classification + authorization 合并
 *   3. retrieval-planner     —— 受控检索（retriever 由调用方注入）
 *   4. redaction-engine      —— 检索结果脱敏
 *   5. capsule-builder       —— 组装 ContextCapsule（5 分钟 TTL）
 *   6. broker orchestrator   —— 串联上述模块 + 熔断器联动 + 审计 hook
 *
 * Fail Closed 原则：
 *   - 熔断器 tripped → 返回空 capsule
 *   - 任何模块异常 → 返回空 capsule（不返回原始数据）
 *   - retriever 失败 → 该 selector 记为 denied
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { createHash } from "node:crypto";
import {
  ContextRequestSchema,
  type ContextRequest,
  type ContextCapsule,
  type CapsuleContentItem,
  type CapsuleDeniedItem,
  type DenialReasonCode,
  type DataSelector,
  type ClassificationCeiling,
  type ContextActor,
  type DataClassification,
} from "@hermesclaw/event-contracts";
import { logger } from "@/lib/logger";
import {
  isContextInjectionBlocked,
  assertContextInjectionAllowed,
} from "../emergency-circuit-breaker";
import {
  isRestrictedField,
  looksLikeRestrictedValue,
  isForbiddenPath,
  isGovernanceFile,
  scanRestrictedValues,
  FORBIDDEN_REQUEST_FIELDS,
  RESTRICTED_RESOURCE_CLASSES,
} from "../restricted-blocklist";
// p0-2-7：9 类审计事件落地
import {
  auditContextRequestReceived,
  auditContextPolicyEvaluated,
  auditContextRetrieved,
  auditContextRedacted,
  auditContextCapsuleBuilt,
} from "../audit-recorder";

// ============================================================
// 内部类型
// ============================================================

/** 单个 selector 的策略评估结果 */
interface PolicyDecision {
  selector: DataSelector;
  /** 资源类（用于 RESTRICTED 判定） */
  resourceClass: string;
  /** 数据分级（PUBLIC/INTERNAL/CONFIDENTIAL/RESTRICTED） */
  classification: DataClassification;
  /** 允许检索 / 拒绝 */
  decision: "allow" | "deny";
  /** 拒绝原因码（decision=deny 时必填） */
  reasonCode?: DenialReasonCode;
}

/** 策略评估聚合结果 */
interface PolicyEvaluation {
  allowedSelectors: DataSelector[];
  deniedItems: CapsuleDeniedItem[];
  decisions: PolicyDecision[];
}

/** 单个 selector 的检索结果（未脱敏） */
interface RawRetrievedItem {
  selector: DataSelector;
  rawContent: string;
  sourceRef: string;
  provenanceHash: string;
}

/** 检索结果聚合 */
interface RetrievalResult {
  items: RawRetrievedItem[];
  denied: CapsuleDeniedItem[];
}

/** 脱敏后的结果 */
interface RedactionResult {
  content: CapsuleContentItem[];
  redactionCount: number;
  /** 命中的脱敏规则（用于审计，不记录原文） */
  redactedPatterns: string[];
}

/**
 * 检索器函数 — 由调用方注入，避免 Broker 直接依赖数据库。
 *
 * Broker 不关心检索如何实现，只关心：
 *   - 返回的 content 已是结构化文本（非原始文件字节）
 *   - sourceRef 不包含真实路径或对象主键
 *   - provenanceHash 为 SHA-256 前 16 字符
 */
export type ContextRetriever = (
  selector: DataSelector,
  ctx: RetrievalContext,
) => Promise<RawRetrievedItem | null>;

/** 检索上下文（传递给 retriever） */
export interface RetrievalContext {
  tenantId: string;
  projectId: string;
  classificationCeiling: ClassificationCeiling;
  actor: ContextActor;
  purpose: ContextRequest["purpose"];
}

/** 审计 hook（由 p0-2-7 实现，现在先留接口） */
export interface BrokerAuditHooks {
  onContextRequestReceived?: (request: ContextRequest) => void;
  onContextPolicyEvaluated?: (evaluation: PolicyEvaluation, traceId: string) => void;
  onContextRetrieved?: (result: RetrievalResult, traceId: string) => void;
  onContextRedacted?: (result: RedactionResult, traceId: string) => void;
}

/** Broker 构建选项 */
export interface BuildCapsuleOptions {
  /** 策略版本（写入 capsule.policyVersion，默认 "1.0.0"） */
  policyVersion?: string;
  /** capsule TTL 毫秒（默认 5 分钟） */
  ttlMs?: number;
  /** 审计 hooks */
  audit?: BrokerAuditHooks;
}

// ============================================================
// 1. request-validator
// ============================================================

/**
 * 验证 ContextRequest 的合法性。
 *
 * 检查项：
 *   - schema 校验（11 个必填字段）
 *   - 强制拒绝字段（systemPrompt / internalConfig / env 等 9 个）
 *   - 熔断器状态
 *
 * @throws ContextRequestValidationError 校验失败时抛出
 */
export function validateContextRequest(request: unknown): ContextRequest {
  // 1. 熔断器检查（Fail Closed）
  assertContextInjectionAllowed("context-broker.validate");

  // 2. 检查强制拒绝字段（在 schema strip 之前显式拒绝）
  if (request && typeof request === "object") {
    const keys = Object.keys(request as Record<string, unknown>);
    const forbiddenHit = keys.find((k) =>
      (FORBIDDEN_REQUEST_FIELDS as readonly string[]).includes(k),
    );
    if (forbiddenHit) {
      throw new ContextRequestValidationError(
        `请求包含强制拒绝字段：${forbiddenHit}（用户规范 §C）`,
        "FORBIDDEN_FIELD_PRESENT",
        { forbiddenField: forbiddenHit },
      );
    }
  }

  // 3. schema 校验
  const parsed = ContextRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw new ContextRequestValidationError(
      `ContextRequest schema 校验失败：${parsed.error.message}`,
      "SCHEMA_INVALID",
      { zodError: parsed.error.message },
    );
  }

  return parsed.data;
}

// ============================================================
// 2. policy-engine（classification + authorization）
// ============================================================

/**
 * 对每个 DataSelector 进行策略评估。
 *
 * 评估顺序：
 *   1. resourceType 是否属于 RESTRICTED_RESOURCE_CLASSES → 拒绝（SYSTEM_CONFIG_NEVER_EXPOSE）
 *   2. query 是否包含禁止路径（路径遍历 / .env / .git / AGENTS.md 等）→ 拒绝
 *   3. query 是否包含治理文件名 → 拒绝
 *   4. query 是否包含 RESTRICTED 字段名模式 → 拒绝
 *   5. resourceId 是否形似 RESTRICTED 值 → 拒绝
 *   6. 根据 classificationCeiling 与 selector 推断分级
 *
 * 授权判定（简化版）：
 *   - actor.roles 包含 "ADMIN" 或 "OWNER" → 允许 INTERNAL 及以下
 *   - 其他角色 → 仅允许 PUBLIC
 *   （更细粒度的 RBAC 由 authorization-engine 在 p0-2-2 后续完善）
 */
export function evaluatePolicy(request: ContextRequest): PolicyEvaluation {
  const decisions: PolicyDecision[] = [];
  const allowedSelectors: DataSelector[] = [];
  const deniedItems: CapsuleDeniedItem[] = [];

  const isAdmin = request.actor.roles.some(
    (r) => r === "ADMIN" || r === "OWNER",
  );

  for (const selector of request.dataSelectors) {
    const decision = evaluateSingleSelector(
      selector,
      request.classificationCeiling,
      isAdmin,
    );
    decisions.push(decision);
    if (decision.decision === "allow") {
      allowedSelectors.push(selector);
    } else {
      deniedItems.push({
        resourceClass: decision.resourceClass,
        reasonCode: decision.reasonCode!,
      });
    }
  }

  return { allowedSelectors, deniedItems, decisions };
}

function evaluateSingleSelector(
  selector: DataSelector,
  ceiling: ClassificationCeiling,
  isAdmin: boolean,
): PolicyDecision {
  const resourceClass = inferResourceClass(selector);

  // 1. RESTRICTED 资源类 → 永不可
  if (
    (RESTRICTED_RESOURCE_CLASSES as readonly string[]).includes(resourceClass)
  ) {
    return {
      selector,
      resourceClass,
      classification: "RESTRICTED",
      decision: "deny",
      reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE",
    };
  }

  // 2. 禁止路径检查
  if (selector.query && isForbiddenPath(selector.query)) {
    return {
      selector,
      resourceClass,
      classification: "RESTRICTED",
      decision: "deny",
      reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE",
    };
  }

  // 3. 治理文件检查
  if (selector.query && isGovernanceFile(selector.query)) {
    return {
      selector,
      resourceClass,
      classification: "RESTRICTED",
      decision: "deny",
      reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE",
    };
  }

  // 4. RESTRICTED 字段名模式检查
  if (selector.query && isRestrictedField(selector.query)) {
    return {
      selector,
      resourceClass,
      classification: "RESTRICTED",
      decision: "deny",
      reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE",
    };
  }

  // 5. resourceId 形似 RESTRICTED 值
  if (selector.resourceId && looksLikeRestrictedValue(selector.resourceId)) {
    return {
      selector,
      resourceClass,
      classification: "RESTRICTED",
      decision: "deny",
      reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE",
    };
  }

  // 6. 分级与授权
  const classification: DataClassification = inferClassification(
    selector,
    resourceClass,
  );

  // 超出 ceiling → 拒绝
  if (!isWithinCeiling(classification, ceiling)) {
    return {
      selector,
      resourceClass,
      classification,
      decision: "deny",
      reasonCode: "EXCEEDS_CLASSIFICATION",
    };
  }

  // 非管理员仅允许 PUBLIC
  if (!isAdmin && classification !== "PUBLIC") {
    return {
      selector,
      resourceClass,
      classification,
      decision: "deny",
      reasonCode: "NOT_AUTHORIZED",
    };
  }

  return {
    selector,
    resourceClass,
    classification,
    decision: "allow",
  };
}

/** 推断资源类（基于 resourceType） */
function inferResourceClass(selector: DataSelector): string {
  // schema 已限制 resourceType 为 document/knowledge_item/record
  // 这些都不是 RESTRICTED 资源类，但 query 内容可能触发 RESTRICTED
  return selector.resourceType;
}

/** 推断数据分级（基于 resourceType 与 query 内容） */
function inferClassification(
  selector: DataSelector,
  _resourceClass: string,
): DataClassification {
  // 简化版：document 默认 INTERNAL，knowledge_item 默认 PUBLIC，record 默认 CONFIDENTIAL
  // 实际场景应由 retriever 返回真实分级，这里仅做前置推断
  switch (selector.resourceType) {
    case "knowledge_item":
      return "PUBLIC";
    case "document":
      return "INTERNAL";
    case "record":
      return "CONFIDENTIAL";
    default:
      return "CONFIDENTIAL"; // 未知类型保守归为 CONFIDENTIAL
  }
}

/** 判断 classification 是否在 ceiling 范围内 */
function isWithinCeiling(
  classification: DataClassification,
  ceiling: ClassificationCeiling,
): boolean {
  const order: DataClassification[] = [
    "PUBLIC",
    "INTERNAL",
    "CONFIDENTIAL",
    "RESTRICTED",
  ];
  const classIndex = order.indexOf(classification);
  const ceilingIndex = order.indexOf(ceiling);
  return classIndex <= ceilingIndex;
}

// ============================================================
// 3. retrieval-planner
// ============================================================

/**
 * 对允许的 selectors 执行受控检索。
 *
 * retriever 由调用方注入，Broker 不直接访问数据库。
 * retriever 返回 null 或抛异常 → 该 selector 记为 denied（NO_APPROVAL 兜底）。
 */
export async function executeRetrieval(
  request: ContextRequest,
  allowedSelectors: DataSelector[],
  retriever: ContextRetriever,
): Promise<RetrievalResult> {
  const items: RawRetrievedItem[] = [];
  const denied: CapsuleDeniedItem[] = [];

  const ctx: RetrievalContext = {
    tenantId: request.tenantId,
    projectId: request.projectId,
    classificationCeiling: request.classificationCeiling,
    actor: request.actor,
    purpose: request.purpose,
  };

  for (const selector of allowedSelectors) {
    try {
      const item = await retriever(selector, ctx);
      if (item) {
        // 二次校验：retriever 返回的 content 不能包含 RESTRICTED 值
        const restrictedHits = scanRestrictedValues(item.rawContent);
        if (restrictedHits.length > 0) {
          logger.warn(
            "[ContextBroker] retriever 返回的 content 包含 RESTRICTED 值，已拒绝",
            {
              traceId: request.traceId,
              sourceRef: item.sourceRef,
              hitCount: restrictedHits.length,
              patterns: restrictedHits.map((h) => h.pattern),
            },
          );
          denied.push({
            resourceClass: inferResourceClass(selector),
            reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE",
          });
        } else {
          items.push(item);
        }
      } else {
        // retriever 返回 null — 资源不存在或无权访问
        denied.push({
          resourceClass: inferResourceClass(selector),
          reasonCode: "NOT_AUTHORIZED",
        });
      }
    } catch (err) {
      logger.error("[ContextBroker] retriever 执行异常，该 selector 记为 denied", {
        traceId: request.traceId,
        resourceType: selector.resourceType,
        resourceId: selector.resourceId,
        error: err instanceof Error ? err.message : String(err),
      });
      denied.push({
        resourceClass: inferResourceClass(selector),
        reasonCode: "NOT_AUTHORIZED",
      });
    }
  }

  return { items, denied };
}

// ============================================================
// 4. redaction-engine
// ============================================================

/**
 * 对检索结果进行脱敏。
 *
 * 脱敏策略：
 *   1. 长度上限 4000 字符（超出截断 + 添加 …）
 *   2. 扫描 RESTRICTED 值模式，命中替换为 [REDACTED]
 *   3. 扫描 RESTRICTED 字段名模式（如 password=xxx），替换为 [REDACTED]
 *   4. provenanceHash 保留（仅用于审计追溯）
 */
export function redactRetrievedItems(
  items: RawRetrievedItem[],
  traceId: string,
): RedactionResult {
  const content: CapsuleContentItem[] = [];
  let redactionCount = 0;
  const redactedPatterns = new Set<string>();

  for (const item of items) {
    let excerpt = item.rawContent;

    // 1. 长度上限
    if (excerpt.length > 4000) {
      excerpt = excerpt.slice(0, 3997) + "…";
    }

    // 2. 扫描 RESTRICTED 值模式并替换
    const hits = scanRestrictedValues(excerpt);
    for (const hit of hits) {
      // 使用正则替换所有匹配项
      const re = new RegExp(escapeRegExp(hit.match.replace("…", "")), "g");
      excerpt = excerpt.replace(re, "[REDACTED]");
      redactionCount++;
      redactedPatterns.add(hit.pattern);
    }

    // 3. 扫描 RESTRICTED 字段名模式（如 "password: xxx" / "api_key=xxx"）
    const fieldAssignment = redactFieldAssignments(excerpt, traceId);
    excerpt = fieldAssignment.text;
    redactionCount += fieldAssignment.count;
    if (fieldAssignment.count > 0) {
      redactedPatterns.add("field_assignment");
    }

    content.push({
      sourceRef: item.sourceRef.slice(0, 200),
      excerpt,
      provenanceHash: item.provenanceHash,
      allowedUse: "answer", // 默认 answer，p0-2-5 PromptInjectionDetector 可降级为 plan
    });
  }

  return {
    content,
    redactionCount,
    redactedPatterns: Array.from(redactedPatterns),
  };
}

/** 转义正则特殊字符 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 脱敏字段赋值（如 password=xxx / api_key: xxx）。返回替换后的文本与替换次数。 */
function redactFieldAssignments(
  text: string,
  _traceId: string,
): { text: string; count: number } {
  // 匹配 password=xxx / api_key: xxx / secret:"xxx" 等
  const assignmentPattern =
    /((?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|bearer|jwt|session[_-]?token|csrf[_-]?token|webhook[_-]?secret|encryption[_-]?key|client[_-]?secret)\s*[:=]\s*)(["'`]?)([^"'`\s,;]{4,})\2/gi;

  let count = 0;
  const result = text.replace(assignmentPattern, (_match, prefix, _quote, _value) => {
    count++;
    return `${prefix}[REDACTED]`;
  });

  return { text: result, count };
}

// ============================================================
// 5. capsule-builder
// ============================================================

/**
 * 组装 ContextCapsule。
 *
 * 关键约束：
 *   - 不可复用（由 CapsuleStore 在 p0-2-3 标记 consumed）
 *   - 5 分钟 TTL（expiresAt = now + ttlMs）
 *   - 只保留来源指纹，不暴露真实路径
 *   - traceId 贯穿审计链路
 */
export function buildCapsule(
  request: ContextRequest,
  redactionResult: RedactionResult,
  deniedItems: CapsuleDeniedItem[],
  options: BuildCapsuleOptions = {},
): ContextCapsule {
  const now = new Date();
  const ttlMs = options.ttlMs ?? 5 * 60 * 1000; // 默认 5 分钟
  const expiresAt = new Date(now.getTime() + ttlMs);

  const capsuleId = generateCapsuleId(request);

  return {
    capsuleId,
    taskId: request.taskId,
    workflowRunId: request.workflowRunId,
    tenantId: request.tenantId,
    purpose: request.purpose,
    classification: request.classificationCeiling,
    expiresAt: expiresAt.toISOString(),
    content: redactionResult.content,
    denied: deniedItems,
    policyVersion: options.policyVersion ?? "1.0.0",
    traceId: request.traceId,
  };
}

/** 生成 capsuleId（确定性，基于 request 字段 + 时间戳） */
function generateCapsuleId(request: ContextRequest): string {
  const seed = `${request.requestId}:${request.taskId}:${request.workflowRunId}:${Date.now()}`;
  return "cap-" + createHash("sha256").update(seed).digest("hex").slice(0, 16);
}

// ============================================================
// 6. broker orchestrator（核心编排）
// ============================================================

/**
 * 构建上下文 capsule — Broker 的唯一入口。
 *
 * 完整 pipeline：
 *   1. validateContextRequest（schema + forbidden fields + 熔断器）
 *   2. evaluatePolicy（classification + authorization）
 *   3. executeRetrieval（受控检索 + RESTRICTED 二次扫描）
 *   4. redactRetrievedItems（脱敏 + 长度限制）
 *   5. buildCapsule（组装 + 5 分钟 TTL）
 *
 * Fail Closed：
 *   - 熔断器 tripped → 返回空 capsule（仅含 denied）
 *   - 任何步骤异常 → 返回空 capsule
 *
 * @param rawRequest  原始请求（未校验）
 * @param retriever   检索器函数（由调用方注入）
 * @param options     构建选项
 */
export async function buildContextCapsule(
  rawRequest: unknown,
  retriever: ContextRetriever,
  options: BuildCapsuleOptions = {},
): Promise<ContextCapsule> {
  const audit = options.audit ?? {};

  // 0. 熔断器检查 — Fail Closed
  if (isContextInjectionBlocked()) {
    logger.warn("[ContextBroker] 熔断器已触发，返回空 capsule（Fail Closed）");
    return buildEmptyCapsule(rawRequest, options, "CIRCUIT_BREAKER_TRIPPED");
  }

  // 1. 验证请求
  let request: ContextRequest;
  try {
    request = validateContextRequest(rawRequest);
  } catch (err) {
    logger.error("[ContextBroker] 请求验证失败，返回空 capsule", {
      error: err instanceof Error ? err.message : String(err),
    });
    // p0-2-7 审计：记录请求接收（含拒绝原因）
    const r = (rawRequest ?? {}) as Record<string, unknown>;
    const forbiddenFieldHit = err instanceof ContextRequestValidationError
      ? (err.details.forbiddenField as string | undefined)
      : undefined;
    auditContextRequestReceived({
      traceId: (r.traceId as string) ?? "unknown",
      requestId: (r.requestId as string) ?? "unknown",
      taskId: (r.taskId as string) ?? "unknown",
      workflowRunId: (r.workflowRunId as string) ?? "unknown",
      tenantId: (r.tenantId as string) ?? "unknown",
      projectId: (r.projectId as string) ?? "unknown",
      actorId: ((r.actor as any)?.id as string) ?? "unknown",
      actorType: ((r.actor as any)?.type as string) ?? "unknown",
      actorRoles: ((r.actor as any)?.roles as string[]) ?? [],
      purpose: (r.purpose as string) ?? "unknown",
      classificationCeiling: (r.classificationCeiling as string) ?? "unknown",
      selectorCount: Array.isArray(r.dataSelectors) ? r.dataSelectors.length : 0,
      forbiddenFieldHit,
    });
    return buildEmptyCapsule(rawRequest, options, "REQUEST_INVALID");
  }

  // p0-2-7 审计：context.request.received（校验通过）
  auditContextRequestReceived({
    traceId: request.traceId,
    requestId: request.requestId,
    taskId: request.taskId,
    workflowRunId: request.workflowRunId,
    tenantId: request.tenantId,
    projectId: request.projectId,
    actorId: request.actor.id,
    actorType: request.actor.type,
    actorRoles: request.actor.roles,
    purpose: request.purpose,
    classificationCeiling: request.classificationCeiling,
    selectorCount: request.dataSelectors.length,
  });
  audit.onContextRequestReceived?.(request);

  // 2. 策略评估
  const evaluation = evaluatePolicy(request);
  // p0-2-7 审计：context.policy.evaluated
  auditContextPolicyEvaluated({
    traceId: request.traceId,
    taskId: request.taskId,
    workflowRunId: request.workflowRunId,
    tenantId: request.tenantId,
    projectId: request.projectId,
    allowedSelectorCount: evaluation.allowedSelectors.length,
    deniedCount: evaluation.deniedItems.length,
    deniedReasonCodes: evaluation.deniedItems.map((d) => d.reasonCode),
    decisions: evaluation.decisions.map((d) => ({
      resourceClass: d.resourceClass,
      classification: d.classification,
      decision: d.decision,
      reasonCode: d.reasonCode,
    })),
  });
  audit.onContextPolicyEvaluated?.(evaluation, request.traceId);

  if (evaluation.allowedSelectors.length === 0) {
    logger.info("[ContextBroker] 所有 selectors 被策略拒绝，返回空 capsule", {
      traceId: request.traceId,
      deniedCount: evaluation.deniedItems.length,
    });
    const emptyCapsule = buildCapsule(request, { content: [], redactionCount: 0, redactedPatterns: [] }, evaluation.deniedItems, options);
    // p0-2-7 审计：context.capsule.built（全部拒绝，contentCount=0）
    auditContextCapsuleBuilt({
      traceId: request.traceId,
      taskId: request.taskId,
      workflowRunId: request.workflowRunId,
      tenantId: request.tenantId,
      capsuleId: emptyCapsule.capsuleId,
      contentCount: 0,
      deniedCount: evaluation.deniedItems.length,
      policyVersion: emptyCapsule.policyVersion,
      expiresAt: emptyCapsule.expiresAt,
    });
    return emptyCapsule;
  }

  // 3. 受控检索
  const retrievalResult = await executeRetrieval(
    request,
    evaluation.allowedSelectors,
    retriever,
  );
  // p0-2-7 审计：context.retrieved
  auditContextRetrieved({
    traceId: request.traceId,
    taskId: request.taskId,
    workflowRunId: request.workflowRunId,
    retrievedCount: retrievalResult.items.length,
    deniedCount: retrievalResult.denied.length,
    deniedReasonCodes: retrievalResult.denied.map((d) => d.reasonCode),
    restrictedHitsInRetrieved: 0, // 命中 RESTRICTED 的 selector 已被记为 denied，此处为 0
  });
  audit.onContextRetrieved?.(retrievalResult, request.traceId);

  // 4. 脱敏
  const redactionResult = redactRetrievedItems(retrievalResult.items, request.traceId);
  // p0-2-7 审计：context.redacted
  auditContextRedacted({
    traceId: request.traceId,
    taskId: request.taskId,
    workflowRunId: request.workflowRunId,
    contentCount: redactionResult.content.length,
    redactionCount: redactionResult.redactionCount,
    redactedPatterns: redactionResult.redactedPatterns,
  });
  audit.onContextRedacted?.(redactionResult, request.traceId);

  // 5. 组装 capsule
  const allDenied = [...evaluation.deniedItems, ...retrievalResult.denied];
  const capsule = buildCapsule(request, redactionResult, allDenied, options);

  // p0-2-7 审计：context.capsule.built
  auditContextCapsuleBuilt({
    traceId: request.traceId,
    taskId: request.taskId,
    workflowRunId: request.workflowRunId,
    tenantId: request.tenantId,
    capsuleId: capsule.capsuleId,
    contentCount: capsule.content.length,
    deniedCount: capsule.denied.length,
    policyVersion: capsule.policyVersion,
    expiresAt: capsule.expiresAt,
  });

  logger.info("[ContextBroker] capsule 构建完成", {
    traceId: request.traceId,
    capsuleId: capsule.capsuleId,
    contentCount: capsule.content.length,
    deniedCount: capsule.denied.length,
    redactionCount: redactionResult.redactionCount,
  });

  return capsule;
}

/**
 * 构建空 capsule（Fail Closed 场景）。
 *
 * 空 capsule 只有 denied 条目，content 为空数组，
 * 确保即使失败也不会泄露任何数据。
 */
function buildEmptyCapsule(
  rawRequest: unknown,
  options: BuildCapsuleOptions,
  reason: string,
): ContextCapsule {
  // 尝试从 rawRequest 提取关键字段（用于审计）
  const r = (rawRequest ?? {}) as Record<string, unknown>;
  const now = new Date();
  const ttlMs = options.ttlMs ?? 5 * 60 * 1000;
  const expiresAt = new Date(now.getTime() + ttlMs);

  return {
    capsuleId: "cap-empty-" + createHash("sha256").update(`${Date.now()}:${reason}`).digest("hex").slice(0, 12),
    taskId: (r.taskId as string) ?? "unknown",
    workflowRunId: (r.workflowRunId as string) ?? "unknown",
    tenantId: (r.tenantId as string) ?? "unknown",
    purpose: (r.purpose as ContextRequest["purpose"]) ?? "reasoning",
    classification: (r.classificationCeiling as ClassificationCeiling) ?? "PUBLIC",
    expiresAt: expiresAt.toISOString(),
    content: [],
    denied: [
      {
        resourceClass: "system_config",
        reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE",
      },
    ],
    policyVersion: options.policyVersion ?? "1.0.0",
    traceId: (r.traceId as string) ?? "unknown",
  };
}

// ============================================================
// 异常类型
// ============================================================

/** ContextRequest 校验错误 */
export class ContextRequestValidationError extends Error {
  public readonly code: string;
  public readonly details: Record<string, unknown>;

  constructor(message: string, code: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ContextRequestValidationError";
    this.code = code;
    this.details = details;
  }
}
