/**
 * M2-A 行业工作流包模板加载器。
 *
 * 模式对齐 packages/agent-os/src/sdk/scenario-pack-loader.ts：
 *   1. assertSafePackId 防路径穿越
 *   2. 进程级缓存：pack 不在运行时变更，首次加载后零 I/O 热路径
 *   3. readFileSync + yaml.parse + Zod safeParse，非法模板拒绝入库
 * packs 根目录定位对齐 apps/web/src/lib/server/pack-module-loader.ts（cwd 三候选）。
 *
 * 与 pack-modules.ts 的关系：pack-modules 加载行业包 src/ TS 模块；
 * 本加载器读取 <pack>/templates/*.yaml 创意合同资产（spec Prompt 2 注入 1）。
 */

import fs from "fs"
import path from "path"
import { yaml } from "./host"
import { z } from "zod"
import {
  TEMPLATE_CATEGORY_KEYS,
  templateChannelsSchema,
  templateContractFieldsSchema,
  refineSlotCrossValidity,
  type TemplateSlotKey,
} from "./template-contract"

export class TemplatePackError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = "TemplatePackError"
    this.cause = cause
  }
}

// ─── 内部：pack 目录解析（与 pack-module-loader resolvePackRoot 同源） ──

function resolvePacksDir(baseDir?: string): string {
  if (baseDir) return baseDir
  const candidates = [
    path.join(process.cwd(), "industry-packs"),
    path.resolve(process.cwd(), "..", "industry-packs"),
    path.resolve(process.cwd(), "..", "..", "industry-packs"),
  ]
  return candidates.find((c) => fs.existsSync(c)) ?? candidates[candidates.length - 1]
}

function assertSafePackId(packId: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(packId)) {
    throw new TemplatePackError(
      `Invalid packId format: ${packId}. Only alphanumeric characters, dashes and underscores are allowed.`,
    )
  }
}

// ─── 模板合同文件 schema：元数据 + 合同四列 ──────────────────────────

/**
 * 封面契约（两形态）：
 * - placeholder：MVP 占位（真实封面 AI 生成属 P9-2）
 * - reference-local：本地参考素材封面（marketing-reference 素材库，scripts/sync-reference-assets.mjs 产出）。
 *   路径相对 industry-packs/marketing-reference/assets/；仅内部参考用，正式商用须替换为自产素材后回填 coverAssetId。
 */
const templateCoverSchema = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("placeholder"),
    note: z.string().trim().min(1, "占位封面必须标注来源说明（cover.note 不能为空）").max(500),
  }),
  z.object({
    source: z.literal("reference-local"),
    note: z.string().trim().min(1, "参考封面必须标注来源说明（cover.note 不能为空）").max(500),
    referenceAsset: z
      .string()
      .trim()
      .regex(/^[\w/-]+\.(jpg|jpeg|png|webp|avif)$/i, "referenceAsset 必须是素材库内图片相对路径（如 presets/ugc/how-to.jpg）"),
    referenceVideo: z
      .string()
      .trim()
      .regex(/^[\w/-]+\.(mp4|webm)$/i, "referenceVideo 必须是素材库内视频相对路径（如 presets/ugc/how-to.mp4）")
      .optional(),
    sourceUrl: z.string().trim().url().max(500).optional(),
  }),
])

const templateFileMetaSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "模板 code 只允许小写字母、数字与连字符"),
  name: z.string().trim().min(1, "模板 name 不能为空").max(120),
  category: z.enum(TEMPLATE_CATEGORY_KEYS, "模板类别必须是 ugc_video/product_shot/ad_image/founder_ip"),
  objective: z.string().max(500).optional(),
  channels: templateChannelsSchema.default([]),
  aspectRatio: z.string().trim().max(16).optional(),
  durationSec: z.number().int().positive().max(600).optional(),
  cover: templateCoverSchema.optional(),
})

export const templatePackFileSchema = z
  .object({
    ...templateFileMetaSchema.shape,
    ...templateContractFieldsSchema.shape,
  })
  .superRefine((data, ctx) => {
    refineSlotCrossValidity(
      { requiredSlots: data.requiredSlots, optionalSlots: data.optionalSlots },
      ctx,
    )
  })

export type TemplateCover = z.infer<typeof templateCoverSchema>
export type TemplatePackFile = z.infer<typeof templatePackFileSchema> & { sourceFile: string }

// ─── 行业包 manifest 元数据（种子同步 / 浏览页 pack 供数） ──────────

