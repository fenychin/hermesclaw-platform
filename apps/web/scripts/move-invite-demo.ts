import { config as loadEnv } from "dotenv"
loadEnv({ path: ".env.local" })
import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../src/generated/prisma-v3/client"

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 })
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

  const names = ["邀约-演示进行中", "邀约-演示已过期", "邀约-演示已关闭"]
  const u = await prisma.inviteCampaign.updateMany({
    where: { name: { in: names } },
    data: { workspaceId: "ws-admin" },
  })
  console.log("moved campaigns to ws-admin:", u.count)

  // 预算策略也补一份 ws-admin 的（保持治理数据自洽）
  const policy = await prisma.budgetPolicy.findFirst({
    where: { workspaceId: "ws-admin", isDefault: true },
  })
  if (!policy) {
    const created = await prisma.budgetPolicy.create({
      data: { workspaceId: "ws-admin", isDefault: true, createdBy: "cmrn3u5dm0000rov0b1ux46vk" },
    })
    await prisma.inviteCampaign.updateMany({
      where: { name: { in: names } },
      data: { budgetPolicyId: created.policyId },
    })
    console.log("created ws-admin default policy:", created.policyId)
  } else {
    await prisma.inviteCampaign.updateMany({
      where: { name: { in: names } },
      data: { budgetPolicyId: policy.policyId },
    })
    console.log("reused ws-admin default policy:", policy.policyId)
  }

  const camp = await prisma.inviteCampaign.groupBy({ by: ["workspaceId"], _count: true })
  console.log(JSON.stringify(camp))
  await prisma.$disconnect()
  await pool.end()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
