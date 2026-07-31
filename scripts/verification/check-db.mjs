import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

async function main() {
  console.log('=== Workspace 表 ===')
  const workspaces = await prisma.workspace.findMany({ select: { id: true, name: true, slug: true } })
  console.log(JSON.stringify(workspaces, null, 2))

  console.log('\n=== User 表（前 10 条）===')
  const users = await prisma.user.findMany({
    take: 10,
    select: { id: true, email: true, role: true, status: true, mustChangePassword: true }
  })
  console.log(JSON.stringify(users, null, 2))

  console.log('\n=== WorkspaceMember 表 ===')
  const members = await prisma.workspaceMember.findMany({
    take: 10,
    select: { id: true, workspaceId: true, userId: true, role: true }
  })
  console.log(JSON.stringify(members, null, 2))

  console.log('\n=== 检查 id="default" 的 workspace 是否存在 ===')
  const defaultWs = await prisma.workspace.findUnique({ where: { id: 'default' } })
  console.log(defaultWs ? '✅ 存在' : '❌ 不存在')
}

main()
  .catch(e => { console.error(e); process.exit(1) })
  .finally(() => prisma.$disconnect())
