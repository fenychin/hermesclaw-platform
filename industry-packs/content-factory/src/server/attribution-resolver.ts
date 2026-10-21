/**
 * 归因快照解析器（M5 / Prompt 7 · 注入 3：版本快照链完整性断言先行）
 *
 * 沿 PublishTask 软引用链解析归因维度（模板/创意角度/Hook/渠道/语言/素材版本，
 * 正文第 4 条对比六维）：
 *   PublishTask → VideoScript（scriptId）
 *              → CreativeBrief（script.briefId：creativeAngle / hook / templateVersion）
 *              → CreativeTemplate 版本（brief.templateId → 权威源 template.version）
 *              → Asset 版本（coverAssetId + contentAssetIds → Asset.version）
 *
 * - 每环 resolved/missing 记入 links[]：链断不阻断指标导入（数据仍可回流），
 *   但断环可视化、可断言（验收增补 2：版本快照链完整性 e2e 断言）。
 * - 快照在导入时刻冻结（PerformanceMetric.attribution，写后禁 update）：
 *   后续 Brief/模板/素材演进不影响历史指标归因。
 * - 本模块是 M5 "先断言这条链完整再写计算逻辑" 的技术锚点：
 *   experiment/analytics 的维度分组均以 attribution 快照为唯一数据源。
 */
import { prisma } from "./host"
import { AppException } from "./shared/exceptions"

export const ATTRIBUTION_DIMENSIONS = [
  "template",
  "creativeAngle",
  "hook",
  "channel",
  "locale",
  "assetVersion",
] as const

export type AttributionDimension = (typeof ATTRIBUTION_DIMENSIONS)[number]

export interface AttributionLink {
  link: "publish-task→script" | "script→brief" | "brief→template" | "task→assets"
  from: string
  to: string | null
  resolved: boolean
  detail: string
}

export interface AttributionAsset {
  assetId: string
  role: "cover" | "content"
  version: number | null
}

export interface PublishAttributionSnapshot {
  publishTaskId: string
  campaignId: string | null
  scriptId: string | null
  briefId: string | null
  templateId: string | null
  templateVersion: number | null
  creativeAngle: string | null
  hook: string | null
  channel: string
  locale: string
  assets: AttributionAsset[]
  links: AttributionLink[]
  resolvedAt: string
}

/** 读取 Json 列中的 string[]（容错：非法 JSON / 非 string 元素一律剔除） */
function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === "string" && item.length > 0)
}

/**
 * 解析一次发布任务的归因快照。
 * 链上任何一环缺失只影响对应维度（null + links[].resolved=false），不抛错；
 * 仅 PublishTask 本身不存在时抛 404。
 */
