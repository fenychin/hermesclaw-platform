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
import type { Prisma, PrismaClient } from "@/generated/prisma-v3/client"
import fs from "node:fs"
import path from "node:path"
import {
  loadPackManifest,
  loadTemplatePackFiles,
} from "./template-pack-loader"

/**
 * 发现带模板资源的插件包（底座不内置具体包清单）。
 *
 * 约定：`industry-packs/<packId>/templates/*.yaml` + `manifest.yaml`。
 * 模板是行业包/官方插件的组装资源，底座只按目录事实源动态发现并镜像入库。
 */
export function discoverTemplatePackIds(): string[] {
  const candidates = [
    path.join(process.cwd(), "industry-packs"),
    path.resolve(process.cwd(), "..", "industry-packs"),
    path.resolve(process.cwd(), "..", "..", "industry-packs"),
  ]
  const packsRoot = candidates.find((c) => fs.existsSync(c))
  if (!packsRoot) return []
  return fs
    .readdirSync(packsRoot, { withFileTypes: true })
    .filter((entry) => {
      if (!entry.isDirectory()) return false
      const dir = path.join(packsRoot, entry.name)
      return (
        fs.existsSync(path.join(dir, "manifest.yaml")) &&
        fs.existsSync(path.join(dir, "templates"))
      )
    })
    .map((entry) => entry.name)
    .sort()
}

export async function seedContentFactoryTemplates(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<{ packs: number; templates: number }> {
  let templateCount = 0

  const packCodes = discoverTemplatePackIds()
  for (const packCode of packCodes) {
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

  return { packs: packCodes.length, templates: templateCount }
}
