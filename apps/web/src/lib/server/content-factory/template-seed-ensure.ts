/**
 * 内容工厂 · 运行时首启模板种子（app 侧入口）
 *
 * 与 /api/brain/connectors 的 ensureRealConnectorsSeeded 同款模式：
 * 工作区模板数为 0 时按 industry-packs YAML 事实源全量 upsert（幂等）。
 * - fail-open：种子失败仅 console.error，不阻断模板列表 API（与
 *   registerAllConnectors「注册失败不影响主流程」约定一致）；
 * - count>0 直接返回，尊重用户删除（只补空工作区，不复活已删模板）。
 *
 * 单独成文件的原因：template-pack-seed.ts 需保持零别名运行时依赖
 * （prisma/seed.ts 与 run-template-seed.ts 在 repo 根用 tsx 执行，
 *  @/ 别名不解析），app 单例 prisma 只能从这里引入。
 */
import { prisma } from "@/lib/prisma"
import { seedContentFactoryTemplates } from "./template-pack-seed"

export async function ensureContentFactoryTemplatesSeeded(
  workspaceId: string,
): Promise<void> {
  try {
    const count = await prisma.creativeTemplate.count({ where: { workspaceId } })
    if (count > 0) return
    const result = await seedContentFactoryTemplates(prisma, workspaceId)
    console.info(
      `[content-factory] 首启系统模板种子完成 workspace=${workspaceId} packs=${result.packs} templates=${result.templates}`,
    )
  } catch (err) {
    console.error(
      "[content-factory] 系统模板种子失败（不阻断模板列表）",
      err instanceof Error ? err.message : String(err),
    )
  }
}
