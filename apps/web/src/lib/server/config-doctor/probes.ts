/**
 * 六域只读探针（PR-1）
 *
 * ── 探针纯净性硬约束（P0-3）──
 * 本文件只允许出现 `findUnique / findMany / count / groupBy / aggregate`。
 * **禁止**调用任何 `refresh* / recalc* / sync* / update* / upsert* / delete*`：
 * 诊断必须零写库、零审计污染，否则"只读体检"就变成了无审批的批量写。
 * 需要"实时"健康时只读既有列 + 判断陈旧度（见 CONNECTOR_HEARTBEAT_STALE_MS）。
 *
 * ── 脱敏约束（§6.7 / D-3）──
 * finding 的每个字符串字段都由本层生成，只允许出现"友好名 + 白名单配置键"，
 * 不得出现环境变量名、源码路径、Prisma 表名、API 路由。
 */
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma-v3/client";
import { DEFAULT_MEMORY_POLICY, TOPK_MAX, TOPK_MIN } from "@/lib/server/memory-policy-service";
import { ConfigFaultCode, CONFIG_FAULT_META, type ConfigFaultDomain } from "./fault-codes";
import type { ConfigFinding, FindingSeverity, FindingState, ProbeOutcome } from "./types";

// ── 阈值（顶层常量，禁止散落硬编码）──

/** 知识资产停留在中间态超过该时长视为卡死 */
export const KNOWLEDGE_STUCK_MS = 6 * 60 * 60 * 1000; // 6h
/** 连接器心跳超过该时长视为陈旧 */
export const CONNECTOR_HEARTBEAT_STALE_MS = 30 * 60 * 1000; // 30min
/** 单探针读取护栏（只读观测，不承担执行超时语义；§3.5 约束的是工作流执行） */
export const PROBE_TIMEOUT_MS = 2500;

interface FindingSeed {
  code: ConfigFaultCode;
  severity: FindingSeverity;
  state: FindingState;
  title: string;
  detail: string;
  configKey?: string | null;
  currentHint?: string | null;
  expectedHint?: string | null;
  suggestedAction: string;
  targetKind?: string | null;
  targetId?: string | null;
}

/** 统一构造 finding：注入 id / 时间 / repairable=false（PR-1 不开放修复） */
function makeFinding(seed: FindingSeed, observedAt: string): ConfigFinding {
  const meta = CONFIG_FAULT_META[seed.code];
  return {
    findingId: `cf-${randomUUID()}`,
    domain: meta.domain,
    faultCode: seed.code,
    severity: seed.severity,
    state: seed.state,
    repairable: false,
    targetKind: seed.targetKind ?? null,
    targetId: seed.targetId ?? null,
    title: seed.title,
    detail: seed.detail,
    configKey: seed.configKey ?? null,
    currentHint: seed.currentHint ?? null,
    expectedHint: seed.expectedHint ?? null,
    suggestedAction: seed.suggestedAction,
    observedAt,
  };
}

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
}

