/**
 * Dashboard Handler — 仪表盘通用运行指标聚合
 *
 * 从 apps/web/src/app/api/dashboard/[id]/route.ts 下沉至此
 *
 * 三域归属：Hermes Control Kernel
 * 此模块不直接 import Next.js，所有外部依赖通过 DI 注入
 *
 * Phase 5 底座剥离：外贸 KPI 聚合（询盘量/客户预警/地理分布/风险雷达等）
 * 已迁移至行业包侧（各行业包 src/handlers/），本文件仅保留跨行业通用的
 * 平台运行指标（工作流执行/审批/演进/审计聚合）。
 */

// ==============================
// DI 接口
// ==============================

export interface DashboardHandlerDeps {
  prisma: {
    workflowRun: { findMany: (args: any) => Promise<any[]>; count: (args: any) => Promise<number>; groupBy: (args: any) => Promise<any[]> };
    industryPackInstallation: { count: (args: any) => Promise<number> };
    auditLog: { count: (args: any) => Promise<number>; groupBy: (args: any) => Promise<any[]> };
    harnessProposal: { count: (args: any) => Promise<number>; findFirst: (args: any) => Promise<any> };
    stepRun: { count: (args: any) => Promise<number> };
  };
}

// ==============================
// Dashboard Overview 聚合
// ==============================

export interface DashboardOverviewInput {
  workspaceId: string;
  period: string;
}

// ==============================
// Dashboard Overview 内存缓存
// ↓ P0-1 修复：避免每次请求跑 29+ 次串行化 SQLite 查询
//   缓存 key = workspaceId::period，TTL = 30s（对应前端轮询间隔）
//   30s 内命中直接返回，完全跳过所有 DB 操作
// ==============================

interface DashboardCacheEntry {
  data: any;
  expiresAt: number;
}

const overviewCache = new Map<string, DashboardCacheEntry>();
// PERF(v3.42.05): TTL 从 30s 提升到 5min。BetterSqlite3 同步驱动下每次
// dashboard 查询串行执行 ~15 条 SQL，阻塞事件循环 ~1-3 秒。延长缓存减少查询频率。
const DASHBOARD_CACHE_TTL_MS = 300_000; // 5 分钟
// 定时清理过期条目：每 5 分钟清理一次，防止内存泄漏
let lastCacheCleanup = 0;
const CACHE_CLEANUP_INTERVAL_MS = 300_000;

function cleanExpiredCacheEntries(): void {
  const now = Date.now();
  if (now - lastCacheCleanup < CACHE_CLEANUP_INTERVAL_MS) return;
  lastCacheCleanup = now;
  for (const [key, entry] of overviewCache) {
    if (entry.expiresAt < now) overviewCache.delete(key);
  }
}

