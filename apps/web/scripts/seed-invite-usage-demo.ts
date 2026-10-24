/**
 * 演示扩展（本地 dev 库）：为「邀约-演示已过期」补一个
 * 绑定已撤销（REVOKED）但账户保留（ACTIVE）+ 历史用量记录的测试账户，
 * 用于验证管理员仍可查看已过期活动的用户使用情况（2026-10-24 保留要求）。
 */
import { config as loadEnv } from "dotenv"
loadEnv({ path: ".env.local" })

import crypto from "node:crypto"
import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../src/generated/prisma-v3/client"

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 })
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

  const campaign = await prisma.inviteCampaign.findFirst({
    where: { name: "邀约-演示已过期" },
  })
  if (!campaign) throw new Error("demo expired campaign not found")

  const now = Date.now()
  const day = 24 * 3600 * 1000

  // 1) 测试账户（ACTIVE —— 账户保留，仅绑定被过期联动撤销）
  const email = "demo.tester@example.com"
  const user =
    (await prisma.user.findUnique({ where: { email } })) ??
    (await prisma.user.create({
      data: {
        email,
        name: "演示测试账户（保留）",
        role: "member",
        status: "ACTIVE",
      },
    }))

  // 2) TESTER 工作区 + 成员关系
  const wsId = "ws-tester-demo-expired"
  const ws =
    (await prisma.workspace.findUnique({ where: { id: wsId } })) ??
    (await prisma.workspace.create({
      data: {
        id: wsId,
        name: "Tester Workspace (demo expired)",
        plan: "free",
        kind: "TESTER",
        automationLevel: "L1",
        status: "active",
      },
    }))
  await prisma.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: wsId, userId: user.id } },
    update: {},
    create: { workspaceId: wsId, userId: user.id, role: "MEMBER" },
  })

  // 3) 绑定：REVOKED（过期联动后状态），账户仍 ACTIVE
  const token = await prisma.inviteToken.findFirst({
    where: { campaignId: campaign.campaignId },
  })
  const bindingId = "binding-demo-expired"
  await prisma.testerWorkspaceBinding.upsert({
    where: { bindingId },
    update: {
      status: "REVOKED",
      revokedAt: new Date(now - 10 * day),
      revokedBy: "system",
      campaignId: campaign.campaignId,
      userId: user.id,
      workspaceId: wsId,
      tokenId: token?.tokenId ?? null,
    },
    create: {
      bindingId,
      userId: user.id,
      workspaceId: wsId,
      campaignId: campaign.campaignId,
      tokenId: token?.tokenId ?? null,
      role: "MEMBER",
      status: "REVOKED",
      boundAt: new Date(now - 20 * day),
      revokedAt: new Date(now - 10 * day),
      revokedBy: "system",
    },
  })

  // 4) 历史用量记录：2 条昨天 + 1 条今天（今日 + 累计 + lastUsedAt 都有数据）
  const existingUsage = await prisma.modelUsageRecord.count({
    where: { bindingId },
  })
  if (existingUsage === 0) {
    await prisma.modelUsageRecord.createMany({
      data: [
        {
          workspaceId: wsId,
          userId: user.id,
          campaignId: campaign.campaignId,
          bindingId,
          provider: "openai",
          model: "gpt-5",
          product: "Chat",
          source: "演示：过期前对话",
          inputTokens: 1200,
          outputTokens: 3400,
          totalTokens: 4600,
          creditsUsed: 0.42,
          createdAt: new Date(now - 12 * day),
        },
        {
          workspaceId: wsId,
          userId: user.id,
          campaignId: campaign.campaignId,
          bindingId,
          provider: "anthropic",
          model: "claude-sonnet-4",
          product: "Agent",
          source: "演示：过期前场景任务",
          inputTokens: 800,
          outputTokens: 2100,
          totalTokens: 2900,
          creditsUsed: 0.31,
          createdAt: new Date(now - 11 * day),
        },
        {
          workspaceId: wsId,
          userId: user.id,
          campaignId: campaign.campaignId,
          bindingId,
          provider: "openai",
          model: "gpt-5",
          product: "Chat",
          source: "演示：过期当天最后调用",
          inputTokens: 300,
          outputTokens: 700,
          totalTokens: 1000,
          creditsUsed: 0.09,
          createdAt: new Date(now - 2 * 3600 * 1000),
        },
      ],
    })
  }

  console.log(
    JSON.stringify({
      campaignId: campaign.campaignId,
      userId: user.id,
      workspaceId: wsId,
      bindingId,
      bindingStatus: "REVOKED",
      userStatus: "ACTIVE",
      usageRows: 3,
    }),
  )

  await prisma.$disconnect()
  await pool.end()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
