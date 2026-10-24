/**
 * Project Context Dispatcher — R-01 P0 上下文安全边界 · 方案 A + P1 扩展
 *
 * 将项目空间 4 类资源（指令 / 文件 / 技能 / 优先链接）经 Context Broker 受控路径
 * 注入 LLM 上下文，替代第一批紧急止血时被切断的 projectContext 全文传递。
 *
 * 三域归属：Hermes Control Kernel（治理层 — 项目级策略 + 上下文安全边界）
 *
 * 安全保证（全部经 Context Broker 链路，不绕过）：
 *   1. 策略评估：evaluatePolicy 检查 actor roles + classificationCeiling
 *   2. 脱敏引擎：redactRetrievedItems 自动识别并替换密码/凭据/连接串等敏感字段
 *   3. Fail-Closed：二次扫描残留 RESTRICTED 值时拒绝生成 capsule（residualRisk=blocked）
 *   4. HMAC 审计：每条审计事件携带 eventHash + hmac，防篡改
 *   5. 熔断器联动：EmergencyCircuitBreaker tripped 时返回空 capsule
 *   6. 5 分钟 TTL + 一次性消费：capsule 不可复用、不可重放
 *   7. 归属校验纵深防御（2026-08-21 P0 修复）：四个检索器 SQL 层均追加
 *      workspaceId = ctx.tenantId 过滤，即使调用方缺失前置归属校验也拒绝跨租户读取
 *      （入口侧校验见 chat-route-service.ts 的 findProjectOrThrow 同款 findFirst）
 *
 * 抽出于 apps/web/src/app/api/chat/route.ts（P0 测试覆盖任务，2026-07-20 v3.44.05-dev）
 * —— 原文件 route.ts 受 Next.js App Router 限制无法 export 非 HTTP 方法，抽出后可被测试导入。
 */
import { createHash } from "crypto";
import { prisma } from "@/lib/prisma";
import type { ContextRetriever } from "@/lib/server/context-security/broker/context-broker";

/**
 * P1.0 项目指令受控检索器 — 将 ProjectInstruction.content 经 Context Broker 注入 LLM。
 *
 * 检索范围（最小化）：
 *   - 仅检索 ProjectInstruction.content（用户编辑的项目指令文本）
 *   - 不检索：FileRecord.parseContent（文件原文）、连接器凭据、系统配置
 *
 * sourceRef 脱敏：`pi:${projectId.slice(0, 8)}` — 仅保留前 8 字符，足够审计追溯但不足以重建 projectId
 */
export const projectInstructionRetriever: ContextRetriever = async (selector, ctx) => {
  // 仅响应 document 类型的检索请求（ProjectInstruction 作为指令文档）
  if (selector.resourceType !== "document") return null;

  // 从 Prisma 读取 ProjectInstruction（R-05a 重命名后的模型）
  // P0 归属校验纵深防御（2026-08-21）：SQL 层追加 workspaceId 过滤，即使调用方缺失前置归属校验也拒绝跨租户读取
  const instruction = await prisma.projectInstruction.findFirst({
    where: { projectId: ctx.projectId, workspaceId: ctx.tenantId },
    select: { content: true, updatedAt: true },
  });

  if (!instruction || !instruction.content?.trim()) return null;

  // sourceRef 不暴露真实 projectId，仅保留前 8 字符用于审计追溯
  const maskedProjectId = ctx.projectId.slice(0, 8);
  const sourceRef = `pi:${maskedProjectId}`;

  // provenanceHash: SHA-256 前 16 字符（与 Context Broker 约定一致）
  const provenanceHash = createHash("sha256")
    .update(`${ctx.projectId}:${instruction.updatedAt.toISOString()}`)
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: instruction.content,
    sourceRef,
    provenanceHash,
  };
};

/**
 * P1 文件相关性排序（2026-08-21）：中文虚词单字集合。
 * 2-gram 中任一字命中虚词表即视为噪声词丢弃（如「单的」「的交」），
 * 避免停用词 bigram 污染评分。确定性、零 LLM、零外部依赖。
 */
const CJK_STOPCHARS = new Set(
  "的了是在和与或请我你他它她这那有没不为之对从被把吗呢吧以及个也都很更最就还又再上下中".split(""),
);

/**
 * P1 文件相关性排序（2026-08-21）：从用户查询提取关键词（确定性，零 LLM）。
 * - 英文：长度 >= 3 的 [a-z0-9_-] 单词（小写化）
 * - 中文：连续汉字段的 2-gram，过滤含虚词的组合
 * - 去重后上限 40 个（防御超长查询）
 */
