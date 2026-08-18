/**
 * 项目管理聚合服务（v2 三入口 · /growth/projects）
 *
 * 每轮生产运行 = 一个项目条目，聚合真实管线领域表（全部按 workspaceId 隔离）：
 *   - VideoScript：脚本（CTA / storyboard 镜数），每轮运行的锚点实体
 *   - MasterVideo：成片时长（有则该轮已合成）
 *   - ShotCandidate / ShotSelection：候选数与成本、已选片数
 *   - ActionReceipt：发布回执（social.publish.*）→ 已发布平台
 *   - PerformanceSnapshot：每轮每平台最新快照浏览汇总
 *   - WorkflowRun（按 runId 关联）：运行状态与失败原因
 *
 * 聚合上限 MAX_PROJECTS=50（性能约束：列表页聚合数据封顶）。
 */
import { prisma } from "@/lib/prisma";
import { resolveAssetUrl, type AssetKind } from "@/lib/server/growth/asset-cdn";

export interface FactoryProjectRow {
  workflowRunId: string;
  createdAt: string;
  cta: string;
  shots: number;
  selectedShots: number;
  candidates: number;
  masterDurationSec: number | null;
  cost: number;
  runStatus: string;
  errorMessage?: string;
  publishedPlatforms: string[];
  totalViews: number;
}

export interface FactoryProjectsOverview {
  total: number;
  running: number;
  completed: number;
  failed: number;
  totalCost: number;
  publishedCount: number;
  projects: FactoryProjectRow[];
}

const PUBLISH_CONNECTOR_PREFIX = "social.publish.";
const MAX_PROJECTS = 50;

/** storyboard Json 条目（与 use-content-factory / pipeline 约定一致） */
interface StoryboardShot {
  shotId: string;
}

