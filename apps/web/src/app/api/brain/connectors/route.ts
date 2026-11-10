/**
 * GET/PATCH /api/brain/connectors — 智慧大脑连接器页面 API
 *
 * 三域归属：OpenClaw Execution Runtime
 *
 * v3.44.10-dev 上线前整改：
 * - 删除 hasSearchConnector fake 注入（旧的 mock 兼容补丁）
 * - DB 空时按 real-connectors.ts 幂等 upsert（首启即有真实数据）
 * - 从 prisma.connector.config JSON 透传 authType/riskLevel/applyUrl/docsUrl
 *   到前端，Drawer Config 标签页可展示「申请官方凭据」入口
 *
 * GET：返回富化后的连接器列表（含 successRate / failureRate / lastReceiptAt /
 *      requiredAutomationLevel / leaseStatus / applyUrl / docsUrl）
 * PATCH：连接器状态切换（激活/停用），内置连接器保护，含完整审计日志
 */
import { prisma } from "@/lib/prisma";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { createAuditEntry, updateAuditEntry, writeAuditLog } from "@/lib/server/audit";
import { getEnrichedConnectors, expireStaleLeases } from "@/lib/server/connectors";
import { getConnectorEvidenceBatch } from "@/lib/server/evidence-helpers";
import { checkConnectorActivationGate } from "@/lib/server/connector-automation";
import { REAL_CONNECTORS, buildConnectorConfigFromDef } from "@/lib/server/connectors/real-connectors";
// 凭据表单元数据解析（行业包 requiredEnvVars → 结构化 envVars）
import { resolveFormEnvVars } from "@/lib/server/connector-form-metadata";
// 行业包连接器元数据自愈（生产旧行仍要求 3 个 WhatsApp 字段的根因修复）
import { refreshPackConnectorMetadata } from "@/lib/server/pack-connector-metadata";
import type { WorkspaceContext } from "@/lib/workspace";
// R-04 修复（2026-07-19）：首次 seeding 后调用 registerAllConnectors
//   将 13 个 connector（6 builtin + 7 OAuth/API Key）注册到 CapabilityRegistry
import { registerAllConnectors } from "@/lib/server/connectors/connector-registry";

// 辅助函数，用于分组
function groupBy<T>(array: T[], keyFn: (item: T) => string): Record<string, T[]> {
  return array.reduce((result, item) => {
    const key = keyFn(item);
    if (!result[key]) {
      result[key] = [];
    }
    result[key].push(item);
    return result;
  }, {} as Record<string, T[]>);
}

