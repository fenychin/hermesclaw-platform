/**
 * Workspace 初始化种子：为现有数据库创建默认工作空间并分配所有用户
 * —— 向后兼容：所有无 workspaceId 的旧数据均归属默认 Workspace
 *
 * v3.44.x 修复：切换到 prisma-v3 + PostgreSQL adapter（原 prisma-v2 + SQLite adapter
 *   写入的是本地 SQLite 文件，与主应用使用的 PostgreSQL 数据库不一致，导致 seed 无效）。
 *   复用 seed-utils.ts 的 createSeedPrisma 工厂，保证与主应用同一数据库。
 */
import 'dotenv/config'
import { createSeedPrisma } from "./seed-utils";

const prisma = createSeedPrisma();

async function main() {
  console.log("🌱 初始化默认 Workspace…");

  // 1. 创建默认 Workspace（幂等）
  const workspace = await prisma.workspace.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      name: "默认工作空间",
      plan: "free",
    },
  });
  console.log(`   Workspace: ${workspace.id} — ${workspace.name}`);

  // 2. 将所有现有用户加入默认 Workspace（OWNER 角色）
  // v3.44.x 修复：update 字段补全为 role:OWNER，确保已存在的成员记录也会被刷新为 OWNER
  // —— 原 update: {} 为空对象，已存在的 VIEWER/MEMBER 记录不会被升级，导致登录后仍被 RBAC 拒绝
  const users = await prisma.user.findMany();
  for (const user of users) {
    await prisma.workspaceMember.upsert({
      where: {
        workspaceId_userId: {
          workspaceId: workspace.id,
          userId: user.id,
        },
      },
      update: { role: "OWNER" },
      create: {
        workspaceId: workspace.id,
        userId: user.id,
        role: "OWNER",
      },
    });
  }
  console.log(`   已分配 ${users.length} 位用户为 OWNER`);

  console.log("✅ 默认 Workspace 初始化完成");
}

main()
  .catch((e) => {
    console.error("❌ 种子脚本失败:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
