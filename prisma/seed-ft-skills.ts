/**
 * seed-ft-skills.ts  [DEPRECATED — P2-1 修复（2026-07-19）]
 *
 * ⚠️ 本脚本已弃用，请改用 seed-skills.ts：
 *     pnpm --filter @hermesclaw/web seed:skills
 *
 * 弃用原因：
 *   1. 本脚本写入中文 name（如「询盘意图分析」），与 SDK validateSkillMd 的
 *      `^[a-z0-9-]+$` 强校验冲突，导致 POST /api/skills/install 拒绝重装这些技能（P0-1）
 *   2. 本脚本将 prompt 存入 skillMdContent 字段，与 seed-skills.ts 把完整 SKILL.md
 *      文本存入 skillMdContent 的语义冲突（P2-1 双 seed 冲突）
 *   3. 本脚本使用 prisma-v2 client，与项目当前 prisma-v3 client 不一致
 *
 * 兼容策略：
 *   - 保留文件供历史参考，但执行时仅打印 deprecation warning 并退出
 *   - DB 中由本脚本写入的中文 name 技能，应通过 prisma/seed-skills.ts 重新 upsert
 *     覆盖（seed-skills.ts 用英文 commandName 作为 name）
 *   - 重置 dev DB 时不会自动清理这些记录，需要手动 delete 或通过 seed-skills.ts
 *     的 upsert 行为覆盖（update 路径会覆盖 name 字段）
 */
import 'dotenv/config'

async function main() {
  console.warn('⚠️  seed-ft-skills.ts 已弃用（P2-1 修复 2026-07-19）')
  console.warn('    请改用：pnpm --filter @hermesclaw/web seed:skills')
  console.warn('    原因：本脚本写入中文 name 与 SDK 校验冲突，且 skillMdContent 语义不一致')
  console.warn('    DB 中由本脚本写入的记录请通过 seed-skills.ts 的 upsert 覆盖')
  process.exit(0)
}

main().catch((err) => {
  console.error('❌ 执行失败:', err.message)
  process.exit(1)
})

