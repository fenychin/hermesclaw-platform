/**
 * 内容工厂 v2 · M2-A 模板种子数据（m2-7a）
 *
 * —— 幂等 upsert（ADR-001 契约6：重复跑不产生重复行）
 * —— 对齐 spec：docs/content-factory/02-prompt-pack.md §5 Prompt 2
 *    "MVP 内置两个系统 Pack：foreign-trade（6 模板）+ ecommerce-performance（6 模板）"
 *    —— 追加 marketing-reference（12 模板）：营销工作室参考占位模板包（合规自产，封面待替换）
 *
 * 双轨数据源约定：
 *   - industry-packs/<packId>/templates/*.yaml 是作者侧事实源（经 template-pack-loader
 *     Zod 校验，非法模板 fail-fast，禁止带病模板入库）
 *   - DB 行是浏览页/API 读侧镜像；isSystemTemplate=true 标记系统模板（MVP 浏览页只读）
 *
 * 同步策略（与 M1 seedContentFactory 的 update:{} 不同，原因如下）：
 *   - IndustryPack 系统行无用户编辑入口（schema 注释：不提供删除/编辑入口），
 *     update 随 manifest 同步 name/description/targetIndustry/version（version 演进不漂移）
 *   - CreativeTemplate update 同步 YAML 事实源字段 + isSystemTemplate 回写，
 *     但保留 version（乐观锁语义）/ status / archivedAt / coverAssetId（用户侧状态与封面回填）
 *   - create 直接 status="published"：浏览页与 m2-8 E2E「选择模板」无需先走 publish 流程
 *   - coverAssetId=null：MVP 占位封面（cover.note 信息留在 YAML 侧，真实封面 AI 生成属 P9-2，
 *     见 TD-2026-09-15-003）
 *
 * pack 身份以 manifest.yaml 实际 packId 为准（foreign-trade / ecommerce-performance / marketing-reference）。
 *
 * 用法：在 prisma/seed.ts 的 main() 中 `await seedContentFactoryTemplates(prisma, wsId)`
 *   （演示数据统一落 ADMIN_SANDBOX_WORKSPACE_ID）
 */
import type { Prisma, PrismaClient } from '../apps/web/src/generated/prisma-v3/client'
import {
  loadPackManifest,
  loadTemplatePackFiles,
} from '../apps/web/src/lib/server/content-factory/template-pack-loader'

const SYSTEM_PACK_CODES = [
  'foreign-trade',
  'ecommerce-performance',
  'marketing-reference',
] as const

export async function seedContentFactoryTemplates(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<{ packs: number; templates: number }> {
  let templateCount = 0

  for (const packCode of SYSTEM_PACK_CODES) {
    // manifest 与 templates 均经 loader 校验，任一非法 fail-fast（不静默跳过）
    const manifest = loadPackManifest(packCode)
    const files = loadTemplatePackFiles(packCode)

    const pack = await prisma.industryPack.upsert({
      where: { code: packCode },
      update: {
        name: manifest.name,
        description: manifest.description ?? null,
        targetIndustry: manifest.industry,
        version: manifest.version,
        status: 'active',
      },
      create: {
        code: packCode,
        name: manifest.name,
        description: manifest.description ?? null,
        targetIndustry: manifest.industry,
        status: 'active',
        version: manifest.version,
      },
    })

    for (const t of files) {
      await prisma.creativeTemplate.upsert({
        where: { workspaceId_code: { workspaceId, code: t.code } },
        update: {
          industryPackId: pack.id,
          name: t.name,
          category: t.category,
          objective: t.objective ?? null,
          channels: t.channels as Prisma.InputJsonValue,
          aspectRatio: t.aspectRatio ?? null,
          durationSec: t.durationSec ?? null,
          requiredSlots: t.requiredSlots as Prisma.InputJsonValue,
          optionalSlots: t.optionalSlots as Prisma.InputJsonValue,
          outputContract: t.outputContract as Prisma.InputJsonValue,
          policy: t.policy as Prisma.InputJsonValue,
          isSystemTemplate: true,
        },
        create: {
          workspaceId,
          industryPackId: pack.id,
          code: t.code,
          name: t.name,
          category: t.category,
          objective: t.objective ?? null,
          channels: t.channels as Prisma.InputJsonValue,
          aspectRatio: t.aspectRatio ?? null,
          durationSec: t.durationSec ?? null,
          coverAssetId: null,
          requiredSlots: t.requiredSlots as Prisma.InputJsonValue,
          optionalSlots: t.optionalSlots as Prisma.InputJsonValue,
          outputContract: t.outputContract as Prisma.InputJsonValue,
          policy: t.policy as Prisma.InputJsonValue,
          status: 'published',
          isSystemTemplate: true,
        },
      })
      templateCount += 1
    }
  }

  return { packs: SYSTEM_PACK_CODES.length, templates: templateCount }
}
