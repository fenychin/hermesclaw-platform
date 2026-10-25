/**
 * GET /api/governance/invite-campaigns/users-overview
 *
 * 三域归属：Hermes / Governance
 *
 * 受邀用户总览（跨 campaign、含已归档）：平铺 InviteToken → 注册账号/绑定/候补来源，
 * 供管理员做总计分析。支持 format=csv 导出。
 *
 * PII（P3-S1 延续）：默认 maskedEmail；仅 revealEmail=true 且落治理读审计后返回明文，
 * CSV 导出必须显式携带 revealEmail=true 才含明文列。
 *
 * RBAC：至少 ADMIN 且 requireGlobalAdmin（与 invite-campaigns 列表/账户用量一致 ——
 * 审批产生的 campaign 存在于受邀人独立 workspace，仅 workspace 级 ADMIN 会误放行）。
 */

import { NextResponse } from "next/server"
import { withRBAC } from "@/lib/server/api-handler"
import { writeAuditLog } from "@/lib/server/audit"
import {
  getInviteUsersOverview,
  buildInviteUsersCsv,
} from "@/lib/server/invite/users-overview"

const CSV_EXPORT_ROW_CAP = 10000

export const GET = withRBAC(
  async (request: Request, ctx) => {
    try {
      const url = new URL(request.url)
      const revealEmail = url.searchParams.get("revealEmail") === "true"
      const format = url.searchParams.get("format") === "csv" ? "csv" : "json"
      const campaignId = url.searchParams.get("campaignId") || undefined
      const tokenStatus = url.searchParams.get("status") || undefined
      const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10) || 1)
      const pageSize = Math.min(
        format === "csv" ? CSV_EXPORT_ROW_CAP : 500,
        Math.max(1, parseInt(url.searchParams.get("pageSize") ?? "200", 10) || 200),
      )

      // P3-S6：批量含明文读（JSON/CSV）必须落访问审计（masked 读不落，避免刷屏）
      if (revealEmail) {
        try {
          await writeAuditLog({
            workspaceId: ctx.workspaceId,
            actor: ctx.userId ?? "system",
            action: "governance.read.invite_users_overview",
            targetType: "InviteToken",
            targetId: "*",
            detail: `受邀用户总览读${format === "csv" ? "（CSV 导出）" : ""}（${revealEmail ? "含明文邮箱" : "掩码"}）: page=${page}, pageSize=${pageSize}${campaignId ? `, campaignId=${campaignId}` : ""}${tokenStatus ? `, status=${tokenStatus}` : ""}`,
            riskLevel: format === "csv" ? "medium" : "low",
            triggeredBy: "user",
            contextSnapshot: { op: "governance_read", format, revealEmail },
          })
        } catch (err) {
          console.error("[users-overview] read audit failed", err)
        }
      }

      const result = await getInviteUsersOverview({
        campaignId,
        tokenStatus,
        page,
        pageSize,
        revealEmail,
      })

      if (format === "csv") {
        const csv = buildInviteUsersCsv(result.rows)
        const date = new Date().toISOString().slice(0, 10)
        return new NextResponse(csv, {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="invite-users-${date}.csv"`,
          },
        })
      }

      return NextResponse.json(
        {
          success: true,
          ...result,
        },
        { status: 200 },
      )
    } catch (error) {
      console.error("[GET users-overview] failed", error)
      return NextResponse.json(
        {
          success: false,
          error: "INVITE_USERS_OVERVIEW_FAILED",
          message: "受邀用户总览查询失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)
