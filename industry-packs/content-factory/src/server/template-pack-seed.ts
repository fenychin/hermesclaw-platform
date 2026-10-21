/**
 * 内容工厂 v2 · 系统模板种子 + 运行时 ensure-seed
 *
 * 事实源：industry-packs/<packId>/templates/*.yaml（经 template-pack-loader
 * Zod 校验，非法模板 fail-fast，禁止带病模板入库）；DB 行是浏览页/API 读侧镜像。
 *
 * 2026-10-06：自 prisma/seed-content-factory-templates.ts 迁入 apps/web（原位置
 * 保留 re-export 兼容 prisma/seed.ts 与 run-template-seed.ts）。迁移原因：生产
 * 环境仅 prisma seed 时写入 ADMIN_SANDBOX_WORKSPACE_ID，真实用户工作区
 * /growth 模板列表为空（listTemplates 按 workspaceId 查库，无任何运行时种子
 * 挂点）。现按 ensureRealConnectorsSeeded（/api/brain/connectors 首启 seed）同款
 * 模式，在 GET /api/content-factory/templates 提供 ensureContentFactoryTemplatesSeeded。
 *
 * —— 幂等 upsert（ADR-001 契约6：重复跑不产生重复行）
 * —— create 直接 status="published"：浏览页与「选择模板」无需先走 publish 流程
 * —— pack 身份以 manifest.yaml 实际 packId 为准
 */
import type { Prisma, PrismaClient } from "../../generated/prisma/client"
import {
  loadPackManifest,
  loadTemplatePackFiles,
} from "./template-pack-loader"

const SYSTEM_PACK_CODES = [
  "foreign-trade",
  "ecommerce-performance",
  "marketing-reference",
] as const

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 包内 client 由宿主注入；IndustryPack 平台目录留在基座
export async function seedContentFactoryTemplates(
  prisma: any,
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
        status: "active",
      },
      create: {
        code: packCode,
        name: manifest.name,
        description: manifest.description ?? null,
        targetIndustry: manifest.industry,
        status: "active",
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
          status: "published",
          isSystemTemplate: true,
        },
      })
      templateCount += 1
    }
  }

  return { packs: SYSTEM_PACK_CODES.length, templates: templateCount }
}