const packManifestSchema = z.object({
  packId: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  industry: z.string().min(1),
  description: z.string().optional(),
})

export type PackManifest = z.infer<typeof packManifestSchema>

const manifestCache = new Map<string, PackManifest>()

/**
 * 读取 <pack>/manifest.yaml 的 pack 元数据（packId/name/version/industry/description）。
 * 与 loadTemplatePackFiles 同级缓存；供种子同步与浏览页 pack 筛选使用，
 * 保证 DB IndustryPack 行与 manifest 作者侧事实源一致。
 */
export function loadPackManifest(
  packId: string,
  options: { baseDir?: string } = {},
): PackManifest {
  assertSafePackId(packId)

  const key = cacheKey(packId, options.baseDir)
  const cached = manifestCache.get(key)
  if (cached) return cached

  const manifestPath = path.join(resolvePacksDir(options.baseDir), packId, "manifest.yaml")
  if (!fs.existsSync(manifestPath)) {
    throw new TemplatePackError(
      `行业包 manifest 不存在（${packId}/manifest.yaml）：请确认行业包已安装`,
    )
  }

  let raw: unknown
  try {
    raw = yaml.parse(fs.readFileSync(manifestPath, "utf8"))
  } catch (error) {
    throw new TemplatePackError(`行业包 manifest 解析失败（${packId}）：${String(error)}`, error)
  }

  const result = packManifestSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ")
    throw new TemplatePackError(`行业包 manifest 校验失败（${packId}）：${issues}`)
  }

  manifestCache.set(key, result.data)
  return result.data
}

// ─── 进程级缓存 ─────────────────────────────────────────────────────

const packCache = new Map<string, TemplatePackFile[]>()

function cacheKey(packId: string, baseDir?: string): string {
  return `${baseDir ?? "<default>"}::${packId}`
}

export function clearTemplatePackCache(packId?: string): void {
  if (packId) {
    for (const key of packCache.keys()) {
      if (key.endsWith(`::${packId}`)) packCache.delete(key)
    }
    for (const key of manifestCache.keys()) {
      if (key.endsWith(`::${packId}`)) manifestCache.delete(key)
    }
  } else {
    packCache.clear()
    manifestCache.clear()
  }
}

// ─── 主加载函数 ─────────────────────────────────────────────────────

const TEMPLATE_EXTENSIONS = [".yaml", ".yml"] as const

function parseTemplateFile(packId: string, fileName: string, absPath: string): TemplatePackFile {
  let raw: unknown
  try {
    raw = yaml.parse(fs.readFileSync(absPath, "utf8"))
  } catch (error) {
    throw new TemplatePackError(`模板 YAML 解析失败（${packId}/${fileName}）：${String(error)}`, error)
  }

  const result = templatePackFileSchema.safeParse(raw)
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ")
    throw new TemplatePackError(`模板合同校验失败（${packId}/${fileName}）：${issues}`)
  }
  return { ...result.data, sourceFile: fileName }
}

/**
 * 读取 <pack>/templates/ 下全部模板合同文件并校验。
 * 任一文件非法即整体抛错（fail-fast，禁止带病模板进入工作区）。
 */
export function loadTemplatePackFiles(
  packId: string,
  options: { baseDir?: string } = {},
): TemplatePackFile[] {
  assertSafePackId(packId)

  const key = cacheKey(packId, options.baseDir)
  const cached = packCache.get(key)
  if (cached) return cached

  const templatesDir = path.join(resolvePacksDir(options.baseDir), packId, "templates")
  if (!fs.existsSync(templatesDir)) {
    throw new TemplatePackError(
      `模板目录不存在（${packId}/templates）：请确认行业包已安装且包含 templates/ 资产`,
    )
  }

  const fileNames = fs
    .readdirSync(templatesDir)
    .filter((name) => (TEMPLATE_EXTENSIONS as readonly string[]).includes(path.extname(name)))
    .sort()

  const files = fileNames.map((name) => parseTemplateFile(packId, name, path.join(templatesDir, name)))
  packCache.set(key, files)
  return files
}

/** 指定 pack 是否已安装模板资产（浏览页/同步服务探测用，不抛错） */
export function hasTemplatePack(packId: string, options: { baseDir?: string } = {}): boolean {
  if (!/^[a-zA-Z0-9_-]+$/.test(packId)) return false
  return fs.existsSync(path.join(resolvePacksDir(options.baseDir), packId, "templates"))
}

export type { TemplateSlotKey }