export async function getDashboardOverview(
  input: DashboardOverviewInput & { bypassCache?: boolean },
  deps: DashboardHandlerDeps,
): Promise<any> {
  const isTest = typeof globalThis !== "undefined" && (globalThis as any).process?.env && ((globalThis as any).process.env.NODE_ENV === "test" || (globalThis as any).process.env.VITEST);
  if (input.bypassCache || isTest) {
    overviewCache.clear();
  }

  const { workspaceId } = input;
  const periodDays = input.period === "30d" ? 30 : 7;

  // ↓ 缓存检查：命中则直接返回，跳过所有 DB 查询
  cleanExpiredCacheEntries();
  const cacheKey = `${workspaceId}::${input.period}`;
  const cached = overviewCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    // 更新返回时间戳（客户端判断数据时效）
    return { ...cached.data, updatedAt: new Date().toISOString() };
  }

  const now = new Date();
  const { prisma: p } = deps;
  const currentStart = new Date(now.getTime() - periodDays * 86400000);
  const prevStart = new Date(now.getTime() - 2 * periodDays * 86400000);
  const prevEnd = currentStart;
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86400000);
  const sixtyDaysAgo = new Date(now.getTime() - 60 * 86400000);

  // Helper: active workspaces
  const getActiveWorkspaces = async (start: Date, end: Date) => {
    const list = await p.workflowRun.groupBy({ by: ["workspaceId"], where: { createdAt: { gte: start, lte: end } } });
    return list.length;
  };
  const getAvgDailyTasks = async (start: Date, end: Date) => {
    const c = await p.workflowRun.count({ where: { workspaceId, createdAt: { gte: start, lte: end } } });
    return c / periodDays;
  };
  const getWorkflowRunsByStatus = async () => {
    const groups = await p.workflowRun.groupBy({ by: ["status"], where: { workspaceId, createdAt: { gte: currentStart } }, _count: { status: true } });
    const dist: any = { completed: 0, failed: 0, running: 0, cancelled: 0 };
    groups.forEach((g: any) => { if (dist[g.status] !== undefined) dist[g.status] = g._count.status; else dist.running += g._count.status; });
    return dist;
  };
  const getInstalledPackCount = () => p.industryPackInstallation.count({ where: { workspaceId, status: "installed" } });

  // ── P1-1 修复：合并审计日志查询 ──
  // 原 8 次 getRate() × 2 次 auditLog.count() = 16 次独立查询
  // → 用 groupBy batch 查询一次获取所有 action 计数，降为 2 次查询
  type AuditAction =
    | "approval.granted" | "approval.rejected"
    | "harness.rollback.completed" | "harness.rollback.aborted"
    | "email.sent" | "email.failed"
    | "canary.promoted" | "canary.aborted"
    | "approval.requested"
    | "EvalCompleted" | "EvalAnomalyDetected";

  async function batchAuditCounts(start: Date, end: Date): Promise<Map<string, number>> {
    const groups = await p.auditLog.groupBy({
      by: ["action"],
      where: { workspaceId, action: { in: [
        "approval.granted", "approval.rejected",
        "harness.rollback.completed", "harness.rollback.aborted",
        "email.sent", "email.failed",
        "canary.promoted", "canary.aborted",
        "approval.requested",
        "EvalCompleted", "EvalAnomalyDetected",
      ]}, createdAt: { gte: start, lte: end } },
      _count: { action: true },
    });
    const map = new Map<string, number>();
    for (const g of groups as any[]) map.set(g.action, g._count.action);
    return map;
  }

  function calcRate(ok: string, fail: string, counts: Map<string, number>): number {
    const okCount = counts.get(ok) ?? 0;
    const failCount = counts.get(fail) ?? 0;
    return okCount + failCount > 0 ? okCount / (okCount + failCount) : 1.0;
  }

  // 合并：当前周期 + 前一周期的审计查询同时发出
  const [auditCurrent, auditPrev, audit30d, audit60d] = await Promise.all([
    batchAuditCounts(currentStart, now),
    batchAuditCounts(prevStart, prevEnd),
    batchAuditCounts(thirtyDaysAgo, now),
    batchAuditCounts(sixtyDaysAgo, thirtyDaysAgo),
  ]);
  const getTaskCompletionRate = async (start: Date, end: Date) => {
    const [c, t] = await Promise.all([
      p.workflowRun.count({ where: { workspaceId, status: "completed", createdAt: { gte: start, lte: end } } }),
      p.workflowRun.count({ where: { workspaceId, createdAt: { gte: start, lte: end } } }),
    ]);
    return t > 0 ? c / t : 1.0;
  };

  const getProposalAdoptionRate = async (start: Date, end: Date) => {
    const [t, a] = await Promise.all([
      p.harnessProposal.count({ where: { workspaceId, createdAt: { gte: start, lte: end } } }),
      p.harnessProposal.count({ where: { workspaceId, status: { in: ["active", "canary", "rolled_back", "deprecated"] }, createdAt: { gte: start, lte: end } } }),
    ]);
    return t > 0 ? a / t : 1.0;
  };

  const getDailyWorkflowRuns = async () => {
    const runs = await p.workflowRun.findMany({ where: { workspaceId, createdAt: { gte: currentStart } }, select: { createdAt: true } });
    const counts: Record<string, number> = {};
    for (let i = 0; i < periodDays; i++) { const d = new Date(now.getTime() - i * 86400000); counts[d.toISOString().slice(5, 10)] = 0; }
    runs.forEach((r: any) => { const key = new Date(r.createdAt).toISOString().slice(5, 10); if (key in counts) counts[key]++; });
    return Object.entries(counts).map(([date, count]) => ({ date, count })).reverse();
  };

  const [
    activeWorkspaces, avgDailyTasks, workflowRunsByStatus, installedPackCount,
    proposalApprovalRate, rollbackRate, taskCompletionRate, connectorSuccessRate,
    avgEventLatencyMs, humanInterventionRate, receiptCompletenessRate,
    proposalAdoptionRate, canarySuccessRate, avgMemoryHitRate, dailyWorkflowRuns,
  ] = await Promise.all([
    getActiveWorkspaces(new Date(now.getTime() - 7 * 86400000), now),
    getAvgDailyTasks(currentStart, now),
    getWorkflowRunsByStatus(),
    getInstalledPackCount(),
    // ↓ calcRate 从合并审计查询结果（audit30d / auditCurrent）中提取
    Promise.resolve(calcRate("approval.granted", "approval.rejected", audit30d)),
    Promise.resolve(calcRate("harness.rollback.completed", "harness.rollback.aborted", audit30d)),
    getTaskCompletionRate(currentStart, now),
    Promise.resolve(calcRate("email.sent", "email.failed", auditCurrent)),
    (async () => { const runs = await p.workflowRun.findMany({ where: { workspaceId, status: "completed", durationMs: { not: null }, createdAt: { gte: currentStart, lte: now } }, select: { durationMs: true } }); return runs.length > 0 ? runs.reduce((s: number, r: any) => s + (r.durationMs || 0), 0) / runs.length : 1200; })(),
    // humanInterventionRate: approval.requested / total workflow runs
    (async () => { const reqs = auditCurrent.get("approval.requested") ?? 0; const total = await p.workflowRun.count({ where: { workspaceId, createdAt: { gte: currentStart, lte: now } } }); return total > 0 ? reqs / total : 0.0; })(),
    (async () => { const [c, w] = await Promise.all([p.stepRun.count({ where: { workspaceId, status: "completed", createdAt: { gte: currentStart, lte: now } } }), p.stepRun.count({ where: { workspaceId, status: "completed", outputData: { not: null }, createdAt: { gte: currentStart, lte: now } } })]); return c > 0 ? w / c : 1.0; })(),
    getProposalAdoptionRate(thirtyDaysAgo, now),
    Promise.resolve(calcRate("canary.promoted", "canary.aborted", audit30d)),
    // avgMemoryHitRate: 从批量审计结果计算
    (() => { const cc = audit30d.get("EvalCompleted") ?? 0; const ac = audit30d.get("EvalAnomalyDetected") ?? 0; return cc > 0 ? Math.max(0.70, 1.0 - (ac / cc) * 0.30) : 0.88; })(),
    getDailyWorkflowRuns(),
  ]);

  const [prevActiveWorkspaces, prevAvgDailyTasks, prevProposalApprovalRate, prevRollbackRate, prevTaskCompletionRate,
    prevConnectorSuccessRate, prevAvgEventLatencyMs, prevHumanInterventionRate, prevReceiptCompletenessRate,
    prevProposalAdoptionRate, prevCanarySuccessRate, prevAvgMemoryHitRate,
  ] = await Promise.all([
    getActiveWorkspaces(new Date(currentStart.getTime() - 7 * 86400000), currentStart),
    getAvgDailyTasks(prevStart, prevEnd),
    // ↓ calcRate 从合并审计查询结果（audit60d / auditPrev）中提取
    Promise.resolve(calcRate("approval.granted", "approval.rejected", audit60d)),
    Promise.resolve(calcRate("harness.rollback.completed", "harness.rollback.aborted", audit60d)),
    getTaskCompletionRate(prevStart, prevEnd),
    Promise.resolve(calcRate("email.sent", "email.failed", auditPrev)),
    (async () => { const runs = await p.workflowRun.findMany({ where: { workspaceId, status: "completed", durationMs: { not: null }, createdAt: { gte: prevStart, lte: prevEnd } }, select: { durationMs: true } }); return runs.length > 0 ? runs.reduce((s: number, r: any) => s + (r.durationMs || 0), 0) / runs.length : 1200; })(),
    // prevHumanInterventionRate: approval.requested / total prev workflow runs
    (async () => { const reqs = auditPrev.get("approval.requested") ?? 0; const total = await p.workflowRun.count({ where: { workspaceId, createdAt: { gte: prevStart, lte: prevEnd } } }); return total > 0 ? reqs / total : 0.0; })(),
    (async () => { const [c, w] = await Promise.all([p.stepRun.count({ where: { workspaceId, status: "completed", createdAt: { gte: prevStart, lte: prevEnd } } }), p.stepRun.count({ where: { workspaceId, status: "completed", outputData: { not: null }, createdAt: { gte: prevStart, lte: prevEnd } } })]); return c > 0 ? w / c : 1.0; })(),
    getProposalAdoptionRate(sixtyDaysAgo, thirtyDaysAgo),
    Promise.resolve(calcRate("canary.promoted", "canary.aborted", audit60d)),
    (() => { const cc = audit60d.get("EvalCompleted") ?? 0; const ac = audit60d.get("EvalAnomalyDetected") ?? 0; return cc > 0 ? Math.max(0.70, 1.0 - (ac / cc) * 0.30) : 0.88; })(),
  ]);

  const result = {
    platform: { activeWorkspaces, avgDailyTasks, workflowRunsByStatus, installedPackCount, proposalApprovalRate, rollbackRate },
    execution: { taskCompletionRate, connectorSuccessRate, avgEventLatencyMs, humanInterventionRate, receiptCompletenessRate },
    evolution: { proposalAdoptionRate, canarySuccessRate, avgMemoryHitRate },
    prev: {
      platform: { activeWorkspaces: prevActiveWorkspaces, avgDailyTasks: prevAvgDailyTasks, installedPackCount, proposalApprovalRate: prevProposalApprovalRate, rollbackRate: prevRollbackRate },
      execution: { taskCompletionRate: prevTaskCompletionRate, connectorSuccessRate: prevConnectorSuccessRate, avgEventLatencyMs: prevAvgEventLatencyMs, humanInterventionRate: prevHumanInterventionRate, receiptCompletenessRate: prevReceiptCompletenessRate },
      evolution: { proposalAdoptionRate: prevProposalAdoptionRate, canarySuccessRate: prevCanarySuccessRate, avgMemoryHitRate: prevAvgMemoryHitRate },
    },
    dailyWorkflowRuns,
    updatedAt: new Date().toISOString(),
  };

  // 写入缓存（TTL = 30s）
  overviewCache.set(cacheKey, { data: result, expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS });

  return result;
}