// ═══════════════════════════════════════════════════════════════
// memory：记忆策略合法性 + 记忆存量
// ═══════════════════════════════════════════════════════════════
async function probeMemory(workspaceId: string, observedAt: string): Promise<ConfigFinding[]> {
  const [workspace, memoryCount] = await Promise.all([
    prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { memoryPolicy: true },
    }),
    prisma.memory.count({ where: { workspaceId, status: "active" } }),
  ]);

  const findings: ConfigFinding[] = [];

  const policy = workspace?.memoryPolicy as Record<string, unknown> | null | undefined;
  if (policy && typeof policy === "object") {
    const topK = policy.topK;
    const invalidTopK =
      topK !== undefined &&
      (typeof topK !== "number" || !Number.isInteger(topK) || topK < TOPK_MIN || topK > TOPK_MAX);
    if (invalidTopK) {
      findings.push(
        makeFinding(
          {
            code: ConfigFaultCode.MEMORY_POLICY_INVALID,
            severity: "high",
            state: "degraded",
            title: "记忆召回条数越界",
            detail: "记忆策略里的召回条数超出允许区间，检索可能返回异常结果。",
            configKey: "memoryPolicy.topK",
            currentHint: `当前 ${String(topK)}`,
            expectedHint: `应在 ${TOPK_MIN}-${TOPK_MAX} 之间（默认 ${DEFAULT_MEMORY_POLICY.topK}）`,
            suggestedAction: "将记忆策略的召回条数调整回合法区间后保存。",
            targetKind: "workspace",
            targetId: workspaceId,
          },
          observedAt,
        ),
      );
    }
  }

  if (memoryCount === 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.MEMORY_STORE_EMPTY,
          severity: "info",
          state: "healthy",
          title: "记忆库暂无内容",
          detail: "当前工作区还没有沉淀长期记忆，检索为空属正常现象。",
          suggestedAction: "正常对话几轮后记忆会自动沉淀，无需处理。",
          targetKind: "workspace",
          targetId: workspaceId,
        },
        observedAt,
      ),
    );
  }

  return findings;
}

// ═══════════════════════════════════════════════════════════════
// knowledge：资产状态分布 + 中间态卡死
// ═══════════════════════════════════════════════════════════════
async function probeKnowledge(workspaceId: string, observedAt: string): Promise<ConfigFinding[]> {
  const stuckBefore = new Date(Date.now() - KNOWLEDGE_STUCK_MS);
  const stuckBase: Prisma.KnowledgeAssetWhereInput = {
    tenantId: workspaceId,
    status: { in: ["scanning", "parsed"] },
    createdAt: { lt: stuckBefore },
  };
  const [grouped, stuckPending, stuckCount] = await Promise.all([
    prisma.knowledgeAsset.groupBy({
      by: ["status"],
      where: { tenantId: workspaceId },
      _count: { _all: true },
    }),
    // 停在中间态但仍在等人工审核：属正常等待，不是流水线卡死
    prisma.knowledgeAsset.count({
      where: { ...stuckBase, approvalStatus: "pending" },
    }),
    prisma.knowledgeAsset.count({
      where: { ...stuckBase, approvalStatus: { not: "pending" } },
    }),
  ]);

  const counts = new Map(grouped.map((g) => [g.status, g._count._all]));
  const active = counts.get("active") ?? 0;
  const total = grouped.reduce((sum, g) => sum + g._count._all, 0);

  const findings: ConfigFinding[] = [];

  // 等待审核 ≠ 故障：单列为 transient，不计入降级
  if (stuckPending > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.KNOWLEDGE_ASSETS_PENDING_REVIEW,
          severity: "low",
          state: "transient",
          title: "知识资产等待审核",
          detail: `有 ${stuckPending} 份知识资产已解析完成，正在等待审核激活，因此在检索中不可用。`,
          configKey: "knowledgeAsset.approvalStatus",
          currentHint: `待审 ${stuckPending} 份`,
          expectedHint: "审核通过后自动进入索引",
          suggestedAction: "到知识中心完成审核；这是流程等待，不是故障。",
          targetKind: "knowledge",
          targetId: workspaceId,
        },
        observedAt,
      ),
    );
  }

  // 非待审却长期停在中间态 → 真正的流水线卡死
  if (stuckCount > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.KNOWLEDGE_ASSETS_STUCK,
          severity: "medium",
          state: "degraded",
          title: "部分知识资产卡在处理中",
          detail: `有 ${stuckCount} 份知识资产长期停留在解析/向量化阶段，检索不到它们。`,
          configKey: "knowledgeAsset.status",
          currentHint: `卡住 ${stuckCount} 份`,
          expectedHint: "应推进到「已索引」",
          suggestedAction: "在知识中心对卡住的资产重新触发索引，或检查向量化配置。",
          targetKind: "knowledge",
          targetId: workspaceId,
        },
        observedAt,
      ),
    );
  }

  if (total > 0 && active === 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.KNOWLEDGE_INDEX_EMPTY,
          severity: "low",
          // 全部待审时只是"还没激活"，不是故障
          state: stuckPending > 0 && stuckCount === 0 ? "transient" : "degraded",
          title: "知识库无生效资料",
          detail:
            stuckPending > 0 && stuckCount === 0
              ? `知识库有 ${total} 份资产，均在等待审核激活，检索暂时为空。`
              : `知识库有 ${total} 份资产，但没有一份处于「已生效」，检索必然为空。`,
          configKey: "knowledgeAsset.status",
          currentHint: "生效 0 份",
          expectedHint: "至少 1 份生效",
          suggestedAction: "在知识中心完成审核并激活至少一份知识资产。",
          targetKind: "knowledge",
          targetId: workspaceId,
        },
        observedAt,
      ),
    );
  }

  return findings;
}

