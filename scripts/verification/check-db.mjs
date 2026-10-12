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

  // default 共享工作区已退役（id 常量见 apps/web/src/lib/server/system-workspace.ts）
  console.log('\n=== 检查系统工作区（ws-system）与 admin 沙箱（ws-admin）是否存在 ===')
  const systemWs = await prisma.workspace.findUnique({ where: { id: 'ws-system' } })
  console.log(systemWs ? '✅ ws-system 存在' : '❌ ws-system 不存在')
  const adminWs = await prisma.workspace.findUnique({ where: { id: 'ws-admin' } })
  console.log(adminWs ? '✅ ws-admin 存在' : '❌ ws-admin 不存在')
}

main()
  .catch(e => { console.error(e); process.exit(1) })
  .finally(() => prisma.$disconnect())