export async function listFactoryProjects(workspaceId: string): Promise<FactoryProjectsOverview> {
  const [scripts, masters, costRows, selections, receipts, snapshots] = await Promise.all([
    prisma.videoScript.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: MAX_PROJECTS,
      select: { id: true, workflowRunId: true, cta: true, storyboard: true, createdAt: true },
    }),
    prisma.masterVideo.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      select: { workflowRunId: true, durationSec: true },
    }),
    prisma.shotCandidate.findMany({
      where: { workspaceId },
      select: { scriptId: true, cost: true },
    }),
    prisma.shotSelection.findMany({
      where: { workspaceId },
      select: { scriptId: true },
    }),
    prisma.actionReceipt.findMany({
      where: { workspaceId },
      select: { workflowRunId: true, connectorId: true, outcome: true, failureReason: true },
    }),
    prisma.performanceSnapshot.findMany({
      where: { workspaceId },
      orderBy: { snapshotAt: "desc" },
      select: { workflowRunId: true, platform: true, snapshotAt: true, views: true },
    }),
  ]);

  // 成本 / 选片数按 scriptId 汇总
  const costByScript = new Map<string, number>();
  const candCountByScript = new Map<string, number>();
  for (const row of costRows) {
    costByScript.set(row.scriptId, (costByScript.get(row.scriptId) ?? 0) + row.cost);
    candCountByScript.set(row.scriptId, (candCountByScript.get(row.scriptId) ?? 0) + 1);
  }
  const selCountByScript = new Map<string, number>();
  for (const sel of selections) {
    selCountByScript.set(sel.scriptId, (selCountByScript.get(sel.scriptId) ?? 0) + 1);
  }

  // 成片按 run 去重（取最新）
  const masterByRun = new Map<string, number>();
  for (const m of masters) {
    if (m.workflowRunId && !masterByRun.has(m.workflowRunId)) {
      masterByRun.set(m.workflowRunId, m.durationSec);
    }
  }

  // 每轮每平台最新快照 → 浏览汇总
  const latestSnapByRun = new Map<string, Map<string, number>>();
  for (const snap of snapshots) {
    if (!snap.workflowRunId) continue;
    let byPlatform = latestSnapByRun.get(snap.workflowRunId);
    if (!byPlatform) {
      byPlatform = new Map();
      latestSnapByRun.set(snap.workflowRunId, byPlatform);
    }
    if (!byPlatform.has(snap.platform)) byPlatform.set(snap.platform, snap.views);
  }

  // 回执按 run 汇总：发布平台（成功去重）+ 失败原因（任一失败）
  const publishedByRun = new Map<string, Set<string>>();
  const failureByRun = new Map<string, string>();
  for (const r of receipts) {
    if (!r.workflowRunId) continue;
    if (r.connectorId.startsWith(PUBLISH_CONNECTOR_PREFIX) && r.outcome === "success") {
      const set = publishedByRun.get(r.workflowRunId) ?? new Set<string>();
      set.add(r.connectorId.slice(PUBLISH_CONNECTOR_PREFIX.length));
      publishedByRun.set(r.workflowRunId, set);
    }
    if (r.outcome === "failure" && !failureByRun.has(r.workflowRunId)) {
      failureByRun.set(r.workflowRunId, r.failureReason ?? "执行失败");
    }
  }

  /* 状态推断（growth 管线不落 WorkflowRun 行，runId 为关联字符串）：
     任一回执失败 → failed；已发布且监控快照存在 → completed；否则 running */
  function inferRunStatus(runId: string): string {
    if (failureByRun.has(runId)) return "failed";
    const published = publishedByRun.get(runId);
    if (published && published.size > 0 && latestSnapByRun.has(runId)) return "completed";
    return "running";
  }

  const projects: FactoryProjectRow[] = scripts.flatMap((s) => {
    if (!s.workflowRunId) return [];
    const shots = Array.isArray(s.storyboard)
      ? (s.storyboard as unknown[]).filter((sh) => (sh as StoryboardShot | null)?.shotId).length
      : 0;
    return [{
      workflowRunId: s.workflowRunId,
      createdAt: s.createdAt.toISOString(),
      cta: s.cta,
      shots,
      selectedShots: selCountByScript.get(s.id) ?? 0,
      candidates: candCountByScript.get(s.id) ?? 0,
      masterDurationSec: masterByRun.get(s.workflowRunId) ?? null,
      cost: costByScript.get(s.id) ?? 0,
      runStatus: inferRunStatus(s.workflowRunId),
      errorMessage: failureByRun.get(s.workflowRunId),
      publishedPlatforms: Array.from(publishedByRun.get(s.workflowRunId) ?? []),
      totalViews: Array.from(latestSnapByRun.get(s.workflowRunId)?.values() ?? []).reduce((a, b) => a + b, 0),
    }];
  });

  const running = projects.filter((p) => ["pending", "running", "waiting"].includes(p.runStatus)).length;
  const failed = projects.filter((p) => ["failed", "cancelled"].includes(p.runStatus)).length;
  const completed = projects.filter((p) => p.runStatus === "completed").length;

  return {
    total: projects.length,
    running,
    completed,
    failed,
    totalCost: projects.reduce((sum, p) => sum + p.cost, 0),
    publishedCount: projects.filter((p) => p.publishedPlatforms.length > 0).length,
    projects,
  };
}

/* ==================== P2-2 单轮运行详情（点行钻入） ==================== */

/** storyboard Json 镜头条目（与 use-content-factory / pipeline 约定一致） */
interface StoryboardShotFull {
  shotId?: unknown;
  durationSec?: unknown;
  visualPrompt?: unknown;
  voiceover?: unknown;
}

export interface FactoryProjectDetailShot {
  shotId: string;
  durationSec: number | null;
  visualPrompt: string;
  voiceover: string;
  /** 已选候选 provider（无选择为 null） */
  selectedProvider: string | null;
}

export interface FactoryProjectDetailVariant {
  ratio: string;
  url: string | null;
}

export interface FactoryProjectDetailImage {
  id: string;
  prompt: string;
  model: string;
  selected: boolean;
  url: string | null;
  createdAt: string;
}

export interface FactoryProjectDetailReceipt {
  receiptId: string;
  connectorId: string;
  outcome: string;
  executedAt: string;
  failureReason: string | null;
  traceId: string | null;
}

