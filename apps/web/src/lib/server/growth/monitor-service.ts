/**
 * 监控驾驶舱聚合服务（阶段 4.1 /growth/monitor）
 *
 * 数据源（全部按 workspaceId 隔离）：
 *   - PerformanceSnapshot：各平台最新快照（浏览/完播/互动/转化）
 *   - MasterVideo：成片（时长/创建时间），按 workflowRunId 分轮
 *   - VideoScript：脚本（CTA），关联成本（ShotCandidate.cost 汇总）
 *   - ActionReceipt：发布回执（connectorId 前缀 social.publish.）
 *
 * 聚合口径：每轮运行每平台只取最新一条快照（避免多 interval 重复计数）。
 */
import { prisma } from "@/lib/prisma";

export interface MonitorPlatformSnapshot {
  platform: string;
  interval: string;
  snapshotAt: string;
  views: number;
  completionRate: number;
  engagement: number;
  conversions: number;
}

export interface MonitorRunReceipt {
  platform: string;
  outcome: string;
  url?: string;
  failureReason?: string;
}

export interface MonitorRunCard {
  workflowRunId: string;
  createdAt: string;
  cta?: string;
  durationSec?: number;
  cost: number;
  snapshots: MonitorPlatformSnapshot[];
  receipts: MonitorRunReceipt[];
  /** 数据来源：workflow=旧 growth 管线；studio=营销工作室发布任务（闭环批次 A） */
  source?: "workflow" | "studio";
  /** studio 来源时的发布任务标题（战役/广告名） */
  label?: string;
}

export interface MonitorPlatformRow {
  platform: string;
  views: number;
  conversions: number;
  avgCompletion: number;
  snapshotCount: number;
}

export interface MonitorOverview {
  kpi: {
    totalViews: number;
    avgCompletionRate: number;
    totalConversions: number;
    totalCost: number;
    runCount: number;
  };
  platforms: MonitorPlatformRow[];
  runs: MonitorRunCard[];
}

const PUBLISH_CONNECTOR_PREFIX = "social.publish.";
const MAX_RUNS = 20;

/**
 * Studio 发布轮次（内容工厂域，闭环批次 A）：
 * PublishTask(PUBLISHED/FAILED) → run 卡。回执已由 publish-service 落库
 * （connectorId = social.publish.<channel>），此处直接从任务行构造展示字段；
 * 平台快照由批次 D 的回流 cron 补齐（PerformanceSnapshot 回写后自动聚合）。
 */
async function getStudioPublishedRuns(workspaceId: string): Promise<MonitorRunCard[]> {
  const tasks = await prisma.publishTask.findMany({
    where: { workspaceId, status: { in: ["PUBLISHED", "FAILED"] } },
    orderBy: { updatedAt: "desc" },
    take: MAX_RUNS,
  });
  if (tasks.length === 0) return [];

  const scriptIds = Array.from(
    new Set(tasks.map((task) => task.scriptId).filter((id): id is string => Boolean(id))),
  );
  const [scripts, costGroups] = await Promise.all([
    scriptIds.length
      ? prisma.videoScript.findMany({
          where: { id: { in: scriptIds } },
          select: { id: true, cta: true },
        })
      : Promise.resolve([] as Array<{ id: string; cta: string }>),
    scriptIds.length
      ? prisma.generationJob.groupBy({
          by: ["scriptId"],
          where: { workspaceId, scriptId: { in: scriptIds } },
          _sum: { actualCost: true },
        })
      : Promise.resolve([] as Array<{ scriptId: string | null; _sum: { actualCost: number | null } }>),
  ]);
  const ctaByScript = new Map(scripts.map((script) => [script.id, script.cta]));
  const costByScript = new Map(
    costGroups
      .filter((group) => group.scriptId)
      .map((group) => [group.scriptId as string, group._sum.actualCost ?? 0]),
  );

  return tasks.map((task) => {
    const external = (task.externalReference ?? null) as { postedUrl?: unknown } | null;
    return {
      workflowRunId: `publish-task-${task.id}`,
      createdAt: task.updatedAt.toISOString(),
      cta: task.scriptId ? ctaByScript.get(task.scriptId) ?? undefined : undefined,
      cost: task.scriptId ? (costByScript.get(task.scriptId) ?? 0) : 0,
      snapshots: [],
      receipts: [
        {
          platform: task.channel,
          outcome: task.status === "PUBLISHED" ? "success" : "failure",
          url:
            typeof external?.postedUrl === "string"
              ? external.postedUrl
              : task.exportPackageUrl ?? undefined,
          failureReason:
            task.status === "FAILED"
              ? ((task.failureReason as { message?: unknown } | null)?.message ?? undefined) as
                  | string
                  | undefined
              : undefined,
        },
      ],
      source: "studio" as const,
      label: task.title,
    };
  });
}

