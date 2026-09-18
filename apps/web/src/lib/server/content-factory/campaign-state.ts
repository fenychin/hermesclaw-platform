import { AppException } from "@/lib/server/exceptions"

/**
 * Campaign 9 态状态机（Prompt 3 / M2-B，注入条 1）
 *
 * 线性主链：DRAFT -> PLANNED -> IN_PRODUCTION -> REVIEW -> READY_TO_PUBLISH
 *   -> PUBLISHED -> MEASURING -> REVIEWED -> ARCHIVED
 *
 * 规则：
 * - 服务层 assertTransition 是唯一写入口（R1：前端只读状态，不允许提交状态字段）
 * - 非法跳转（含自环）一律 400 + 审计（验收增补：9×9 非法对全 400+审计）
 * - 状态派生的服务端计算（RUNNING GenerationJob -> IN_PRODUCTION）留 P5，
 *   M2-B 由显式 transition 驱动
 */
export const CAMPAIGN_STATUSES = [
  "DRAFT",
  "PLANNED",
  "IN_PRODUCTION",
  "REVIEW",
  "READY_TO_PUBLISH",
  "PUBLISHED",
  "MEASURING",
  "REVIEWED",
  "ARCHIVED",
] as const

export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number]

/** 合法流转表：严格线性主链，每态仅可前进一格；ARCHIVED 为终态 */
export const ALLOWED_TRANSITIONS: Readonly<
  Record<CampaignStatus, readonly CampaignStatus[]>
> = {
  DRAFT: ["PLANNED"],
  PLANNED: ["IN_PRODUCTION"],
  IN_PRODUCTION: ["REVIEW"],
  REVIEW: ["READY_TO_PUBLISH"],
  READY_TO_PUBLISH: ["PUBLISHED"],
  PUBLISHED: ["MEASURING"],
  MEASURING: ["REVIEWED"],
  REVIEWED: ["ARCHIVED"],
  ARCHIVED: [],
}

export function isTransitionAllowed(from: string, to: string): boolean {
  const next = ALLOWED_TRANSITIONS[from as CampaignStatus]
  return Array.isArray(next) && next.includes(to as CampaignStatus)
}

/**
 * 非法跳转抛 CAMPAIGN_INVALID_TRANSITION（400），details 携带 from/to 供审计与前端定位
 */
export function assertTransition(from: string, to: string): void {
  if (!isTransitionAllowed(from, to)) {
    throw new AppException(
      "CAMPAIGN_INVALID_TRANSITION",
      `Campaign 状态非法跳转：${from} -> ${to}`,
      400,
      { from, to },
    )
  }
}