export interface FactoryProjectDetailSnapshot {
  platform: string;
  interval: string;
  snapshotAt: string;
  views: number;
  engagement: number;
  conversions: number;
}

export interface FactoryProjectDetail {
  run: {
    runId: string;
    status: string;
    errorMessage: string | null;
    createdAt: string;
  };
  script: {
    id: string;
    cta: string;
    createdAt: string;
    shots: FactoryProjectDetailShot[];
  } | null;
  master: {
    id: string;
    durationSec: number;
    variants: FactoryProjectDetailVariant[];
    createdAt: string;
  } | null;
  covers: Array<{ id: string; selected: boolean; url: string | null }>;
  images: FactoryProjectDetailImage[];
  receipts: FactoryProjectDetailReceipt[];
  snapshots: FactoryProjectDetailSnapshot[];
  cost: number;
}

/** CDN URL（视频/图片）便捷封装 */
function assetUrl(assetId: string | null | undefined, kind: AssetKind): string | null {
  return resolveAssetUrl(assetId, kind);
}

/** 单轮运行详情：run 状态 + 脚本分镜 + 成片/封面（CDN url）+ 生成图片 + 执行回执 + 表现快照
 *  锚点说明：growth 管线的 workflowRunId 是前端生成的关联字符串（不落 WorkflowRun 行），
 *  因此以 runId 直接聚合领域表，任一表有记录即视为该轮存在。 */