export async function getMonitorOverview(workspaceId: string): Promise<MonitorOverview> {
  const [masters, scripts, snapshots, receipts, costRows, studioRuns] = await Promise.all([
    prisma.masterVideo.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: MAX_RUNS,
    }),
    prisma.videoScript.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: 60,
      select: { id: true, workflowRunId: true, cta: true, createdAt: true },
    }),
    prisma.performanceSnapshot.findMany({
      where: { workspaceId },
      orderBy: { snapshotAt: "desc" },
      take: 600,
    }),
    prisma.actionReceipt.findMany({
      where: { workspaceId, connectorId: { startsWith: PUBLISH_CONNECTOR_PREFIX } },
      orderBy: { createdAt: "desc" },
      take: 300,
    }),
    prisma.shotCandidate.findMany({
      where: { workspaceId },
      select: { scriptId: true, cost: true },
    }),
    getStudioPublishedRuns(workspaceId),
  ]);

  // 成本按 scriptId 汇总（ShotCandidate 无 workflowRunId，经 VideoScript 间接关联）
  const costByScript = new Map<string, number>();
  for (const row of costRows) {
    costByScript.set(row.scriptId, (costByScript.get(row.scriptId) ?? 0) + row.cost);
  }
  const scriptByRun = new Map<string, { id: string; cta: string; createdAt: Date }>();
  for (const s of scripts) {
    if (s.workflowRunId && !scriptByRun.has(s.workflowRunId)) {
      scriptByRun.set(s.workflowRunId, { id: s.id, cta: s.cta, createdAt: s.createdAt });
    }
  }

  // 每轮运行（以 masterVideo 的 workflowRunId 为准，去重保持最新在前）
  const runIds: string[] = [];
  for (const m of masters) {
    if (m.workflowRunId && !runIds.includes(m.workflowRunId)) runIds.push(m.workflowRunId);
  }

  // 每轮每平台只保留最新快照
  const latestSnapByRun = new Map<string, Map<string, (typeof snapshots)[number]>>();
  for (const snap of snapshots) {
    if (!snap.workflowRunId) continue;
    let byPlatform = latestSnapByRun.get(snap.workflowRunId);
    if (!byPlatform) {
      byPlatform = new Map();
      latestSnapByRun.set(snap.workflowRunId, byPlatform);
    }
    const existing = byPlatform.get(snap.platform);
    if (!existing || snap.snapshotAt > existing.snapshotAt) byPlatform.set(snap.platform, snap);
  }

  const runs: MonitorRunCard[] = runIds.map((runId) => {
    const master = masters.find((m) => m.workflowRunId === runId);
    const script = scriptByRun.get(runId);
    const snapMap = latestSnapByRun.get(runId);
    const runReceipts = receipts.filter((r) => r.workflowRunId === runId);
    return {
      workflowRunId: runId,
      createdAt: (master?.createdAt ?? script?.createdAt ?? new Date()).toISOString(),
      cta: script?.cta,
      durationSec: master?.durationSec,
      cost: script ? (costByScript.get(script.id) ?? 0) : 0,
      snapshots: snapMap
        ? Array.from(snapMap.values()).map((s) => ({
            platform: s.platform,
            interval: s.interval,
            snapshotAt: s.snapshotAt.toISOString(),
            views: s.views,
            completionRate: s.completionRate,
            engagement: s.engagement,
            conversions: s.conversions,
          }))
        : [],
      receipts: runReceipts.map((r) => ({
        platform: r.connectorId.slice(PUBLISH_CONNECTOR_PREFIX.length),
        outcome: r.outcome,
        url: (r.response as { url?: string } | null)?.url,
        failureReason: r.failureReason ?? undefined,
      })),
    };
  });

  // KPI 与平台分布（口径：每轮每平台最新快照）
  const allLatest = runs.flatMap((r) => r.snapshots);
  const totalViews = allLatest.reduce((sum, s) => sum + s.views, 0);
  const totalConversions = allLatest.reduce((sum, s) => sum + s.conversions, 0);
  const avgCompletionRate = allLatest.length
    ? allLatest.reduce((sum, s) => sum + s.completionRate, 0) / allLatest.length
    : 0;
  const totalCost = Array.from(costByScript.values()).reduce((sum, c) => sum + c, 0);

  const platformMap = new Map<string, { views: number; conversions: number; completionSum: number; count: number }>();
  for (const s of allLatest) {
    const row = platformMap.get(s.platform) ?? { views: 0, conversions: 0, completionSum: 0, count: 0 };
    row.views += s.views;
    row.conversions += s.conversions;
    row.completionSum += s.completionRate;
    row.count += 1;
    platformMap.set(s.platform, row);
  }
  const platforms: MonitorPlatformRow[] = Array.from(platformMap.entries())
    .map(([platform, row]) => ({
      platform,
      views: row.views,
      conversions: row.conversions,
      avgCompletion: row.count ? row.completionSum / row.count : 0,
      snapshotCount: row.count,
    }))
    .sort((a, b) => b.views - a.views);

  // 双域合并（闭环批次 A）：studio 发布轮 + legacy workflow 轮，时间倒序，封顶 MAX_RUNS
  const mergedRuns = [...studioRuns, ...runs]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_RUNS);
  const studioCost = studioRuns.reduce((sum, run) => sum + run.cost, 0);
  const mergedTotalCost = totalCost + studioCost;

  return {
    kpi: {
      totalViews,
      avgCompletionRate,
      totalConversions,
      totalCost: mergedTotalCost,
      runCount: mergedRuns.length,
    },
    platforms,
    runs: mergedRuns,
  };
}
