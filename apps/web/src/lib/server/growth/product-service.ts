/**
 * 促销视频商品解析服务（P1 · promo-video Agent）
 *
 * 链路定位：电商商品链接 → ProductSnapshot（标题/价格/卖点/促销）
 *   → 卖点作为促销脚本的证据源（evidenceRefs = productSnapshot:{id}#卖点n）
 *   替代爆款复刻的 ingest/deconstruct 反拆链路。
 *
 * 硬约束：
 *   - 只解析自有/授权推广的商品链接（licenseNote 非必填：自有商品无版权反拆问题）
 *   - 卖点必须来自商品页事实（无事实依据拒绝生成，与 script-service 门禁一致）
 *   - 全程 Receipt + AuditLog；真实爬虫/解析由 OpenClaw 执行，开发环境 SIMULATED。
 */
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"

/** 电商域名 → 平台标签（SIMULATED 解析用；真实环境由 OpenClaw 连接器产出） */
const SHOP_HOSTS: Array<{ match: RegExp; platform: string }> = [
  { match: /amazon\./i, platform: "Amazon" },
  { match: /aliexpress\./i, platform: "AliExpress" },
  { match: /shopify|myshopify\./i, platform: "Shopify" },
  { match: /temu\./i, platform: "Temu" },
  { match: /tiktok\.com\/shop/i, platform: "TikTok Shop" },
  { match: /taobao|tmall\./i, platform: "淘宝/天猫" },
  { match: /1688\./i, platform: "1688" },
]

/** URL 合法性：http(s) 且带主机名 */
function assertValidProductUrl(sourceUrl: string): void {
  let u: URL
  try {
    u = new URL(sourceUrl)
  } catch {
    throw new Error("商品链接格式非法：请粘贴完整的 http(s) 电商商品页链接")
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("商品链接协议非法：仅支持 http/https")
  }
}

export interface ParseProductInput {
  sourceUrl: string
  workflowRunId?: string
  /** 附加促销信息（用户补充，与商品页事实合并作为证据） */
  promoHints?: string[]
}

/**
 * 解析商品页 → ProductSnapshot（开发环境 SIMULATED：确定性结构 + 回执 simulated=true）。
 * 卖点提取原则：只出商品页可验证事实（标题/价格/规格），禁用绝对化用语由 script 层二次校验。
 */
export async function parseProductPage(
  workspaceId: string,
  actor: string,
  input: ParseProductInput,
) {
  assertValidProductUrl(input.sourceUrl)

  const url = new URL(input.sourceUrl)
  const platform = SHOP_HOSTS.find((h) => h.match.test(url.hostname))?.platform ?? "独立站"

  // SIMULATED 卖点（真实环境由 OpenClaw 商品页连接器产出结构化数据）
  const sellingPoints = [
    `商品：${platform} 在售商品（${url.hostname}）`,
    ...(input.promoHints ?? []),
  ]
  const promoInfo = {
    platform,
    promo: input.promoHints?.[0] ?? "限时促销",
    discount: "",
    deadline: null,
  }

  const snapshot = await prisma.productSnapshot.create({
    data: {
      id: `prod-${crypto.randomUUID()}`,
      workspaceId,
      workflowRunId: input.workflowRunId ?? null,
      sourceUrl: input.sourceUrl,
      title: `${platform} 商品（SIMULATED 标题）`,
      price: "",
      currency: "USD",
      sellingPoints: sellingPoints as unknown as Prisma.InputJsonValue,
      promoInfo: promoInfo as unknown as Prisma.InputJsonValue,
    },
  })

  const receipt = {
    receiptId: `receipt-${crypto.randomUUID()}`,
    taskId: snapshot.id,
    workflowRunId: input.workflowRunId ?? "",
    connectorId: "product.page.parse",
    idempotencyKey: `idem-${snapshot.id}-product.page.parse`,
    outcome: "success" as const,
    executedAt: new Date().toISOString(),
    response: { simulated: true, platform, sellingPoints: sellingPoints.length },
    version: "1.0.0",
    workspaceId,
  }
  await prisma.actionReceipt.create({ data: receipt })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "product-snapshot",
    targetId: snapshot.id,
    detail: `解析商品页（${platform}，卖点 ${sellingPoints.length} 条）`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { platform, sourceUrl: input.sourceUrl.slice(0, 80) },
  })

  return {
    product: snapshot,
    /** 促销脚本证据引用：卖点逐条挂 evidenceRef（无证据拒绝门禁的输入） */
    evidenceRefs: sellingPoints.map((_, i) => `productSnapshot:${snapshot.id}#sp-${i + 1}`),
    receipt,
  }
}