// ═══════════════════════════════════════════════════════════════
// skill：正文缺失 / 绑定待审 / 停用
// ═══════════════════════════════════════════════════════════════
async function probeSkill(workspaceId: string, observedAt: string): Promise<ConfigFinding[]> {
  // 只关心「真正用于对话」的技能：缺正文 **且被 SkillBinding 引用**。
  // 代码执行型技能（intel 9 件套由 SKILL_EXEC_MAP 直接运行）既不读 SKILL.md
  // 也没有任何绑定，若按"缺正文"上报即为假阳性（审查报告 P1-3）。
  const emptyContentSkills = await prisma.skill.findMany({
    where: {
      workspaceId,
      status: "active",
      OR: [{ skillMdContent: null }, { skillMdContent: "" }],
    },
    select: { id: true },
    take: 200,
  });
  const emptyIds = emptyContentSkills.map((s) => s.id);

  const [boundSkills, pendingBindings, inactive] = await Promise.all([
    emptyIds.length > 0
      ? prisma.skillBinding.groupBy({
          by: ["skillId"],
          where: { workspaceId, skillId: { in: emptyIds } },
        })
      : Promise.resolve([] as Array<{ skillId: string }>),
    prisma.skillBinding.count({ where: { workspaceId, approvalStatus: "pending" } }),
    // EXTERNAL 由 plugin 域统计，避免同一批记录被两个域重复计数
    prisma.skill.count({
      where: { workspaceId, status: { not: "active" }, source: { not: "EXTERNAL" } },
    }),
  ]);
  const missingContent = boundSkills.length;

  const findings: ConfigFinding[] = [];

  if (missingContent > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.SKILL_CONTENT_MISSING,
          severity: "high",
          state: "degraded",
          title: "技能缺少说明正文",
          detail: `有 ${missingContent} 个已绑定用于对话的技能缺少说明正文，模型无法按预期执行。`,
          configKey: "skill.skillMdContent",
          currentHint: `缺失 ${missingContent} 个`,
          expectedHint: "被绑定的技能都应有说明正文",
          suggestedAction: "补齐这些技能的说明正文，或先解除其绑定。",
          targetKind: "skill",
          targetId: workspaceId,
        },
        observedAt,
      ),
    );
  }

  if (pendingBindings > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.SKILL_BINDING_PENDING,
          severity: "low",
          // 正常等待态：不可当故障修复，只做说明
          state: "transient",
          title: "技能绑定等待审批",
          detail: `有 ${pendingBindings} 条技能绑定在等待审批，审批通过后才会生效。`,
          configKey: "skillBinding.approvalStatus",
          currentHint: `待审 ${pendingBindings} 条`,
          expectedHint: "审批完成后生效",
          suggestedAction: "到审批中心处理待审的技能绑定。",
          targetKind: "skill",
          targetId: null,
        },
        observedAt,
      ),
    );
  }

  if (inactive > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.SKILL_INACTIVE,
          // 停用是正常管理状态，不是故障：只作提示，不计入降级
          severity: "info",
          state: "healthy",
          title: "有技能处于停用状态",
          detail: `当前工作区有 ${inactive} 个技能（不含外部插件）被停用，不会参与调用。`,
          configKey: "skill.status",
          currentHint: `停用 ${inactive} 个`,
          expectedHint: "按需保持启用",
          suggestedAction: "确认是否为预期停用；需要时重新启用。",
          targetKind: "skill",
          targetId: null,
        },
        observedAt,
      ),
    );
  }

  return findings;
}

