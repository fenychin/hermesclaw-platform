/**
 * ExternalSearchPolicy — 外部搜索引擎外发治理（G5 租户开关）
 *
 * 读取 WorkspaceSettings：
 *   - externalSearchProvider:                   外部搜索外发开关（TinyFish/Tavily/Exa）
 *   - externalSearchClassificationCeiling:      外发分级阈值（PUBLIC/INTERNAL/CONFIDENTIAL/RESTRICTED）
 *
 * 语义（对齐 G1 数据分级门槛）：
 *   - enabled=false → 禁止一切第三方搜索 API 外发，仅本地免费引擎（multiSearch curl + DDG）
 *   - enabled=true  → 按 classificationCeiling 放行：仅允许敏感度不高于阈值的外发查询
 *     默认：全开 + PUBLIC（仅 PUBLIC 级查询可外发）
 *
 * 失败语义：读库失败按「默认全开 + PUBLIC」Fail Open（对齐用户确定的默认策略），但记 warn。
 * （RESTRICTED 命中的硬阻断仍由 G2 outbound-query-sanitizer 独立保证，不依赖本策略读取。）
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import type { OutboundClassification } from "./outbound-query-sanitizer"

export interface ExternalSearchPolicy {
  enabled: boolean
  classificationCeiling: OutboundClassification
}

export const DEFAULT_EXTERNAL_SEARCH_POLICY: ExternalSearchPolicy = {
  enabled: true,
  classificationCeiling: "PUBLIC",
}

/** 敏感度分值（越高越敏感，允许外发的阈值越低越严） */
const CLASSIFICATION_SENSITIVITY: Record<OutboundClassification, number> = {
  RESTRICTED: 3,
  CONFIDENTIAL: 2,
  INTERNAL: 1,
  PUBLIC: 0,
}

export function isClassificationAllowed(
  classification: OutboundClassification,
  ceiling: OutboundClassification,
): boolean {
  return CLASSIFICATION_SENSITIVITY[classification] <= CLASSIFICATION_SENSITIVITY[ceiling]
}

/**
 * 解析指定工作空间的外部搜索外发策略。
 * 未传 workspaceId / 无设置行 / 读库失败 → 一律回退默认「全开 + PUBLIC」。
 */
export async function resolveExternalSearchPolicy(
  workspaceId?: string,
): Promise<ExternalSearchPolicy> {
  if (!workspaceId) return { ...DEFAULT_EXTERNAL_SEARCH_POLICY }
  try {
    const row = await prisma.workspaceSettings.findUnique({
      where: { workspaceId },
      select: {
        externalSearchProvider: true,
        externalSearchClassificationCeiling: true,
      },
    })
    if (!row) return { ...DEFAULT_EXTERNAL_SEARCH_POLICY }
    const ceiling = row.externalSearchClassificationCeiling as OutboundClassification
    return {
      enabled: row.externalSearchProvider,
      classificationCeiling: ceiling in CLASSIFICATION_SENSITIVITY
        ? ceiling
        : DEFAULT_EXTERNAL_SEARCH_POLICY.classificationCeiling,
    }
  } catch (err) {
    logger.warn("[ExternalSearchPolicy] 策略读取失败，按默认全开+PUBLIC 处理", {
      workspaceId,
      error: err instanceof Error ? err.message : String(err),
    })
    return { ...DEFAULT_EXTERNAL_SEARCH_POLICY }
  }
}