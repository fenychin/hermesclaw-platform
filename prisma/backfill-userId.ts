/**
 * 回填 Conversation.userId
 * 历史遗留数据：在添加 userId 字段前创建的对话标记为 'system'
 * 运行一次即可
 */
import { PrismaClient } from '@prisma/client'

const prisma = new PrismaClient()

async function main() {
  // 回填策略：所有 userId 为 null 的对话统一标记为 'system'
  // 这是历史遗留数据的妥协处理，新对话在创建时正确设置 userId
  const result = await prisma.$executeRaw`
    UPDATE "Conversation"
    SET "userId" = 'system'
    WHERE "userId" IS NULL
  `
  console.log(`✅ 回填完成：${result} 条对话记录已设置 userId = 'system'`)
}

main()
  .then(() => prisma.$disconnect())
  .catch((e) => {
    console.error('❌ 回填失败:', e)
    process.exit(1)
  })