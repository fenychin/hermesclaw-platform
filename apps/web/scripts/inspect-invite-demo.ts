import { config as loadEnv } from "dotenv"
loadEnv({ path: ".env.local" })
import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "../src/generated/prisma-v3/client"

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 })
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) })

  const ws = await prisma.workspace.findMany({
    select: { id: true, name: true, kind: true },
    orderBy: { createdAt: "asc" },
    take: 8,
  })
  const camp = await prisma.inviteCampaign.groupBy({ by: ["workspaceId"], _count: true })
  const members = await prisma.workspaceMember.findMany({
    select: { workspaceId: true, userId: true, role: true },
    take: 10,
  })
  const users = await prisma.user.findMany({
    select: { id: true, email: true, role: true },
    take: 5,
  })
  console.log(JSON.stringify({ ws, camp, members, users }, null, 1))
  await prisma.$disconnect()
  await pool.end()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