function extractQueryKeywords(query: string): string[] {
  const trimmed = query?.trim();
  if (!trimmed) return [];
  const englishWords = trimmed.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) ?? [];
  const cjkSegments = trimmed.match(/[\u4e00-\u9fa5]+/g) ?? [];
  const cjkBigrams: string[] = [];
  for (const seg of cjkSegments) {
    for (let i = 0; i < seg.length - 1; i++) {
      const bg = seg.slice(i, i + 2);
      if (!CJK_STOPCHARS.has(bg[0]) && !CJK_STOPCHARS.has(bg[1])) {
        cjkBigrams.push(bg);
      }
    }
  }
  return [...new Set([...englishWords, ...cjkBigrams])].slice(0, 40);
}

/**
 * P1 文件相关性排序（2026-08-21）：计算单个文件与关键词集合的相关性得分。
 * - 文件名命中：每关键词 +5（文件名是强信号，用户常按文件名提问）
 * - 内容命中：每关键词 +min(出现次数, 8)（高频命中封顶，防止单文件刷分）
 * - 得分 0 = 无命中（排序时回退到 createdAt desc 原序）
 */
function scoreFileRelevance(keywords: string[], name: string, content: string): number {
  if (keywords.length === 0) return 0;
  const lowerName = name.toLowerCase();
  const lowerContent = content.toLowerCase();
  let score = 0;
  for (const kw of keywords) {
    if (lowerName.includes(kw)) score += 5;
    const occurrences = lowerContent.split(kw).length - 1;
    if (occurrences > 0) score += Math.min(occurrences, 8);
  }
  return score;
}

/** P1 相关性排序：候选池大小（SQL take），最终注入上限仍为 10 */
const FILE_CANDIDATE_LIMIT = 30;
/** P1 相关性排序：最终注入 capsule 的文件条目上限（与旧行为一致） */
const FILE_INJECT_LIMIT = 10;

/**
 * P1.1 项目文件受控检索器 — 将 FileRecord.parseContent 经 Context Broker 注入 LLM。
 *
 * 检索范围：
 *   - 仅检索 relatedProjectId === ctx.projectId 且 deletedAt === null 的文件
 *   - 仅包含 parseStatus === "parsed" 且 parseContent 非空的文件
 *   - fallback：parseContent 为空时降级到 parseSummary（旧文件兼容）
 *   - 单文件内容截断 4000 字符（与 CapsuleContentItem.excerpt 上限对齐）
 *   - 候选池上限 30（createdAt desc），最终注入上限 10（避免 capsule 膨胀）
 *
 * P1 相关性排序（2026-08-21）：
 *   - 通过 RetrievalContext.userQuery（契约 1.2.0）提取关键词，对候选文件评分
 *   - 存在命中（score > 0）时按得分降序注入前 10，文件名命中权重高于内容命中
 *   - 无命中 / userQuery 缺失时回退 createdAt desc 原序（旧行为，保证不丢上下文）
 *   - 修复前按创建时间全量注入最新 10 个文件，与问题零相关性匹配，
 *     无关文件稀释上下文权重，导致模型回退到训练数据（幻觉根源之一）
 *
 * P0-2 修复：query 由 dispatcher 严格匹配常量 "project_files"，retriever 内部不再检查 query
 *
 * sourceRef 脱敏：`pf:${projectId.slice(0, 8)}` — 不暴露真实 ID
 */
export const projectFileRetriever: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType !== "document") return null;
  // P0-2 修复：dispatcher 已通过 query === "project_files" 严格匹配路由到此，无需再检查 query

  const files = await prisma.fileRecord.findMany({
    where: {
      relatedProjectId: ctx.projectId,
      workspaceId: ctx.tenantId,
      deletedAt: null,
      parseStatus: "parsed",
    },
    orderBy: { createdAt: "desc" },
    take: FILE_CANDIDATE_LIMIT,
    select: { id: true, name: true, parseContent: true, parseSummary: true, updatedAt: true },
  });

  const validFiles = files.filter(
    (f) => (f.parseContent?.trim() || f.parseSummary?.trim()) && f.name,
  );
  if (validFiles.length === 0) return null;

  // P1 相关性排序：有命中时按得分降序（同分保持 createdAt desc 原序），否则保持原序
  const keywords = extractQueryKeywords(ctx.userQuery ?? "");
  let orderedFiles = validFiles;
  if (keywords.length > 0) {
    const scored = validFiles.map((f, idx) => ({
      file: f,
      idx,
      score: scoreFileRelevance(
        keywords,
        f.name,
        f.parseContent?.trim() || f.parseSummary?.trim() || "",
      ),
    }));
    if (scored.some((s) => s.score > 0)) {
      scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
      orderedFiles = scored.map((s) => s.file);
    }
  }
  const selectedFiles = orderedFiles.slice(0, FILE_INJECT_LIMIT);

  // 拼接所有文件内容为单个 rawContent（每个文件 4000 字符上限，按相关性排序后的顺序）
  const maskedProjectId = ctx.projectId.slice(0, 8);
  const parts: string[] = [];
  const hashParts: string[] = [];
  for (const f of selectedFiles) {
    const content = (f.parseContent?.trim() || f.parseSummary?.trim() || "").slice(0, 4000);
    parts.push(`# ${f.name}\n\n${content}`);
    hashParts.push(`${f.id}:${f.updatedAt.toISOString()}`);
  }

  const sourceRef = `pf:${maskedProjectId}`;
  const provenanceHash = createHash("sha256")
    .update(hashParts.join("|"))
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: parts.join("\n\n---\n\n"),
    sourceRef,
    provenanceHash,
  };
};