// ═══════════════════════════════════════════════════════════════
// connector：健康度 + 心跳陈旧
// ═══════════════════════════════════════════════════════════════
async function probeConnector(workspaceId: string, observedAt: string): Promise<ConfigFinding[]> {
  const staleBefore = new Date(Date.now() - CONNECTOR_HEARTBEAT_STALE_MS);
  const [grouped, staleCount] = await Promise.all([
    prisma.connector.groupBy({
      by: ["health"],
      where: { workspaceId },
      _count: { _all: true },
    }),
    prisma.connector.count({
      where: {
        workspaceId,
        lastHeartbeatAt: { lt: staleBefore },
      },
    }),
  ]);

  const down = grouped
    .filter((g) => g.health === "down" || g.health === "degraded")
    .reduce((sum, g) => sum + g._count._all, 0);

  const findings: ConfigFinding[] = [];

  if (down > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.CONNECTOR_HEALTH_DEGRADED,
          severity: "medium",
          state: "degraded",
          title: "连接器健康度下降",
          detail: `有 ${down} 个连接器处于降级或不可用状态，调用可能失败。`,
          configKey: "connector.health",
          currentHint: `异常 ${down} 个`,
          expectedHint: "全部为健康",
          suggestedAction: "到连接器管理页查看着健康详情并重新连接。",
          targetKind: "connector",
          targetId: null,
        },
        observedAt,
      ),
    );
  }

  if (staleCount > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.CONNECTOR_HEARTBEAT_STALE,
          severity: "medium",
          // 可能只是暂时空闲/网络抖动：标记 transient，先观察不急于处理
          state: "transient",
          title: "连接器心跳陈旧",
          detail: `有 ${staleCount} 个连接器超过 30 分钟没有心跳，可能已离线。`,
          configKey: "connector.lastHeartbeatAt",
          currentHint: `陈旧 ${staleCount} 个`,
          expectedHint: "持续有心跳",
          suggestedAction: "确认连接器宿主在线；若长期无心跳请重新连接。",
          targetKind: "connector",
          targetId: null,
        },
        observedAt,
      ),
    );
  }

  return findings;
}

