/**
 * 邀约用户总览聚合服务（2026-10-25）
 *
 * 跨全部 InviteCampaign（含已归档）平铺受邀账号视图：
 *   InviteToken（受邀邮箱/状态）→ TesterWorkspaceBinding + User（注册账号）
 *   → WaitlistEntry（候补申请来源）
 *
 * 用途：管理员「受邀用户总览」页做总计分析（阶段三，修复"看不到之前邀约的用户账号"）。
 *
 * 三域归属：Hermes / Governance
 *
 * PII 约定（P3-S1 延续）：默认只产出 maskedEmail；明文 email 仅在调用方
 * 显式 revealEmail=true 且已落治理读审计（governance.read.*）后返回，
 * CSV 导出同理。聚合查询不落明文 email 到任何日志。
 */

import { prisma } from "@/lib/prisma";

/** P3-S1：email 掩码显示（与 invite-campaigns/route.ts 同规则） */
export function maskEmailForDisplay(_fingerprint: string, email: string): string {
  const at = email.indexOf("@")
  if (at <= 0) return "***"
  const local = email.slice(0, at)
  const domain = email.slice(at)
  const head = local.slice(0, 2)
  return `${head}***${domain}`
}

export interface InviteUserOverviewRow {
  tokenId: string;
  campaignId: string;
  campaignName: string;
  campaignStatus: string;
  campaignArchived: boolean;
  /** P3-S1：默认掩码；仅 revealEmail=true 时由 API 层替换为明文 */
  maskedEmail: string;
  email?: string;
  emailFingerprint: string;
  tokenStatus: string;
  issuedAt: string;
  tokenExpiresAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  bindingId: string | null;
  bindingStatus: string | null;
  boundAt: string | null;
  userId: string | null;
  userStatus: string | null;
  userCreatedAt: string | null;
  waitlistSource: string | null;
  waitlistCompany: string | null;
}

export interface InviteUsersOverviewSummary {
  total: number;
  byTokenStatus: Record<string, number>;
  registeredAccounts: number;
  boundActive: number;
  boundRevoked: number;
}

export interface InviteUsersOverviewResult {
  rows: InviteUserOverviewRow[];
  summary: InviteUsersOverviewSummary;
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

function toIso(d: Date | null): string | null {
  return d ? d.toISOString() : null
}

export async function getInviteUsersOverview(args: {
  campaignId?: string;
  tokenStatus?: string;
  page: number;
  pageSize: number;
  revealEmail: boolean;
}): Promise<InviteUsersOverviewResult> {
  const { campaignId, tokenStatus, page, pageSize, revealEmail } = args

  const tokenWhere = {
    ...(campaignId ? { campaignId } : {}),
    ...(tokenStatus ? { status: tokenStatus } : {}),
  }

  // groupBy 不能进 $transaction 数组：数组形态会丢失 by 字段的上下文类型推断
  // （by: ["status"] 被拓宽为 string[] 导致 Prisma 7 重载不匹配），直调保持字面量推断
  const statusGroups = await prisma.inviteToken.groupBy({
    by: ["status"],
    _count: { _all: true },
    where: tokenWhere,
  })

  const [total, bindingRows, redeemedUserRows, tokens] = await prisma.$transaction([
    prisma.inviteToken.count({ where: tokenWhere }),
    // 绑定统计按 campaign 全量范围聚合（与分页无关），保证 summary 在任意分页下口径一致
    prisma.testerWorkspaceBinding.findMany({
      where: campaignId ? { campaignId } : {},
      select: { userId: true, status: true },
    }),
    // 兼容治理闭环（v3.00.23）前的历史数据：已兑换 token 记有 redeemedByUserId
    // 但可能不存在 TesterWorkspaceBinding 行（如生产环境 2026-08~10 的兑换）
    prisma.inviteToken.findMany({
      where: { ...tokenWhere, redeemedByUserId: { not: null } },
      select: { redeemedByUserId: true },
    }),
    prisma.inviteToken.findMany({
      where: tokenWhere,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        tokenId: true,
        email: true,
        emailFingerprint: true,
        status: true,
        expiresAt: true,
        createdAt: true,
        redeemedAt: true,
        redeemedByUserId: true,
        revokedAt: true,
        revokedReason: true,
        campaign: {
          select: { campaignId: true, name: true, status: true, archivedAt: true },
        },
        bindings: {
          select: { bindingId: true, status: true, userId: true, boundAt: true },
          orderBy: { boundAt: "desc" },
          take: 1,
        },
      },
    }),
  ])

