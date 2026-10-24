/**
 * KnowledgeDomain Service —— 企业知识本体（P4：层级知识域 taxonomy）
 *
 * - workspace 级知识域树（key 被 KnowledgeAsset.businessDomain 引用）；
 * - 默认域懒播种：workspace 首次访问且无域时幂等注入 9 个外贸企业默认域（写审计）；
 * - 软治理：弃用（status=deprecated）不物理删除（§3.5）；
 * - keywords 驱动确定性自动归类（matchDomain，零 LLM）。
 */
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { createAuditEntry } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"

export interface KnowledgeDomainView {
  domainId: string
  key: string
  label: string
  labelEn: string | null
  labelHk: string | null
  description: string | null
  parentKey: string | null
  keywords: string[]
  sortOrder: number
  status: string
}

/** 默认域种子（外贸企业通用知识域；key 与资产 businessDomain 引用对齐）。 */
const DEFAULT_DOMAINS: Array<Omit<KnowledgeDomainView, "domainId" | "status">> = [
  { key: "general", label: "综合", labelEn: "General", labelHk: "綜合", description: "未归类通用知识", parentKey: null, keywords: [], sortOrder: 0 },
  { key: "contract", label: "合同", labelEn: "Contract", labelHk: "合同", description: "销售合同、采购合同、框架协议", parentKey: null, keywords: ["合同", "协议", "contract", "签约", "条款"], sortOrder: 1 },
  { key: "meeting_minutes", label: "会议纪要", labelEn: "Meeting Minutes", labelHk: "會議紀要", description: "会议记录、洽谈纪要、决议", parentKey: null, keywords: ["会议", "纪要", "meeting", "洽谈", "决议"], sortOrder: 2 },
  { key: "working_paper", label: "底稿", labelEn: "Working Paper", labelHk: "底稿", description: "业务底稿、核算底稿、单证底稿", parentKey: null, keywords: ["底稿", "工作稿", "核算", "working paper"], sortOrder: 3 },
  { key: "customer", label: "客户", labelEn: "Customer", labelHk: "客戶", description: "客户画像、往来记录、背调", parentKey: null, keywords: ["客户", "买家", "customer", "buyer"], sortOrder: 4 },
  { key: "product", label: "产品", labelEn: "Product", labelHk: "產品", description: "产品目录、规格、认证", parentKey: null, keywords: ["产品", "规格", "product", "catalog"], sortOrder: 5 },
  { key: "quotation", label: "报价", labelEn: "Quotation", labelHk: "報價", description: "报价单、成本核算、价格条款", parentKey: null, keywords: ["报价", "价格", "quotation", "quote", "成本"], sortOrder: 6 },
  { key: "logistics", label: "物流单证", labelEn: "Logistics", labelHk: "物流單證", description: "提单、报关、产地证、货运", parentKey: null, keywords: ["提单", "报关", "物流", "logistics", "shipping", "产地证"], sortOrder: 7 },
  { key: "compliance", label: "合规", labelEn: "Compliance", labelHk: "合規", description: "认证、法规、退赔政策", parentKey: null, keywords: ["合规", "认证", "法规", "compliance", "ce", "fda"], sortOrder: 8 },
]

function toView(row: {
  domainId: string
  key: string
  label: string
  labelEn: string | null
  labelHk: string | null
  description: string | null
  parentKey: string | null
  keywords: unknown
  sortOrder: number
  status: string
}): KnowledgeDomainView {
  return {
    domainId: row.domainId,
    key: row.key,
    label: row.label,
    labelEn: row.labelEn,
    labelHk: row.labelHk,
    description: row.description,
    parentKey: row.parentKey,
    keywords: Array.isArray(row.keywords) ? (row.keywords as string[]) : [],
    sortOrder: row.sortOrder,
    status: row.status,
  }
}