/**
 * P1.2 项目绑定技能受控检索器 — 将 ProjectSkillBinding（含 Skill 元数据）经 Context Broker 注入 LLM。
 *
 * 检索范围：
 *   - 仅检索 approvalStatus === "approved" 的绑定（L4 待审批/已拒绝的不注入）
 *   - 仅暴露技能 id / name / description（不含 skill 配置正文与凭据）
 *   - sourceRef 脱敏：`ps:${projectId.slice(0, 8)}`
 */
export const projectSkillRetriever: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType !== "knowledge_item") return null;

  const bindings = await prisma.projectSkillBinding.findMany({
    where: { projectId: ctx.projectId, workspaceId: ctx.tenantId, approvalStatus: "approved", deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      skillId: true,
      skill: { select: { id: true, name: true, description: true } },
      createdAt: true,
    },
  });

  if (bindings.length === 0) return null;

  const maskedProjectId = ctx.projectId.slice(0, 8);
  const parts: string[] = bindings.map((b) => {
    const name = b.skill?.name ?? b.skillId;
    const desc = b.skill?.description?.trim() ?? "";
    return `- ${name}${desc ? `：${desc.slice(0, 200)}` : ""}`;
  });

  const sourceRef = `ps:${maskedProjectId}`;
  const provenanceHash = createHash("sha256")
    .update(`${ctx.projectId}:${bindings.length}`)
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: `# 项目绑定技能\n\n${parts.join("\n")}`,
    sourceRef,
    provenanceHash,
  };
};

/**
 * P1.3 项目优先链接受控检索器 — 将 ProjectPriorityLink 经 Context Broker 注入 LLM。
 *
 * 检索范围：
 *   - 仅暴露 title + url（不暴露 connectorId 关联的系统级 Connector 凭据）
 *   - sourceRef 脱敏：`pl:${projectId.slice(0, 8)}`
 */
export const projectPriorityLinkRetriever: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType !== "record") return null;

  const links = await prisma.projectPriorityLink.findMany({
    where: { projectId: ctx.projectId, workspaceId: ctx.tenantId, deletedAt: null },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, title: true, url: true, updatedAt: true },
  });

  if (links.length === 0) return null;

  const maskedProjectId = ctx.projectId.slice(0, 8);
  const parts: string[] = links.map((l) => `- [${l.title}](${l.url})`);
  const hashParts: string[] = links.map((l) => `${l.id}:${l.updatedAt.toISOString()}`);

  const sourceRef = `pl:${maskedProjectId}`;
  const provenanceHash = createHash("sha256")
    .update(hashParts.join("|"))
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: `# 项目优先链接\n\n${parts.join("\n")}`,
    sourceRef,
    provenanceHash,
  };
};

/**
 * P2.4 项目知识库受控检索器 — 企业知识中心（Knowledge Evidence Plane）经 Context Broker 注入 LLM。
 *
 * 双线融合（P2）：主 chat 快车道此前完全不查知识库（仅 slow-lane 查询），本检索器把
 * 知识库作为第 5 类项目资源接入受控注入链路。
 *
 * 检索范围（最小化 + 治理继承）：
 *   - 仅检索 active 索引快照（candidate 资产不进入检索，promote 门禁不变）
 *   - ACL 先行（store.query 内部过滤 principals + revoked/quarantined）
 *   - 仅注入证据原文（chunk text，每条截断 1500 字符，上限 5 条）
 *   - 空知识库直接跳过（不产生无谓的查询记录与审计）
 *
 * sourceRef 脱敏：`pk:${projectId.slice(0, 8)}` — 与其余四个检索器同款脱敏约定
 */