export async function resolveAttributionForPublishTask(
  workspaceId: string,
  publishTaskId: string,
): Promise<PublishAttributionSnapshot> {
  const task = await prisma.publishTask.findFirst({ where: { id: publishTaskId, workspaceId } })
  if (!task) {
    throw new AppException("PUBLISH_TASK_NOT_FOUND", `PublishTask 不存在或无权访问：${publishTaskId}`, 404)
  }

  const links: AttributionLink[] = []
  const contentAssetIds = readStringArray(task.contentAssetIds)

  // 环 1：publish-task → script
  const script = task.scriptId
    ? await prisma.videoScript.findFirst({ where: { id: task.scriptId, workspaceId } })
    : null
  links.push({
    link: "publish-task→script",
    from: task.id,
    to: task.scriptId ?? null,
    resolved: Boolean(script),
    detail: script ? `VideoScript 已解析（status=${script.status ?? "unknown"}）` : task.scriptId ? "scriptId 指向的 VideoScript 不存在" : "PublishTask 未关联脚本",
  })

  // 环 2：script → brief（creativeAngle / hook 唯一落点）
  const brief = script?.briefId
    ? await prisma.creativeBrief.findFirst({ where: { id: script.briefId, workspaceId } })
    : null
  links.push({
    link: "script→brief",
    from: script?.id ?? "",
    to: script?.briefId ?? null,
    resolved: Boolean(brief),
    detail: brief
      ? `CreativeBrief 已解析（angle=${brief.creativeAngle}）`
      : script?.briefId
        ? "briefId 指向的 CreativeBrief 不存在"
        : script
          ? "VideoScript 未关联 CreativeBrief"
          : "脚本缺失导致 brief 环未解析",
  })

  // 环 3：brief → template（brief.templateVersion 优先，权威源 template.version 兜底）
  let templateVersion: number | null = brief?.templateVersion ?? null
  if (brief?.templateId) {
    const template = await prisma.creativeTemplate.findFirst({ where: { id: brief.templateId, workspaceId } })
    if (templateVersion === null && template) templateVersion = template.version
    links.push({
      link: "brief→template",
      from: brief.id,
      to: brief.templateId,
      resolved: Boolean(template),
      detail: template
        ? `CreativeTemplate 已解析（v${templateVersion}）`
        : "templateId 指向的 CreativeTemplate 不存在",
    })
  } else {
    links.push({
      link: "brief→template",
      from: brief?.id ?? "",
      to: brief?.templateId ?? null,
      resolved: false,
      detail: brief ? "CreativeBrief 未关联模板" : "brief 缺失导致 template 环未解析",
    })
  }

  // 环 4：task → assets（coverAssetId + contentAssetIds → Asset.version）
  const allAssetIds = [...new Set([...(task.coverAssetId ? [task.coverAssetId] : []), ...contentAssetIds])]
  const assetRows: Array<{ id: string; version: number }> = allAssetIds.length
    ? ((await prisma.asset.findMany({
        where: { id: { in: allAssetIds }, workspaceId },
      })) as Array<{ id: string; version: number }>)
    : []
  const assetById = new Map(assetRows.map((row) => [row.id, row]))
  const assets: AttributionAsset[] = [
    ...(task.coverAssetId
      ? [{ assetId: task.coverAssetId, role: "cover" as const, version: assetById.get(task.coverAssetId)?.version ?? null }]
      : []),
    ...contentAssetIds.map((assetId) => ({
      assetId,
      role: "content" as const,
      version: assetById.get(assetId)?.version ?? null,
    })),
  ]
  const missingAssets = allAssetIds.filter((assetId) => !assetById.has(assetId))
  links.push({
    link: "task→assets",
    from: task.id,
    to: allAssetIds.length ? allAssetIds.join(",") : null,
    resolved: allAssetIds.length > 0 && missingAssets.length === 0,
    detail:
      allAssetIds.length === 0
        ? "PublishTask 未关联素材"
        : missingAssets.length === 0
          ? `全部 ${allAssetIds.length} 个素材已解析（含版本）`
          : `素材缺失：${missingAssets.join(",")}`,
  })

  return {
    publishTaskId: task.id,
    campaignId: task.campaignId,
    scriptId: task.scriptId,
    briefId: brief?.id ?? null,
    templateId: brief?.templateId ?? null,
    templateVersion,
    creativeAngle: brief?.creativeAngle ?? null,
    hook: brief?.hook ?? null,
    channel: task.channel,
    locale: task.locale,
    assets,
    links,
    resolvedAt: new Date().toISOString(),
  }
}

/**
 * 链完整性断言（注入 3）：核心归因环（script → brief → template）全部 resolved，
 * 且至少一个素材环 resolved。experiment 维度分组依赖的维度缺失时由调用方决定降级。
 */
export function isAttributionChainComplete(attribution: PublishAttributionSnapshot): boolean {
  const byLink = new Map(attribution.links.map((link) => [link.link, link]))
  return (
    Boolean(byLink.get("publish-task→script")?.resolved) &&
    Boolean(byLink.get("script→brief")?.resolved) &&
    Boolean(byLink.get("brief→template")?.resolved) &&
    Boolean(byLink.get("task→assets")?.resolved)
  )
}

/** 实验变体圈选：按归因维度取快照值（assetVersion 维度取首个内容素材版本） */
export function readAttributionDimension(
  attribution: PublishAttributionSnapshot,
  dimension: AttributionDimension,
): string | null {
  switch (dimension) {
    case "template":
      return attribution.templateId ? `${attribution.templateId}@v${attribution.templateVersion ?? "?"}` : null
    case "creativeAngle":
      return attribution.creativeAngle
    case "hook":
      return attribution.hook
    case "channel":
      return attribution.channel
    case "locale":
      return attribution.locale
    case "assetVersion": {
      const content = attribution.assets.find((asset) => asset.role === "content")
      return content ? `${content.assetId}@v${content.version ?? "?"}` : null
    }
  }
}

/**
 * 从冻结的 attribution Json（PerformanceMetric.attribution）宽容读取维度值
 * —— experiment 圈选与 analytics 六维对比共用的单一事实源。
 * 非对象/缺字段一律返回 null（冻结快照结构由导入路径保证，此处只做容错）。
 */
export function readFrozenAttributionDimension(
  attributionJson: unknown,
  dimension: AttributionDimension,
): string | null {
  if (!attributionJson || typeof attributionJson !== "object") return null
  return readAttributionDimension(attributionJson as PublishAttributionSnapshot, dimension)
}

/** 从冻结的 attribution Json 读取链完整性标记（导入路径写入的 chainComplete） */
export function isFrozenAttributionChainComplete(attributionJson: unknown): boolean {
  if (!attributionJson || typeof attributionJson !== "object") return false
  return (attributionJson as { chainComplete?: unknown }).chainComplete === true
}
