/**
 * 临时演示数据种子（本地 dev 库）：创建 进行中/已过期/已关闭 三条邀约
 * 用于阅览 2026-10-23 「过期仍可用」修复的 UI 变化。阅览后可删除本文件。
 */
import { config as loadEnv } from "dotenv"
loadEnv({ path: ".env.local" })
loadEnv({ path: ".env" })

import crypto from "node:crypto"
import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../src/generated/prisma-v3/client"

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 })
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

const fp = (email: string) =>
  crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex")
const tokenHash = (raw: string) =>
  crypto.createHash("sha256").update(raw).digest("hex")

async function main() {
  const ws = await prisma.workspace.findFirst({ orderBy: { createdAt: "asc" } })
  if (!ws) throw new Error("no workspace found")
  const user = await prisma.user.findFirst()
  const createdBy = user?.id ?? "seed-demo"

  let policy = await prisma.budgetPolicy.findFirst({
    where: { workspaceId: ws.id, isDefault: true },
  })
  if (!policy) {
    policy = await prisma.budgetPolicy.create({
      data: { workspaceId: ws.id, isDefault: true, createdBy },
    })
  }

  const now = Date.now()
  const day = 24 * 3600 * 1000

  const defs = [
    {
      name: "邀约-演示进行中",
      status: "ACTIVE",
      expiresAt: new Date(now + 30 * day),
      closedAt: null as Date | null,
      closedReason: null as string | null,
      tokenStatus: "ISSUED",
      tokenExpiredAt: null as Date | null,
      tokenRevokedAt: null as Date | null,
    },
    {
      name: "邀约-演示已过期",
      status: "EXPIRED",
      expiresAt: new Date(now - 10 * day),
      closedAt: new Date(now - 10 * day),
      closedReason: "auto-expired-by-cron",
      tokenStatus: "EXPIRED",
      tokenExpiredAt: new Date(now - 10 * day),
      tokenRevokedAt: null as Date | null,
    },
    {
      name: "邀约-演示已关闭",
      status: "CLOSED",
      expiresAt: new Date(now + 5 * day),
      closedAt: new Date(now - day),
      closedReason: "demo-closed",
      tokenStatus: "REVOKED",
      tokenExpiredAt: null as Date | null,
      tokenRevokedAt: new Date(now - day),
    },
  ]

  for (const d of defs) {
    const campaign = await prisma.inviteCampaign.create({
      data: {
        workspaceId: ws.id,
        name: d.name,
        targetScenarioIds: "[]",
        budgetPolicyId: policy.policyId,
        emailRecipients: "[]",
        expiresAt: d.expiresAt,
        status: d.status,
        createdBy,
        approvedAt: new Date(now - 20 * day),
        approvedBy: createdBy,
        closedAt: d.closedAt,
        closedReason: d.closedReason,
      },
    })
    await prisma.inviteToken.create({
      data: {
        campaignId: campaign.campaignId,
        email: "demo.tester@example.com",
        emailFingerprint: fp("demo.tester@example.com"),
        tokenHash: tokenHash(crypto.randomUUID()),
        expiresAt: d.expiresAt,
        status: d.tokenStatus,
        expiredAt: d.tokenExpiredAt,
        revokedAt: d.tokenRevokedAt,
        revokedReason:
          d.tokenStatus === "REVOKED" ? "campaign_closed:demo" : null,
      },
    })
    console.log("seeded:", d.name, campaign.campaignId)
  }

  await prisma.$disconnect()
  await pool.end()
}

main().catch(async (e) => {
  console.error(e)
  process.exit(1)
})