export const projectKnowledgeRetriever: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType !== "knowledge_item") return null;
  const query = ctx.userQuery?.trim();
  if (!query) return null;

  // 惰性导入：dispatcher 被 chat 主链路同步引用，知识域模块按需加载避免冷启动开销
  const { getKnowledgeStore, ensureKnowledgeRestored } = await import(
    "@/lib/server/knowledge/route-shared"
  );
  const store = getKnowledgeStore(ctx.tenantId);
  await ensureKnowledgeRestored(ctx.tenantId);

  // 空库短路：不产生查询记录/审计噪声
  if (store.listAssets(ctx.tenantId).length === 0) return null;

  const result = await store.query({
    taskId: `task-kbctx-${ctx.projectId.slice(0, 8)}`,
    workflowRunId: `wfr-kbctx-${ctx.projectId.slice(0, 8)}`,
    tenantId: ctx.tenantId,
    actor: { type: "user", id: ctx.actor.id, roles: ["viewer"] },
    auditTraceId: `trace-kbctx-${ctx.projectId.slice(0, 8)}`,
    policySnapshotId: "chat-context-broker",
    query: query.slice(0, 2000),
    purpose: "answer",
    retrievalMode: "hybrid",
    evidenceRequirement: {
      minCitations: 1,
      freshnessPolicy: "prefer_latest",
      allowUnverifiedSources: false,
    },
    governance: { riskLevel: "low", approvalStatus: "not_required" },
  });

  if (result.answerStatus !== "grounded" || result.evidence.length === 0) return null;

  // 证据原文注入（top 5，每条 1500 字符）
  const parts: string[] = [];
  for (const e of result.evidence.slice(0, 5)) {
    const text = store.getDerivativeText(e.derivativeId, ctx.tenantId);
    if (!text?.trim()) continue;
    const locator =
      e.locator.type === "page"
        ? `第 ${e.locator.page} 页`
        : e.locator.type === "paragraph"
          ? `段落 ${e.locator.paragraph}`
          : e.locator.type;
    parts.push(`[证据 ${e.evidenceId.slice(0, 8)}｜${locator}｜相关度 ${e.relevanceScore.toFixed(2)}]\n${text.slice(0, 1500)}`);
  }
  if (parts.length === 0) return null;

  const sourceRef = `pk:${ctx.projectId.slice(0, 8)}`;
  const provenanceHash = createHash("sha256")
    .update(`${result.receipt.receiptId}:${result.evidence.map((e) => e.evidenceId).join(",")}`)
    .digest("hex")
    .slice(0, 16);

  return {
    selector,
    rawContent: `# 企业知识库检索证据（查询：${query.slice(0, 100)}）\n\n${parts.join("\n\n")}`,
    sourceRef,
    provenanceHash,
  };
};

/**
 * P1 项目上下文 dispatcher — 根据 selector.resourceType + query 常量路由到对应 retriever。
 *
 * P0-2 修复后路由规则（query 必须等于固定常量，禁止包含用户原文）：
 *   - resourceType === "document" + query === "project_instruction" → projectInstructionRetriever
 *   - resourceType === "document" + query === "project_files"      → projectFileRetriever
 *   - resourceType === "knowledge_item" + query === "project_skills"  → projectSkillRetriever
 *   - resourceType === "record" + query === "priority_links"          → projectPriorityLinkRetriever
 *   - resourceType === "knowledge_item" + query === "knowledge_base"  → projectKnowledgeRetriever（P2 双线融合）
 *
 * 安全属性：
 *   - query 常量不进入 ContextBroker.evaluateSingleSelector 的 RestrictedBlocklist 检查路径
 *   - 任何非预设常量的 query 都返回 null（deny by default）
 *   - 资源类型不匹配也返回 null（最小权限原则）
 */
export const projectContextDispatcher: ContextRetriever = async (selector, ctx) => {
  if (selector.resourceType === "document") {
    // P0-2 修复：用严格等于匹配常量，避免用户原文触发 RestrictedBlocklist
    if (selector.query === "project_files") {
      return projectFileRetriever(selector, ctx);
    }
    if (selector.query === "project_instruction") {
      return projectInstructionRetriever(selector, ctx);
    }
    return null;
  }
  if (selector.resourceType === "knowledge_item") {
    if (selector.query === "project_skills") {
      return projectSkillRetriever(selector, ctx);
    }
    if (selector.query === "knowledge_base") {
      return projectKnowledgeRetriever(selector, ctx);
    }
  }
  if (selector.resourceType === "record" && selector.query === "priority_links") {
    return projectPriorityLinkRetriever(selector, ctx);
  }
  return null;
};