/** 安全解析 JSON 字符串字段，失败时返回默认值 */
function parseJsonField<T>(raw: unknown, fallback: T): T {
  if (Array.isArray(raw)) return raw as unknown as T;
  if (typeof raw !== "string") return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as unknown as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 2026-10-30 清理批次：已下线模板 ID（模板行回收范围）
 *   - conn-real-code-executor：执行器模块已删除（无执行路由 + spawnSync 最高风险面）
 *   - conn-real-stripe：无业务调用链 + L4 真实扣款风险
 * 仅回收「从未配置凭据且无执行回执」的残留行，用户真实使用过的连接器不受影响。
 */
const PRUNED_TEMPLATE_IDS = ["conn-real-code-executor", "conn-real-stripe"] as const;

/**
 * 元数据刷新节流（2026-10-30 性能优化）：非首启时每次 GET 都会执行 15 组
 * findFirst+update（约 30 条 SQL）。模块级 TTL 缓存让同一 workspace 5 分钟内
 * 只刷新一次，页面加载更快（稳定简单快速连通目标）；首启 seed 不受节流影响。
 */
const SEED_REFRESH_TTL_MS = 5 * 60 * 1000;
const seedRefreshCache = new Map<string, number>();

/**
 * 首启 fallback：DB 无 connector 时按 real-connectors 元数据幂等建档。
 * —— 上线后运行 `pnpm exec prisma db seed` 也会触发同样的写入。
 * —— config JSON 构造统一走 buildConnectorConfigFromDef（real-connectors.ts 单一真相源）。
 *
 * 2026-10-05 修复（跨 workspace 主键碰撞）：行主键一律用全新随机 UUID，
 * 模板溯源存 config.templateId。此前 create/upsert 直接以 conn-real-* 为全局 @id：
 *   - 第二个空 workspace 触发 seed 时 upsert 命中他区行 → 本区一张卡都建不出来；
 *   - 模板创建的冲突检查若不按 workspace 过滤会误判「已存在」（409 但列表看不到）。
 */
async function ensureRealConnectorsSeeded(workspaceId: string) {
  const count = await prisma.connector.count({ where: { workspaceId } });
  const isFirstSeed = count === 0;
  // 元数据刷新策略：
  // - 空库 → 全量 create（首启 seed；每行独立 UUID，与其它 workspace 互不冲突）
  // - 非空库 → 只 update 本 workspace 已存在的模板行（id 或 config.templateId 匹配），
  //   不 create 新行 —— 保证用户删除过的连接器不会被"复活"。
  //   （新增模板（如 Zoho）通过「新建 → 从模板创建」手动补建，尊重删除决策。）
  //   2026-10-30：非首启刷新受 5 分钟 TTL 节流（见 SEED_REFRESH_TTL_MS）。
  // 修复：老库在 config JSON 字段引入前 seed 的行没有 applyUrl/envVars，
  // 导致前端「去官网授权」按钮与凭据表单完全不渲染（表现为按钮无响应/假链接）。
  const refreshFresh =
    !isFirstSeed && Date.now() - (seedRefreshCache.get(workspaceId) ?? 0) < SEED_REFRESH_TTL_MS;
  if (refreshFresh) {
    await pruneDeprecatedTemplateRows(workspaceId);
    return;
  }
  for (const c of REAL_CONNECTORS) {
    const cfg = buildConnectorConfigFromDef(c);
    if (isFirstSeed) {
      await prisma.connector.create({
        data: {
          id: crypto.randomUUID(),
          workspaceId,
          name: c.name,
          iconEmoji: c.iconEmoji,
          description: c.description,
          status: c.defaultStatus,
          category: c.category,
          source: c.source,
          packId: c.packId ?? null,
          requiredAutomationLevel: c.requiredAutomationLevel,
          permissions: JSON.stringify(c.permissions),
          usedByAgents: JSON.stringify([]),
          config: cfg,
        },
      });
    } else {
      // update-only：本 workspace 内按 id（老 seed 行）或 config.templateId
      //（模板创建行）匹配；行不存在（已被删除）时跳过，避免复活
      const existing = await prisma.connector.findFirst({
        where: {
          workspaceId,
          OR: [
            { id: c.id },
            { config: { path: ["templateId"], equals: c.id } },
          ],
        },
        select: { id: true },
      });
      if (!existing) continue;
      await prisma.connector.update({
        where: { id: existing.id },
        data: {
          name: c.name,
          iconEmoji: c.iconEmoji,
          description: c.description,
          category: c.category,
          requiredAutomationLevel: c.requiredAutomationLevel,
          permissions: JSON.stringify(c.permissions),
          config: cfg,
        },
      });
    }
  }
  seedRefreshCache.set(workspaceId, Date.now());

  // 仅首次 seed（DB 从空到有）时注册 CapabilityRegistry，避免每次 GET 重复注册
  if (isFirstSeed) {
    // R-04 修复（2026-07-19）：首次 seeding 后注册 connector 到 CapabilityRegistry
    //   - 幂等：已注册的会跳过
    //   - 注册失败不影响主流程（仅日志告警），用户可手动触发 registerAllConnectors
    try {
      const results = await registerAllConnectors(workspaceId, "system");
      const registered = results.filter((r) => r.registered).length;
      const skipped = results.length - registered;
      console.info(
        `[brain/connectors] 首启注册 CapabilityRegistry 完成：${registered} 新增 / ${skipped} 跳过（共 ${results.length}）`,
      );
    } catch (err) {
      console.error("[brain/connectors] 首启注册 CapabilityRegistry 失败（不影响主流程）", err);
    }
  }
}

/**
 * 回收已下线模板的残留行（2026-10-30 清理批次）。
 * 护栏：仅删除「无 ConnectorSetup 凭据且无 ActionReceipt 回执」的行 —— 用户配置过
 * 或执行过的连接器一律保留（尊重使用痕迹）；删除动作写审计可追溯。
 * 单行失败（如存在外键租约引用）仅日志告警，不阻断主流程。
 */
async function pruneDeprecatedTemplateRows(workspaceId: string) {
  for (const templateId of PRUNED_TEMPLATE_IDS) {
    try {
      const row = await prisma.connector.findFirst({
        where: {
          workspaceId,
          OR: [
            { id: templateId },
            { config: { path: ["templateId"], equals: templateId } },
          ],
        },
        select: { id: true, name: true },
      });
      if (!row) continue;
      const [setup, receiptCount] = await Promise.all([
        prisma.connectorSetup.findUnique({
          where: {
            workspaceId_connectorId: { workspaceId, connectorId: row.id },
          },
          select: { connectorId: true },
        }),
        prisma.actionReceipt.count({ where: { connectorId: row.id } }),
      ]);
      if (setup || receiptCount > 0) continue;
      await prisma.connector.delete({ where: { id: row.id } });
      await writeAuditLog({
        actor: "system",
        action: "connector.template.pruned",
        targetType: "Connector",
        targetId: row.id,
        workspaceId,
        riskLevel: "medium",
        detail: `已下线模板「${row.name}」的未使用残留行已自动回收（无凭据配置、无执行回执）`,
        contextSnapshot: { templateId, reason: "connector-cleanup-2026-10-30" },
      });
    } catch (err) {
      console.error(`[brain/connectors] 回收下线模板 ${templateId} 失败（跳过）`, err);
    }
  }
}

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  try {
    const workspaceId = ctx.workspaceId;

    // §5.2 P0 修复（2026-07-13）：兜底清理当前 workspace 过期租约
    void expireStaleLeases(workspaceId).catch((err) => {
      console.error("[brain/connectors] 兜底清理过期租约失败", err);
    });

    // 首启 fallback：DB 无 connector 时自动按 real-connectors 元数据写入
    await ensureRealConnectorsSeeded(workspaceId);

    // 2026-11-10：行业包连接器元数据自愈 —— mapping.yaml 的 UX 元数据（envVars /
    // applyUrl / authType / healthCheckUrl）只在新装时写库，已安装旧行永不刷新，
    // 导致生产 WhatsApp 仍要求 3 个字段。此处按当前 mapping 回写（5 分钟节流，
    // 失败不影响页面）。
    await refreshPackConnectorMetadata(workspaceId).catch((err) => {
      console.warn("[brain/connectors] 行业包连接器元数据刷新失败（不影响列表）", err);
    });

    // 使用富化后的连接器列表（含真实健康数据）
    const enriched = await getEnrichedConnectors(workspaceId);

    const evidenceBatch = await getConnectorEvidenceBatch(
      workspaceId,
      enriched.map((c) => c.id),
    );

    // 兼容旧数据：packId 为空时标记为系统级而非特定行业
    // R-01 修复（2026-07-19）：§8.2 边界 — 富化时一并返回 linkedAgents，
    //   避免前端 Drawer.Bindings 跨域调用 /api/agents
    //   批量查询 Agent 表（N=1 次 findMany），按 usedByAgents JSON 反查
    const allUsedAgentIds = new Set<string>();
    for (const c of enriched) {
      const list = Array.isArray(c.usedByAgents)
        ? c.usedByAgents
        : parseJsonField<string[]>(c.usedByAgents, []);
      for (const id of list) allUsedAgentIds.add(id);
    }
    const linkedAgentsMap: Record<string, { id: string; name: string; role: string }> = {};
    if (allUsedAgentIds.size > 0) {
      const agents = await prisma.agent.findMany({
        where: { id: { in: Array.from(allUsedAgentIds) } },
        select: { id: true, name: true, role: true },
      });
      for (const a of agents) {
        linkedAgentsMap[a.id] = { id: a.id, name: a.name, role: a.role };
      }
    }

    const formatted = enriched.map((c) => {
      const ev = evidenceBatch[c.id];
      // 从 config JSON 透传官方申请 URL / 文档 / env vars / registryType
      const cfg = (c as { config?: Record<string, unknown> | null }).config ?? null;
      const usedList = Array.isArray(c.usedByAgents)
        ? c.usedByAgents
        : parseJsonField<string[]>(c.usedByAgents, []);
      return {
        ...c,
        packId: c.packId || "system",
        permissions: Array.isArray(c.permissions) ? c.permissions : parseJsonField<string[]>(c.permissions, []),
        usedByAgents: usedList,
        auditTraceId: ev?.auditTraceId ?? null,
        policySnapshotVersion: ev?.policySnapshotVersion ?? null,
        applyUrl: (cfg?.applyUrl as string) ?? null,
        docsUrl: (cfg?.docsUrl as string) ?? null,
        applyHint: (cfg?.applyHint as string) ?? null,
        // 2026-11-10：附带 envConfigured —— 服务器环境变量已配置时前端可「一键连接」，
        // 用户无需重复粘贴同一个 Token（只暴露布尔，不暴露任何值）
        envVars: resolveFormEnvVars(cfg).map((v) => ({
          ...v,
          envConfigured: Boolean(process.env[v.key]?.trim()),
        })),
        requiredEnvVars: (cfg?.requiredEnvVars as string[] | undefined) ?? null,
        registryType: (cfg?.registryType as string) ?? null,
        credentialKind: (cfg?.credentialKind as string) ?? null,
        // R-01：注入 linkedAgents（只包含实际存在的 agent，过滤掉孤儿 ID）
        linkedAgents: usedList
          .map((id) => linkedAgentsMap[id])
          .filter((a): a is { id: string; name: string; role: string } => Boolean(a)),
      };
    });

    // 2026-11-01：平台内部执行面（config.internal=true，Edge Chat/Gateway 等底座自有
    // I/O 通道）不出现在连接器控制台——它们不是用户可配置的外部集成，网关地址/密钥属
    // 部署级 env 配置；DB 行保留，chat-capability/channel-bridge 等运行时消费不受影响。
    // 「从模板创建」下拉同步隐藏（internal 模板不应被用户重建为可配置行）。
    const userVisible = formatted.filter(
      (c) => (c as { config?: Record<string, unknown> | null }).config?.internal !== true,
    );

    const grouped = groupBy(userVisible, (c) => c.category || "other");

    // 2026-10-05：模板摘要 —— 供「新建 → 从模板创建」下拉使用（§8.2：brain 页面数据
    // 统一走 api/brain/* 管道，不另开接口）。含全部 REAL_CONNECTORS（含用户已删除、
    // 需要重建的模板）。
    const templates = REAL_CONNECTORS.filter((c) => !c.internal).map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      iconEmoji: c.iconEmoji,
      description: c.description,
      registryType: c.registryType ?? null,
      credentialKind: c.credentialSource.kind,
      requiredAutomationLevel: c.requiredAutomationLevel,
    }));

    return ApiResponse.ok({
      connectors: userVisible,
      grouped,
      templates,
      totalCount: userVisible.length,
    });
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "获取连接器失败",
      500,
    );
  }
}, "VIEWER");