// ═══════════════════════════════════════════════════════════════
// industry_pack：安装失败 / 已装未激活
// ═══════════════════════════════════════════════════════════════
async function probeIndustryPack(
  workspaceId: string,
  observedAt: string,
): Promise<ConfigFinding[]> {
  const [grouped, failedRecord] = await Promise.all([
    prisma.industryPackInstallation.groupBy({
      by: ["status"],
      where: { workspaceId },
      _count: { _all: true },
    }),
    // 取一条失败记录作为修复目标（PR-3 pack.retry_install 需要具体安装记录 ID）
    prisma.industryPackInstallation.findFirst({
      where: { workspaceId, status: "failed" },
      select: { id: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const counts = new Map(grouped.map((g) => [g.status, g._count._all]));
  const failed = counts.get("failed") ?? 0;
  const installed = (counts.get("installed") ?? 0) + (counts.get("active") ?? 0);
  const paused = counts.get("paused") ?? 0;

  const findings: ConfigFinding[] = [];

  if (failed > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.PACK_INSTALL_FAILED,
          severity: "high",
          state: "degraded",
          title: "行业包安装失败",
          detail: `有 ${failed} 个行业包安装失败，相关行业能力不可用。`,
          configKey: "industryPackInstallation.status",
          currentHint: `失败 ${failed} 个`,
          expectedHint: "安装完成",
          suggestedAction: "查看失败原因后重试安装（清单或依赖问题需先修正）。",
          targetKind: "industry_pack",
          // 绑定到具体失败记录，供 PR-3 受控重试定位（无记录时保持 null）
          targetId: failedRecord?.id ?? null,
        },
        observedAt,
      ),
    );
  }

  if (paused > 0) {
    findings.push(
      makeFinding(
        {
          code: ConfigFaultCode.PACK_INACTIVE,
          severity: "low",
          state: "degraded",
          title: "行业包未激活",
          detail: `有 ${paused} 个行业包已安装但处于暂停/未激活状态，能力暂不生效。`,
          configKey: "industryPackInstallation.status",
          currentHint: `未激活 ${paused} 个`,
          expectedHint: "按需激活",
          suggestedAction: "确认是否需要该行业能力；需要时重新激活。",
          targetKind: "industry_pack",
          targetId: null,
        },
        observedAt,
      ),
    );
  }

  // installed 仅用于说明"有安装记录"，避免误报空库
  void installed;

  return findings;
}

// ═══════════════════════════════════════════════════════════════
// plugin：外部来源插件停用
// ═══════════════════════════════════════════════════════════════
async function probePlugin(workspaceId: string, observedAt: string): Promise<ConfigFinding[]> {
  const inactive = await prisma.skill.count({
    where: { workspaceId, source: "EXTERNAL", status: { not: "active" } },
  });

  if (inactive === 0) return [];

  return [
    makeFinding(
      {
        code: ConfigFaultCode.PLUGIN_EXTERNAL_INACTIVE,
        // 停用是正常管理状态（含行业包卸载后的 graceful deprecation），只作提示
        severity: "info",
        state: "healthy",
        title: "外部插件被停用",
        detail: `有 ${inactive} 个外部来源插件处于停用状态，不会参与调用。`,
        configKey: "plugin.status",
        currentHint: `停用 ${inactive} 个`,
        expectedHint: "按需保持启用",
        suggestedAction: "确认是否为预期停用；需要时重新启用插件。",
        targetKind: "plugin",
        targetId: null,
      },
      observedAt,
    ),
  ];
}

// ═══════════════════════════════════════════════════════════════
// 注册表与编排
// ═══════════════════════════════════════════════════════════════

interface ProbeDef {
  domain: ConfigFaultDomain;
  run: (workspaceId: string, observedAt: string) => Promise<ConfigFinding[]>;
}

export const CONFIG_PROBES: readonly ProbeDef[] = [
  { domain: "memory", run: probeMemory },
  { domain: "knowledge", run: probeKnowledge },
  { domain: "skill", run: probeSkill },
  { domain: "connector", run: probeConnector },
  { domain: "industry_pack", run: probeIndustryPack },
  { domain: "plugin", run: probePlugin },
];

/** 读取护栏：只读观测的超时保护（不承担执行超时语义） */
function withProbeTimeout<T>(promise: Promise<T>, domain: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`探针 ${domain} 超时（>${PROBE_TIMEOUT_MS}ms）`)),
        PROBE_TIMEOUT_MS,
      );
      // Node 定时器不应阻止进程退出
      if (typeof timer === "object" && timer && "unref" in timer) {
        (timer as { unref: () => void }).unref();
      }
    }),
  ]);
}

/**
 * 并行执行六域探针。
 *
 * 单探针失败不拖垮整体：记录 probeError 并继续（诊断部分可用优于全部不可用）。
 */
export async function runAllProbes(workspaceId: string): Promise<ProbeOutcome[]> {
  const observedAt = new Date().toISOString();

  const outcomes = await Promise.all(
    CONFIG_PROBES.map(async (probe): Promise<ProbeOutcome> => {
      const startedAt = Date.now();
      try {
        const findings = await withProbeTimeout(probe.run(workspaceId, observedAt), probe.domain);
        return { domain: probe.domain, findings, durationMs: Date.now() - startedAt };
      } catch (error) {
        return {
          domain: probe.domain,
          findings: [],
          probeError: errorMessage(error),
          durationMs: Date.now() - startedAt,
        };
      }
    }),
  );

  return outcomes;
}