export async function getProjectDetail(workspaceId: string, runId: string): Promise<FactoryProjectDetail | null> {
  const [scriptRow, masters, images, receipts, snapshots] = await Promise.all([
    prisma.videoScript.findFirst({
      where: { workspaceId, workflowRunId: runId },
      orderBy: { createdAt: "desc" },
      select: { id: true, cta: true, storyboard: true, createdAt: true },
    }),
    prisma.masterVideo.findMany({
      where: { workspaceId, workflowRunId: runId },
      orderBy: { createdAt: "desc" },
      take: 1,
    }),
    prisma.generatedImage.findMany({
      where: { workspaceId, workflowRunId: runId },
      orderBy: { createdAt: "desc" },
      select: { id: true, prompt: true, model: true, selected: true, assetId: true, createdAt: true },
    }),
    prisma.actionReceipt.findMany({
      where: { workspaceId, workflowRunId: runId },
      orderBy: { executedAt: "desc" },
      select: { receiptId: true, connectorId: true, outcome: true, executedAt: true, failureReason: true, traceId: true },
    }),
    prisma.performanceSnapshot.findMany({
      where: { workspaceId, workflowRunId: runId },
      orderBy: { snapshotAt: "desc" },
      select: { platform: true, interval: true, snapshotAt: true, views: true, engagement: true, conversions: true },
    }),
  ]);

  // 分镜候选 + 选片（按 scriptId）
  const candidates = scriptRow
    ? await prisma.shotCandidate.findMany({
        where: { workspaceId, scriptId: scriptRow.id },
        select: { id: true, shotId: true, provider: true, cost: true },
      })
    : [];
  const selections = scriptRow
    ? await prisma.shotSelection.findMany({
        where: { workspaceId, scriptId: scriptRow.id },
        select: { shotId: true, selectedCandidateId: true },
      })
    : [];
  const cost = candidates.reduce((sum, c) => sum + c.cost, 0);

  // 选片映射：候选 id → provider（ShotSelection.selectedCandidateId 精确回查）
  const providerByCandId = new Map(candidates.map((c) => [c.id, c.provider]));
  const selectedProviderByShot = new Map<string, string | null>();
  for (const sel of selections) {
    selectedProviderByShot.set(sel.shotId, providerByCandId.get(sel.selectedCandidateId) ?? null);
  }

  const shots: FactoryProjectDetailShot[] = scriptRow
    ? (Array.isArray(scriptRow.storyboard) ? (scriptRow.storyboard as unknown[]) : [])
        .map((raw, idx) => {
          const sh = (raw ?? {}) as StoryboardShotFull;
          const shotId = typeof sh.shotId === "string" ? sh.shotId : `shot-${idx + 1}`;
          return {
            shotId,
            durationSec: typeof sh.durationSec === "number" ? sh.durationSec : null,
            visualPrompt: typeof sh.visualPrompt === "string" ? sh.visualPrompt : "",
            voiceover: typeof sh.voiceover === "string" ? sh.voiceover : "",
            selectedProvider: selectedProviderByShot.get(shotId) ?? null,
          };
        })
    : [];

  // 成片 variants → CDN url（复用 assets-service 同一口径）
  const masterRow = masters[0] ?? null;
  const variants: FactoryProjectDetailVariant[] = masterRow && Array.isArray(masterRow.variants)
    ? (masterRow.variants as unknown[])
        .map((v) => {
          const ratio = (v as { ratio?: unknown } | null)?.ratio;
          const assetId = (v as { assetId?: unknown } | null)?.assetId;
          if (typeof ratio !== "string") return null;
          return { ratio, url: assetUrl(typeof assetId === "string" ? assetId : null, "video") };
        })
        .filter((v): v is FactoryProjectDetailVariant => v !== null)
    : [];

  // 封面（成片关联）
  const covers = masterRow
    ? await prisma.coverImage.findMany({
        where: { workspaceId, masterVideoId: masterRow.id },
        orderBy: { candidateIndex: "asc" },
        select: { id: true, selected: true, assetId: true },
      })
    : [];

  // 轮次存在性校验：任一领域表有记录即存在
  if (!scriptRow && masters.length === 0 && images.length === 0 && receipts.length === 0 && snapshots.length === 0) {
    return null;
  }

  // run 元信息推断（无 WorkflowRun 行）：createdAt 取最早记录；状态按回执/快照推断
  const createdAtCandidates = [
    scriptRow?.createdAt,
    masters[0]?.createdAt,
    images[images.length - 1]?.createdAt,
    receipts[receipts.length - 1]?.executedAt,
  ].filter((d): d is Date => !!d);
  const createdAt = createdAtCandidates.length
    ? new Date(Math.min(...createdAtCandidates.map((d) => d.getTime())))
    : new Date();
  const hasPublish = receipts.some((r) => r.connectorId.startsWith("social.publish.") && r.outcome === "success");
  const failedReceipt = receipts.find((r) => r.outcome === "failure");
  const runStatus = failedReceipt
    ? "failed"
    : hasPublish && snapshots.length > 0
      ? "completed"
      : "running";

  return {
    run: {
      runId,
      status: runStatus,
      errorMessage: failedReceipt?.failureReason ?? null,
      createdAt: createdAt.toISOString(),
    },
    script: scriptRow
      ? {
          id: scriptRow.id,
          cta: scriptRow.cta,
          createdAt: scriptRow.createdAt.toISOString(),
          shots,
        }
      : null,
    master: masterRow
      ? {
          id: masterRow.id,
          durationSec: masterRow.durationSec,
          variants,
          createdAt: masterRow.createdAt.toISOString(),
        }
      : null,
    covers: covers.map((c) => ({ id: c.id, selected: c.selected, url: assetUrl(c.assetId, "image") })),
    images: images.map((i) => ({
      id: i.id,
      prompt: i.prompt,
      model: i.model,
      selected: i.selected,
      url: assetUrl(i.assetId, "image"),
      createdAt: i.createdAt.toISOString(),
    })),
    receipts: receipts.map((r) => ({
      receiptId: r.receiptId,
      connectorId: r.connectorId,
      outcome: r.outcome,
      executedAt: r.executedAt.toISOString(),
      failureReason: r.failureReason,
      traceId: r.traceId,
    })),
    snapshots: snapshots.map((s) => ({
      platform: s.platform,
      interval: s.interval,
      snapshotAt: s.snapshotAt.toISOString(),
      views: s.views,
      engagement: s.engagement,
      conversions: s.conversions,
    })),
    cost,
  };
}