  // 批量补齐注册账号信息（Binding 与 User 无外键关系，按 userId 二次查询；
  // 历史兑换用户经 token.redeemedByUserId 关联）
  const userIds = [
    ...new Set([
      ...bindingRows.map((b) => b.userId),
      ...redeemedUserRows.map((t) => t.redeemedByUserId!),
      ...tokens.map((t) => t.bindings[0]?.userId ?? t.redeemedByUserId).filter(Boolean),
    ]),
  ] as string[]
  const users = userIds.length
    ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, status: true, createdAt: true },
      })
    : []
  const userMap = new Map(users.map((u) => [u.id, u]))

  // 批量补齐候补申请来源（WaitlistEntry 与 InviteToken 仅能按 emailFingerprint 关联）
  const fingerprints = [...new Set(tokens.map((t) => t.emailFingerprint))]
  const waitlistEntries = fingerprints.length
    ? await prisma.waitlistEntry.findMany({
        where: { emailFingerprint: { in: fingerprints } },
        select: { emailFingerprint: true, source: true, company: true, status: true },
        orderBy: { appliedAt: "asc" },
      })
    : []
  // 同一邮箱可能存在多条候补记录（跨 workspace），取最早一条作为来源
  const waitlistMap = new Map<string, { source: string; company: string | null }>()
  for (const w of waitlistEntries) {
    if (!waitlistMap.has(w.emailFingerprint)) {
      waitlistMap.set(w.emailFingerprint, { source: w.source, company: w.company })
    }
  }

  const rows: InviteUserOverviewRow[] = tokens.map((t) => {
    const binding = t.bindings[0] ?? null
    const linkedUserId = binding?.userId ?? t.redeemedByUserId ?? null
    const user = linkedUserId ? userMap.get(linkedUserId) : undefined
    const waitlist = waitlistMap.get(t.emailFingerprint)
    return {
      tokenId: t.tokenId,
      campaignId: t.campaign.campaignId,
      campaignName: t.campaign.name,
      campaignStatus: t.campaign.status,
      campaignArchived: t.campaign.archivedAt !== null,
      maskedEmail: maskEmailForDisplay(t.emailFingerprint, t.email),
      ...(revealEmail ? { email: t.email } : {}),
      emailFingerprint: t.emailFingerprint,
      tokenStatus: t.status,
      issuedAt: t.createdAt.toISOString(),
      tokenExpiresAt: t.expiresAt.toISOString(),
      redeemedAt: toIso(t.redeemedAt),
      revokedAt: toIso(t.revokedAt),
      revokedReason: t.revokedReason,
      bindingId: binding?.bindingId ?? null,
      bindingStatus: binding?.status ?? null,
      boundAt: toIso(binding?.boundAt ?? null),
      userId: linkedUserId,
      userStatus: user?.status ?? null,
      userCreatedAt: toIso(user?.createdAt ?? null),
      waitlistSource: waitlist?.source ?? null,
      waitlistCompany: waitlist?.company ?? null,
    }
  })

  const byTokenStatus: Record<string, number> = {}
  for (const g of statusGroups) {
    byTokenStatus[g.status] = g._count._all
  }
  const boundByStatus = new Map<string, number>()
  for (const b of bindingRows) {
    boundByStatus.set(b.status, (boundByStatus.get(b.status) ?? 0) + 1)
  }
  // 已注册账户 = 绑定用户 ∪ 历史兑换用户（去重）
  const registeredUserIds = new Set<string>([
    ...bindingRows.map((b) => b.userId),
    ...redeemedUserRows.map((t) => t.redeemedByUserId!),
  ])
  const summary: InviteUsersOverviewSummary = {
    total,
    byTokenStatus,
    registeredAccounts: registeredUserIds.size,
    boundActive: boundByStatus.get("ACTIVE") ?? 0,
    boundRevoked: boundByStatus.get("REVOKED") ?? 0,
  }

  return {
    rows,
    summary,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  }
}

const CSV_COLUMNS: Array<{ key: keyof InviteUserOverviewRow; header: string }> = [
  { key: "campaignName", header: "邀约活动" },
  { key: "campaignStatus", header: "活动状态" },
  { key: "campaignArchived", header: "已归档" },
  { key: "email", header: "受邀邮箱" },
  { key: "tokenStatus", header: "凭证状态" },
  { key: "issuedAt", header: "签发时间" },
  { key: "tokenExpiresAt", header: "凭证过期时间" },
  { key: "redeemedAt", header: "激活时间" },
  { key: "revokedAt", header: "撤销时间" },
  { key: "revokedReason", header: "撤销原因" },
  { key: "bindingId", header: "绑定ID" },
  { key: "bindingStatus", header: "绑定状态" },
  { key: "boundAt", header: "绑定时间" },
  { key: "userId", header: "账号ID" },
  { key: "userStatus", header: "账号状态" },
  { key: "userCreatedAt", header: "注册时间" },
  { key: "waitlistSource", header: "申请来源" },
  { key: "waitlistCompany", header: "公司" },
  { key: "emailFingerprint", header: "邮箱指纹" },
]

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return ""
  const s = String(value)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

/** 导出 CSV（含 BOM，Excel 中文兼容）；revealEmail=false 时邮箱列回退输出掩码 */
export function buildInviteUsersCsv(rows: InviteUserOverviewRow[]): string {
  const header = CSV_COLUMNS.map((c) => csvEscape(c.header)).join(",")
  const lines = rows.map((row) =>
    CSV_COLUMNS.map((c) =>
      csvEscape(c.key === "email" ? row.email ?? row.maskedEmail : row[c.key]),
    ).join(","),
  )
  return "\uFEFF" + [header, ...lines].join("\r\n")
}
