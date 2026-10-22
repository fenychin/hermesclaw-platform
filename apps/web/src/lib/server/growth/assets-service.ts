/**
 * 素材库聚合服务（v2 三入口 · /growth/assets）
 *
 * 汇聚内容工厂产出的全部素材（真实管线领域表，按 workspaceId 隔离）：
 *   - 成片（MasterVideo）：双比例 variants + 时长 + 关联轮次
 *   - 封面（CoverImage）：候选与已选封面
 *   - 分镜候选（ShotCandidate）：状态 / provider 分布 / 累计成本统计
 *
 * 列表上限 MAX_PER_SECTION=50（性能约束）。
 */
import { prisma } from "@/lib/prisma";
import { resolveAssetUrl } from "@/lib/server/growth/asset-cdn";

/** 成片单比例变体（P2-1：url 为 CDN 可播放地址，未配置时 null 占位） */
export interface FactoryMasterVariant {
  ratio: string;
  url: string | null;
}

export interface FactoryMasterAsset {
  id: string;
  workflowRunId: string | null;
  durationSec: number;
  ratios: string[];
  /** P2-1：variants 携带 CDN URL（配置即路由；未配置为空数组） */
  variants: FactoryMasterVariant[];
  createdAt: string;
}

export interface FactoryCoverAsset {
  id: string;
  masterVideoId: string;
  selected: boolean;
  /** P2-1：封面图 CDN URL（未配置 null） */
  url: string | null;
  createdAt: string;
}

export interface FactoryShotStats {
  total: number;
  generated: number;
  failed: number;
  totalCost: number;
  byProvider: Array<{ provider: string; count: number }>;
}

export interface FactoryGeneratedImageRow {
  id: string;
  workflowRunId: string | null;
  prompt: string;
  model: string;
  provider: string;
  aspectRatio: string;
  resolution: string;
  cost: number;
  selected: boolean;
  assetId?: string;
  /** P2-1：CDN URL（未配置 null，前端占位） */
  url: string | null;
  createdAt: string;
}

export interface FactoryAssetsOverview {
  stats: {
    masterCount: number;
    coverCount: number;
    selectedCoverCount: number;
    shotCandidates: number;
    /** image-gen：已入素材库的图片数 */
    selectedImages: number;
    /** image-gen：累计生成图片数（含未选） */
    generatedImages: number;
  };
  masters: FactoryMasterAsset[];
  covers: FactoryCoverAsset[];
  shots: FactoryShotStats;
  /** image-gen：已选入素材库的图片（最近 50 张） */
  images: FactoryGeneratedImageRow[];
}

const MAX_PER_SECTION = 50;

export async function listFactoryAssets(workspaceId: string): Promise<FactoryAssetsOverview> {
  const [masters, covers, shotRows, imageRows] = await Promise.all([
    prisma.masterVideo.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: MAX_PER_SECTION,
    }),
    prisma.coverImage.findMany({
      where: { workspaceId },
      orderBy: [{ selected: "desc" }, { createdAt: "desc" }],
      take: MAX_PER_SECTION,
    }),
    prisma.shotCandidate.findMany({
      where: { workspaceId },
      select: { provider: true, status: true, cost: true },
    }),
    prisma.generatedImage.findMany({
      where: { workspaceId },
      orderBy: [{ selected: "desc" }, { createdAt: "desc" }],
      take: MAX_PER_SECTION,
      select: {
        id: true, workflowRunId: true, prompt: true, model: true, provider: true,
        aspectRatio: true, resolution: true, cost: true, selected: true, assetId: true, createdAt: true,
      },
    }),
  ]);

  const byProvider = new Map<string, number>();
  let generated = 0;
  let failed = 0;
  let totalCost = 0;
  for (const row of shotRows) {
    byProvider.set(row.provider, (byProvider.get(row.provider) ?? 0) + 1);
    if (row.status === "generated") generated += 1;
    if (row.status === "failed") failed += 1;
    totalCost += row.cost;
  }

  return {
    stats: {
      masterCount: masters.length,
      coverCount: covers.length,
      selectedCoverCount: covers.filter((c) => c.selected).length,
      shotCandidates: shotRows.length,
      selectedImages: imageRows.filter((i) => i.selected).length,
      generatedImages: imageRows.length,
    },
    masters: masters.map((m) => {
      const variants = extractVariants(m.variants);
      return {
        id: m.id,
        workflowRunId: m.workflowRunId,
        durationSec: m.durationSec,
        ratios: variants.map((v) => v.ratio),
        variants,
        createdAt: m.createdAt.toISOString(),
      };
    }),
    covers: covers.map((c) => ({
      id: c.id,
      masterVideoId: c.masterVideoId,
      selected: c.selected,
      url: resolveAssetUrl(c.assetId, "image"),
      createdAt: c.createdAt.toISOString(),
    })),
    shots: {
      total: shotRows.length,
      generated,
      failed,
      totalCost,
      byProvider: Array.from(byProvider.entries())
        .map(([provider, count]) => ({ provider, count }))
        .sort((a, b) => b.count - a.count),
    },
    images: imageRows.map((i) => ({
      ...i,
      url: resolveAssetUrl(i.assetId, "image"),
      createdAt: i.createdAt.toISOString(),
    })),
  };
}

/** variants Json: [{ ratio: "9:16", assetId }, ...]（compose-service 写入口径）
 *  P2-1：读侧解析为 { ratio, url }（assetId → CDN URL，未配置 null） */
function extractVariants(variants: unknown): FactoryMasterVariant[] {
  if (!Array.isArray(variants)) return [];
  return variants
    .map((v) => {
      const ratio = (v as { ratio?: unknown } | null)?.ratio;
      const assetId = (v as { assetId?: unknown } | null)?.assetId;
      if (typeof ratio !== "string") return null;
      return { ratio, url: resolveAssetUrl(typeof assetId === "string" ? assetId : null, "video") };
    })
    .filter((v): v is FactoryMasterVariant => v !== null);
}
