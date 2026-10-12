import { prisma } from "@/lib/prisma"
import { installPack, uninstallPack } from "@/lib/server/industry-pack-loader"
// P1-7 修复：compilePackManifest 从 SDK 包导入，移除内联副本（AGENTS.md §2.3）
import { compilePackManifest, clearCache } from "@orrix/agent-os/sdk"
import { ADMIN_SANDBOX_WORKSPACE_ID } from "@/lib/server/system-workspace"

async function run() {
  const workspaceId = ADMIN_SANDBOX_WORKSPACE_ID // admin 个人沙箱（default 共享工作区已退役）
  console.log("🚀 开始卸载已存在的「foreign-trade」行业包...")
  try {
    await uninstallPack("foreign-trade", "1.1.0", workspaceId, "admin")
    console.log("✅ 卸载成功")
  } catch (err: any) {
    console.log("ℹ️ 卸载跳过或失败:", err.message)
  }

  // 清除本地之前可能残留的 Skill 数据
  console.log("🧹 清理历史 Skill 实体数据...")
  const names = ['客户画像分析','报价策略生成','开发信生成','询盘深度分析','自动生成报价单','撰写开发信','调用智能体','创建项目空间','result-first-delivery']
  await prisma.skill.deleteMany({
    where: { name: { in: names }, workspaceId }
  })
  console.log("✅ 清理历史 Skill 实体数据成功")

  console.log("📦 开始编译外贸行业包 manifest...")
  clearCache("foreign-trade")
  const manifest = compilePackManifest("foreign-trade")
  console.log("✅ 编译成功，包含能力数量:", manifest.capabilities.length)

  console.log("📥 开始安装外贸行业包...")
  const inst = await installPack(manifest, workspaceId, "admin")
  console.log("✅ 安装成功，状态:", inst.status)

  console.log("🔍 查询数据库验证 Skill 实体和其中的 skillMdContent...")
  const skills = await prisma.skill.findMany({
    where: { name: { in: names }, workspaceId },
    select: { id: true, name: true, status: true, skillMdContent: true }
  })

  skills.forEach(s => {
    console.log(`技能: ${s.name} (${s.id})`)
    console.log(`  - 状态: ${s.status}`)
    console.log(`  - SKILL.md 长度: ${s.skillMdContent ? s.skillMdContent.length + " 字符" : "❌ 无内容"}`)
  })
  const allAgents = await prisma.agent.findMany({
    where: { workspaceId },
    select: { id: true, name: true, status: true, createdAt: true }
  })
  console.log("\n=== 当前数据库中的 Agent 列表 ===")
  allAgents.forEach(a => {
    console.log(`Agent: ${a.name} (${a.id}) - 状态: ${a.status} - 创建时间: ${a.createdAt}`)
  })
}


run()
  .then(() => {
    console.log("✨ 自检完成")
    process.exit(0)
  })
  .catch(e => {
    console.error("❌ 自检出错:", e)
    process.exit(1)
  })