export const PATCH = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  try {
    const workspaceId = ctx.workspaceId;
    const body = await req.json();
    const { id, status, approvalCheckpointId } = body;

    if (!id || !status) {
      return ApiResponse.apiError("Missing id or status", 400);
    }

    // 系统内置连接器保护：不允许停用
    const existing = await prisma.connector.findUnique({
      where: { id, workspaceId },
      select: {
        source: true,
        status: true,
        name: true,
        category: true,
        requiredAutomationLevel: true,
      },
    });
    if (!existing) {
      return ApiResponse.apiError("连接器不存在", 404);
    }
    const isDeactivating = status !== "active" && status !== "connected";
    if (existing.source === "builtin" && isDeactivating) {
      return ApiResponse.apiError("系统内置连接器不可停用", 403);
    }

    // §5.2 高危门禁：L3/L4 激活必须经过审批 checkpoint
    const isActivating = status === "active" || status === "connected";
    if (isActivating) {
      const gate = await checkConnectorActivationGate({
        workspaceId,
        connectorId: id,
        connectorName: existing.name,
        category: existing.category,
        source: existing.source,
        dbAutomationLevel: existing.requiredAutomationLevel,
        approvalCheckpointId,
        actor: ctx.userId || "system",
      });
      if (!gate.ok) return gate.response;
    }

    // 二阶段审计：操作前 pending
    const auditResult = await createAuditEntry({
      actor: ctx.userId || "system",
      action:
        status === "active" || status === "connected"
          ? "connector.activate"
          : "connector.deactivate",
      targetType: "Connector",
      targetId: id,
      riskLevel: "medium",
      workspaceId,
      workflowRunId: undefined,
      contextSnapshot: { previousStatus: existing.status },
    });

    try {
      await prisma.connector.update({
        where: { id, workspaceId },
        data: { status },
      });

      await updateAuditEntry({
        auditId: auditResult.auditId,
        status: "success",
        detail: `Successfully updated connector ${id} to ${status}`,
      });

      // 写一条独立的审计行（与 connector.activate.approval_requested 形成链路）
      await writeAuditLog({
        actor: ctx.userId || "system",
        action: status === "active" || status === "connected"
          ? "connector.activate.success"
          : "connector.deactivate.success",
        targetType: "Connector",
        targetId: id,
        workspaceId,
        riskLevel: "medium",
        detail: `连接器「${existing.name}」状态变更为 ${status}`,
        contextSnapshot: {
          previousStatus: existing.status,
          newStatus: status,
          approvalCheckpointId,
        },
      }).catch(() => {});

      return ApiResponse.ok({ success: true });
    } catch (e) {
      await updateAuditEntry({
        auditId: auditResult.auditId,
        status: "failed",
        detail: `Failed to update connector ${id}: ${e instanceof Error ? e.message : String(e)}`,
      });
      throw e;
    }
  } catch (error) {
    return ApiResponse.apiError(
      error instanceof Error ? error.message : "更新连接器失败",
      500,
    );
  }
}, "ADMIN");