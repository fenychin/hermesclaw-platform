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
} from "@orrix/agent-os/event-contracts";
import { logger } from "@/lib/logger";
import {
  isContextInjectionBlocked,
  assertContextInjectionAllowed,
  tripCircuitBreaker,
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
// p0-2-7：9 类审计事件落地（+1 类脱敏失败事件，用户方案 §1）
import {
  auditContextRequestReceived,
  auditContextPolicyEvaluated,
  auditContextRetrieved,
  auditContextRedacted,
  auditContextCapsuleBuilt,
  auditContextRedactionFailed,
  getConsecutiveAuditFailures,
  AUDIT_FAILURE_TRIP_THRESHOLD,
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

/** 脱敏 finding 类别（用户方案 §2 结构化结果） */
export type RedactionFindingCategory =
  | "credential"
  | "secret"
  | "internal_config";

/** 脱敏策略（用于审计，不记录真实字段名） */
export type RedactionStrategy =
  | "field_value" // 字段赋值脱敏（保留字段键与分隔符，仅替换值）
  | "standalone_value" // 独立敏感值脱敏（裸 token / 私钥 / 连接串）
  | "block"; // 残留阻断（二次扫描仍命中，拒绝生成 capsule）

/** 单条脱敏 finding（结构化审计证据） */
export interface RedactionFinding {
  /** finding 类别 */
  category: RedactionFindingCategory;
  /** 字段名哈希（仅用于审计关联，不可逆推真实字段名；field_value 策略时填，其他策略可为 undefined） */
  fieldNameHash?: string;
  /** 脱敏策略 */
  strategy: RedactionStrategy;
}

/** 脱敏后的结果（用户方案 §2 结构化结果） */
export interface RedactionResult {
  content: CapsuleContentItem[];
  redactionCount: number;
  /** 命中的脱敏规则（用于审计，不记录原文） */
  redactedPatterns: string[];
  /** 结构化 findings（用户方案 §2） */
  findings: RedactionFinding[];
  /** 残留风险（none=无残留可继续；blocked=二次扫描仍命中，必须拒绝生成 capsule） */
  residualRisk: "none" | "blocked";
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
  /**
   * 用户当前查询原文（契约 1.2.0，P1 文件相关性排序）。
   * 可选；仅供检索器内部做相关性排序（如 projectFileRetriever），
   * 不参与策略评估与脱敏决策。
   */
  userQuery?: string;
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
    userQuery: request.userQuery,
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
// 4. redaction-engine（用户方案 §1 固定脱敏顺序）
// ============================================================

/**
 * 对检索结果进行脱敏（用户方案 §1 固定脱敏顺序）。
 *
 * 不可交换的处理阶段：
 *   1. 长度上限 4000 字符（超出截断 + 添加 …）
 *   2. normalizeText：规范化 Unicode / 解码安全转义（全角冒号 / 零宽字符 / HTML 实体 / URL 编码）
 *   3. redactFieldAssignments：识别并替换字段赋值中的值（保留字段键和分隔符）
 *   4. scanRestrictedValues：识别并替换独立敏感值（裸 token / 私钥 / 连接串 / 编码变体）
 *   5. assertNoRestrictedResidual：二次扫描验证无 RESTRICTED 残留；残留则 residualRisk=blocked
 *
 * 核心原则（用户方案 §1）：
 *   - 先执行 redactFieldAssignments()，保留字段键和分隔符，只替换值
 *   - 再执行 scanRestrictedValues()，仅处理前一步未覆盖的裸值、令牌、私钥片段或编码变体
 *   - scanRestrictedValues() 不能吞掉已识别字段名
 *   - 最后使用独立的 assertNoRestrictedResidual() 验证；残留则拒绝生成 capsule
 */
export function redactRetrievedItems(
  items: RawRetrievedItem[],
  traceId: string,
): RedactionResult {
  const content: CapsuleContentItem[] = [];
  let redactionCount = 0;
  const redactedPatterns = new Set<string>();
  const findings: RedactionFinding[] = [];
  let hasResidual = false;

  for (const item of items) {
    let excerpt = item.rawContent;

    // 1. 长度上限
    if (excerpt.length > 4000) {
      excerpt = excerpt.slice(0, 3997) + "…";
    }

    // 2. 规范化文本（解码安全转义 / 全角字符 / 零宽字符 / HTML 实体 / URL 编码）
    excerpt = normalizeText(excerpt);

    // 3. 字段赋值脱敏（保留字段键和分隔符，仅替换值）— 必须先于 scanRestrictedValues
    const fieldResult = redactFieldAssignments(excerpt, traceId);
    excerpt = fieldResult.text;
    redactionCount += fieldResult.count;
    if (fieldResult.count > 0) {
      redactedPatterns.add("field_assignment");
      for (const f of fieldResult.findings) {
        findings.push(f);
      }
    }

    // 4. 独立敏感值脱敏（仅处理前一步未覆盖的裸值、令牌、私钥片段或编码变体）
    // R8 修复：scanRestrictedValues 现在返回完整 match，不再需要 .replace("…", "") hack
    const hits = scanRestrictedValues(excerpt);
    for (const hit of hits) {
      // 使用正则替换所有匹配项（hit.match 已是完整字符串，escapeRegExp 后安全替换）
      const re = new RegExp(escapeRegExp(hit.match), "g");
      excerpt = excerpt.replace(re, "[REDACTED]");
      redactionCount++;
      redactedPatterns.add(hit.pattern);
      findings.push({
        category: classifyPattern(hit.pattern),
        strategy: "standalone_value",
      });
    }

    // 5. 二次扫描验证无 RESTRICTED 残留（用户方案 §1 核心原则）
    const residual = assertNoRestrictedResidual(excerpt);
    if (residual.hasResidual) {
      hasResidual = true;
      findings.push({
        category: "internal_config",
        strategy: "block",
      });
      logger.error("[ContextBroker] 脱敏后仍残留 RESTRICTED 值，将拒绝生成 capsule", {
        traceId,
        sourceRef: item.sourceRef,
        residualPatternCount: residual.residualPatterns.length,
      });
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
    findings,
    residualRisk: hasResidual ? "blocked" : "none",
  };
}

/**
 * 规范化文本（用户方案 §1 第 1 步）。
 *
 * 解码安全转义与混淆形式，使后续脱敏规则能命中规范化后的明文：
 *   - 全角冒号/等号转半角（U+FF1A → : / U+FF1D → =）
 *   - 移除零宽字符（U+200B / U+200C / U+200D / U+FEFF）
 *   - HTML 实体解码（&#65; / &#x41; → A）
 *   - URL 编码解码（%41 → A）
 *
 * 注意：仅做"安全转义"的规范化，不做语义改写；解码后仍由后续规则决定是否脱敏。
 */
export function normalizeText(text: string): string {
  if (!text) return text;

  let result = text;

  // 1. 全角冒号/等号转半角（混淆 password：xxx / password＝xxx）
  result = result.replace(/\uFF1A/g, ":").replace(/\uFF1D/g, "=");

  // 2. 移除零宽字符（U+200B ZERO WIDTH SPACE / U+200C ZWNJ / U+200D ZWJ / U+FEFF BOM）
  result = result.replace(/[\u200B\u200C\u200D\uFEFF]/g, "");

  // 3. HTML 实体解码（&#65; / &#x41; → A）— 仅解码数字实体，避免引入 XSS
  result = result.replace(/&#(\d{1,5});/g, (_m, code: string) => {
    const n = parseInt(code, 10);
    if (n >= 32 && n <= 126) {
      return String.fromCharCode(n);
    }
    return _m;
  });
  result = result.replace(/&#x([0-9a-fA-F]{1,4});/g, (_m, code: string) => {
    const n = parseInt(code, 16);
    if (n >= 32 && n <= 126) {
      return String.fromCharCode(n);
    }
    return _m;
  });

  // 4. URL 编码解码（%41 → A）— 仅解码可打印 ASCII
  result = result.replace(/%([0-9a-fA-F]{2})/g, (_m, hex: string) => {
    const n = parseInt(hex, 16);
    if (n >= 32 && n <= 126) {
      return String.fromCharCode(n);
    }
    return _m;
  });

  return result;
}

/**
 * 脱敏字段赋值（用户方案 §1 第 3 步）。
 *
 * 匹配字段名 + 分隔符 + 值，保留字段键和分隔符，仅替换值为 [REDACTED]。
 *
 * 覆盖格式（用户方案 §3 测试要求）：
 *   - .env：PASSWORD=xxx / api_key=xxx
 *   - JSON："password": "xxx" / "api_key": "xxx"
 *   - YAML：password: xxx / api-key: xxx
 *   - TOML：password = "xxx"
 *   - 自然语言：password: xxx / api_key is xxx
 *
 * 字段名变体（不区分大小写）：
 *   password / passwd / api_key / api-key / apiKey / authorization / token /
 *   secret / connectionString / connection_string / access_token / auth_token /
 *   refresh_token / bearer / jwt / session_token / webhook_secret /
 *   encryption_key / client_secret / db_password
 *
 * 分隔符：= / : / ：(全角已规范化) / is / was
 */
function redactFieldAssignments(
  text: string,
  _traceId: string,
): { text: string; count: number; findings: RedactionFinding[] } {
  const findings: RedactionFinding[] = [];

  // 字段名 alternation（覆盖用户方案 §3 要求的所有字段名变体）
  const fieldNames =
    "password|passwd|api[_-]?key|apikey|authorization|token|secret|connection[_-]?string|conn[_-]?str|" +
    "access[_-]?token|auth[_-]?token|refresh[_-]?token|bearer|jwt|session[_-]?token|" +
    "csrf[_-]?token|webhook[_-]?secret|encryption[_-]?key|client[_-]?secret|db[_-]?password|" +
    "secret[_-]?key|private[_-]?key|access[_-]?key";

  // 分隔符：= / :（全角已规范化）
  // 值：4+ 字符（避免误匹配 "key=is"），可带引号
  // JSON 格式支持："field": "value" — 字段名后可选引号 + 冒号 + 值引号
  // 用户方案 §1：引号内值允许包含空格（如 "Bearer xyz1234567890"），使用分支匹配
  //   - 引号值分支：开引号 + 4+ 非引号字符（lazy）+ 闭引号（与开引号相同）
  //   - 无引号值分支：4+ 字符（不含引号/空白/逗号/分号）
  const assignmentPattern = new RegExp(
    `\\b(${fieldNames})\\b(["'\\\`]?)(?:\\s*)(?:=|:)(?:\\s*)` +
      `(?:` +
      `(["'\\\`])([^"'\\\`]{4,}?)\\3` + // 引号值分支：group 3=开引号, group 4=值（含空格）
      `|` +
      `([^"'\\\`\\s,;]{4,})` + // 无引号值分支：group 5=值
      `)`,
    "gi",
  );

  let count = 0;
  const result = text.replace(
    assignmentPattern,
    (match, fieldName, _nameQuote, valueQuote, quotedValue, unquotedValue) => {
      count++;
      findings.push({
        category: classifyFieldName(fieldName),
        strategy: "field_value",
        fieldNameHash: hashFieldName(fieldName),
      });
      // 保留字段名、引号和分隔符，仅替换值
      if (quotedValue !== undefined) {
        // 引号值分支：保留引号，仅替换内容
        const valueWithQuotes = valueQuote + quotedValue + valueQuote;
        const prefix = match.slice(0, match.length - valueWithQuotes.length);
        return `${prefix}${valueQuote}[REDACTED]${valueQuote}`;
      }
      // 无引号值分支
      const prefix = match.slice(0, match.length - unquotedValue.length);
      return `${prefix}[REDACTED]`;
    },
  );

  return { text: result, count, findings };
}

/** 字段名哈希（SHA-256 前 8 字符，仅用于审计关联，不可逆推真实字段名） */
function hashFieldName(fieldName: string): string {
  return createHash("sha256").update(fieldName.toLowerCase()).digest("hex").slice(0, 8);
}

/** 根据字段名推断 finding 类别 */
function classifyFieldName(fieldName: string): RedactionFindingCategory {
  const lower = fieldName.toLowerCase();
  if (lower.includes("config") || lower.includes("system") || lower.includes("internal")) {
    return "internal_config";
  }
  if (lower.includes("key") || lower.includes("token") || lower.includes("password") ||
      lower.includes("passwd") || lower.includes("secret") || lower.includes("credential")) {
    return "credential";
  }
  return "secret";
}

/** 根据命中模式 source 推断 finding 类别 */
function classifyPattern(patternSource: string): RedactionFindingCategory {
  if (patternSource.includes("PRIVATE KEY") || patternSource.includes("postgres|postgresql|mongodb|redis|amqp")) {
    return "secret";
  }
  if (patternSource.includes("AKIA") || patternSource.includes("jwt") || patternSource.includes("gh[pousr]_")) {
    return "credential";
  }
  return "secret";
}

/**
 * 二次扫描验证无 RESTRICTED 残留（用户方案 §1 核心原则）。
 *
 * 在字段赋值脱敏 + 独立敏感值脱敏后，再次扫描文本；
 * 若仍命中 RESTRICTED 值模式，说明脱敏规则未覆盖某些变体，必须拒绝生成 capsule。
 */
function assertNoRestrictedResidual(text: string): {
  hasResidual: boolean;
  residualPatterns: string[];
} {
  const hits = scanRestrictedValues(text);
  return {
    hasResidual: hits.length > 0,
    residualPatterns: hits.map((h) => h.pattern),
  };
}

/** 转义正则特殊字符 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
 * C5 修复：检查审计事件是否成功持久化。
 *
 * 项目硬约束："审计失败也拒绝 — 若持久化失败，触发熔断器，后续所有上下文注入被阻断"。
 *
 * 策略：
 * 1. 单次审计失败：仅记录日志（容忍短暂 DB 抖动）
 * 2. 连续失败次数达到 {@link AUDIT_FAILURE_TRIP_THRESHOLD}：触发熔断器
 *    （AUDIT_WRITE_FAILED），后续所有 capsule 生成被阻断
 *
 * @param result   审计函数返回的 `{ persisted }`
 * @param eventType 审计事件类型（用于日志）
 * @param traceId   关联 traceId（用于日志）
 */
function assertAuditPersisted(
  result: { persisted: boolean },
  eventType: string,
  traceId: string,
): void {
  if (result.persisted) {
    return;
  }
  const consecutive = getConsecutiveAuditFailures();
  logger.error("[ContextBroker] 审计事件持久化失败", {
    eventType,
    traceId,
    consecutiveFailures: consecutive,
    tripThreshold: AUDIT_FAILURE_TRIP_THRESHOLD,
  });
  if (consecutive >= AUDIT_FAILURE_TRIP_THRESHOLD) {
    logger.error(
      "[ContextBroker] 连续审计失败达到阈值，触发熔断器（AUDIT_WRITE_FAILED）",
      {
        consecutiveFailures: consecutive,
        threshold: AUDIT_FAILURE_TRIP_THRESHOLD,
        lastEventType: eventType,
        traceId,
      },
    );
    tripCircuitBreaker(
      "AUDIT_WRITE_FAILED",
      `context-broker.audit-persist-failed:${eventType}`,
    );
  }
}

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
    // C5 修复：检查审计持久化，连续失败达到阈值时触发熔断器
    assertAuditPersisted(
      auditContextRequestReceived({
        traceId: (r.traceId as string) ?? "unknown",
        requestId: (r.requestId as string) ?? "unknown",
        taskId: (r.taskId as string) ?? "unknown",
        workflowRunId: (r.workflowRunId as string) ?? "unknown",
        tenantId: (r.tenantId as string) ?? "unknown",
        projectId: (r.projectId as string) ?? "unknown",
        actorId: ((r.actor as { id?: string })?.id as string) ?? "unknown",
        actorType: ((r.actor as { type?: string })?.type as string) ?? "unknown",
        actorRoles: ((r.actor as { roles?: string[] })?.roles as string[]) ?? [],
        purpose: (r.purpose as string) ?? "unknown",
        classificationCeiling: (r.classificationCeiling as string) ?? "unknown",
        selectorCount: Array.isArray(r.dataSelectors) ? r.dataSelectors.length : 0,
        forbiddenFieldHit,
      }),
      "context.request.received",
      (r.traceId as string) ?? "unknown",
    );
    return buildEmptyCapsule(rawRequest, options, "REQUEST_INVALID");
  }

  // p0-2-7 审计：context.request.received（校验通过）
  // C5 修复：检查审计持久化，连续失败达到阈值时触发熔断器
  assertAuditPersisted(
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
    }),
    "context.request.received",
    request.traceId,
  );
  audit.onContextRequestReceived?.(request);

  // 2. 策略评估
  const evaluation = evaluatePolicy(request);
  // p0-2-7 审计：context.policy.evaluated
  // C5 修复：检查审计持久化
  assertAuditPersisted(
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
    }),
    "context.policy.evaluated",
    request.traceId,
  );
  audit.onContextPolicyEvaluated?.(evaluation, request.traceId);

  if (evaluation.allowedSelectors.length === 0) {
    logger.info("[ContextBroker] 所有 selectors 被策略拒绝，返回空 capsule", {
      traceId: request.traceId,
      deniedCount: evaluation.deniedItems.length,
    });
    const emptyCapsule = buildCapsule(request, { content: [], redactionCount: 0, redactedPatterns: [], findings: [], residualRisk: "none" }, evaluation.deniedItems, options);
    // p0-2-7 审计：context.capsule.built（全部拒绝，contentCount=0）
    // C5 修复：检查审计持久化
    assertAuditPersisted(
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
      }),
      "context.capsule.built",
      request.traceId,
    );
    return emptyCapsule;
  }

  // 3. 受控检索
  const retrievalResult = await executeRetrieval(
    request,
    evaluation.allowedSelectors,
    retriever,
  );
  // p0-2-7 审计：context.retrieved
  // C5 修复：检查审计持久化
  assertAuditPersisted(
    auditContextRetrieved({
      traceId: request.traceId,
      taskId: request.taskId,
      workflowRunId: request.workflowRunId,
      retrievedCount: retrievalResult.items.length,
      deniedCount: retrievalResult.denied.length,
      deniedReasonCodes: retrievalResult.denied.map((d) => d.reasonCode),
      restrictedHitsInRetrieved: 0, // 命中 RESTRICTED 的 selector 已被记为 denied，此处为 0
    }),
    "context.retrieved",
    request.traceId,
  );
  audit.onContextRetrieved?.(retrievalResult, request.traceId);

  // 4. 脱敏
  const redactionResult = redactRetrievedItems(retrievalResult.items, request.traceId);
  // p0-2-7 审计：context.redacted
  // C5 修复：检查审计持久化
  assertAuditPersisted(
    auditContextRedacted({
      traceId: request.traceId,
      taskId: request.taskId,
      workflowRunId: request.workflowRunId,
      contentCount: redactionResult.content.length,
      redactionCount: redactionResult.redactionCount,
      redactedPatterns: redactionResult.redactedPatterns,
    }),
    "context.redacted",
    request.traceId,
  );
  audit.onContextRedacted?.(redactionResult, request.traceId);

  // 用户方案 §1：脱敏后二次扫描残留 → 拒绝生成 capsule（Fail Closed）
  if (redactionResult.residualRisk === "blocked") {
    logger.error("[ContextBroker] 脱敏后仍残留 RESTRICTED 值，拒绝生成 capsule（Fail Closed）", {
      traceId: request.traceId,
      findingsCount: redactionResult.findings.length,
    });
    // 记录 context.redaction.failed 审计事件（与 taskId/workflowRunId/traceId 绑定）
    // 用户方案 §1：审计失败也拒绝 — 若持久化失败，触发熔断器，后续所有请求被阻断
    // C5 修复：脱敏失败为关键安全事件 —— 单次失败即触发熔断（保守策略）
    const auditResult = auditContextRedactionFailed({
      traceId: request.traceId,
      taskId: request.taskId,
      workflowRunId: request.workflowRunId,
      tenantId: request.tenantId,
      projectId: request.projectId,
      residualPatternCount: redactionResult.findings.filter((f) => f.strategy === "block").length,
      residualPatterns: redactionResult.redactedPatterns,
      findingsCount: redactionResult.findings.length,
      rejectedCapsuleCount: 1,
    });
    if (!auditResult.persisted) {
      // 审计持久化失败 → 触发熔断器（AUDIT_WRITE_FAILED），后续所有上下文注入被阻断
      logger.error("[ContextBroker] 脱敏失败审计无法持久化，触发熔断器（审计失败也拒绝）", {
        traceId: request.traceId,
        eventType: "context.redaction.failed",
      });
      tripCircuitBreaker("AUDIT_WRITE_FAILED", "context-broker.redaction-failed-audit");
    }
    // 无论如何都返回空 capsule（不放行）— content: [] 确保无上下文传给模型
    return buildEmptyCapsule(request, options, "REDACTION_RESIDUAL_BLOCKED");
  }

  // 5. 组装 capsule
  const allDenied = [...evaluation.deniedItems, ...retrievalResult.denied];
  const capsule = buildCapsule(request, redactionResult, allDenied, options);

  // p0-2-7 审计：context.capsule.built
  // C5 修复：检查审计持久化
  assertAuditPersisted(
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
    }),
    "context.capsule.built",
    request.traceId,
  );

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

  // 用户方案 §1：根据 reason 选择正确的 reasonCode
  // REDACTION_RESIDUAL_BLOCKED → 用专用 reasonCode，让调用方能识别脱敏阻断
  const reasonCode: DenialReasonCode =
    reason === "REDACTION_RESIDUAL_BLOCKED"
      ? "REDACTION_RESIDUAL_BLOCKED"
      : "SYSTEM_CONFIG_NEVER_EXPOSE";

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
        reasonCode,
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