/** workspace 默认域懒播种（幂等：仅当该 workspace 无任何域时注入；并发由唯一键兜底）。 */
async function ensureSeeded(workspaceId: string, actor: string): Promise<void> {
  const existing = await prisma.knowledgeDomain.count({ where: { workspaceId } })
  if (existing > 0) return
  try {
    await prisma.knowledgeDomain.createMany({
      data: DEFAULT_DOMAINS.map((d) => ({
        domainId: `kd-${randomUUID()}`,
        workspaceId,
        key: d.key,
        label: d.label,
        labelEn: d.labelEn,
        labelHk: d.labelHk,
        description: d.description,
        parentKey: d.parentKey,
        keywords: d.keywords,
        sortOrder: d.sortOrder,
        status: "active",
      })),
      skipDuplicates: true,
    })
    await createAuditEntry({
      actor,
      action: AuditAction.KNOWLEDGE_DOMAIN_SEED,
      targetType: "knowledge_domain",
      targetId: workspaceId,
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "system",
      workspaceId,
      detail: `知识域默认种子注入（${DEFAULT_DOMAINS.length} 个域）`,
      contextSnapshot: { keys: DEFAULT_DOMAINS.map((d) => d.key) },
    })
  } catch (err) {
    logger.warn("[knowledge-domain] 默认域播种失败（下次访问重试）", {
      workspaceId,
      reason: err instanceof Error ? err.message : "未知错误",
    })
  }
}

export async function listDomains(
  workspaceId: string,
  actor: string,
  opts?: { includeDeprecated?: boolean },
): Promise<KnowledgeDomainView[]> {
  await ensureSeeded(workspaceId, actor)
  const rows = await prisma.knowledgeDomain.findMany({
    where: { workspaceId, ...(opts?.includeDeprecated ? {} : { status: "active" }) },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  })
  return rows.map(toView)
}

export interface CreateDomainInput {
  key: string
  label: string
  labelEn?: string
  labelHk?: string
  description?: string
  parentKey?: string
  keywords?: string[]
  sortOrder?: number
}

export async function createDomain(
  workspaceId: string,
  input: CreateDomainInput,
  actor: string,
): Promise<KnowledgeDomainView> {
  const key = input.key.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 64)
  if (!key) throw new Error("域 key 非法（仅允许小写英数、连字符、下划线）")
  if (!input.label.trim()) throw new Error("域显示名不能为空")
  const dup = await prisma.knowledgeDomain.findFirst({ where: { workspaceId, key } })
  if (dup) throw new Error(`域 key 已存在: ${key}`)

  const row = await prisma.knowledgeDomain.create({
    data: {
      domainId: `kd-${randomUUID()}`,
      workspaceId,
      key,
      label: input.label.trim().slice(0, 64),
      labelEn: input.labelEn?.trim() || null,
      labelHk: input.labelHk?.trim() || null,
      description: input.description?.trim() || null,
      parentKey: input.parentKey?.trim() || null,
      keywords: input.keywords ?? [],
      sortOrder: input.sortOrder ?? 100,
      status: "active",
    },
  })
  await createAuditEntry({
    actor,
    action: AuditAction.KNOWLEDGE_DOMAIN_CREATE,
    targetType: "knowledge_domain",
    targetId: row.domainId,
    riskLevel: "low",
    automationLevel: "L2",
    triggeredBy: "user",
    workspaceId,
    detail: `新建知识域: ${row.label}（${row.key}）`,
    contextSnapshot: { key: row.key, parentKey: row.parentKey },
  })
  return toView(row)
}

/** 弃用域（软治理）；资产侧 businessDomain 字符串保留（历史可检索），新建引用被 UI 阻断。 */
export async function deprecateDomain(
  workspaceId: string,
  domainId: string,
  actor: string,
): Promise<KnowledgeDomainView> {
  const row = await prisma.knowledgeDomain.findFirst({ where: { domainId, workspaceId } })
  if (!row) throw new Error("知识域不存在")
  if (row.key === "general") throw new Error("保留域 general 不可弃用")
  const updated = await prisma.knowledgeDomain.update({
    where: { id: row.id },
    data: { status: "deprecated" },
  })
  await createAuditEntry({
    actor,
    action: AuditAction.KNOWLEDGE_DOMAIN_DEPRECATE,
    targetType: "knowledge_domain",
    targetId: domainId,
    riskLevel: "medium",
    automationLevel: "L2",
    triggeredBy: "user",
    workspaceId,
    detail: `弃用知识域: ${row.label}（${row.key}）`,
    contextSnapshot: { key: row.key },
  })
  return toView(updated)
}

/**
 * 关键词自动归类（确定性，零 LLM）：按 keywords 命中数取最高分域；无命中返回 general。
 * 用于上传表单预选与后续自动归档管线。
 */
export async function matchDomain(workspaceId: string, text: string): Promise<string> {
  const domains = await listDomains(workspaceId, "system")
  const lower = text.toLowerCase()
  let best = { key: "general", score: 0 }
  for (const d of domains) {
    let score = 0
    for (const kw of d.keywords) {
      if (lower.includes(kw.toLowerCase())) score += 1
    }
    if (score > best.score) best = { key: d.key, score }
  }
  return best.key
}
