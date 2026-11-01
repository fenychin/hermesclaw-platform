import { ApiResponse } from "@/lib/server/api-response"
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { auth } from "@/lib/auth"
import { verifyManifestFileSignature } from "@orrix/agent-os/sdk"
import { logger } from "@/lib/logger"
import fs from "fs"
import path from "path"

// ─── 类型 ────────────────────────────────────────────
interface AvailablePackSummary {
  packId: string
  packName: string
  version: string
  description: string
  targetIndustry: string
  compatibleHermesApi: string
  compatibleRuntimeApi: string
  capabilityCount: number
  agentCount: number
  /** B8：包健康度（manifest operations、schema 表数、清单签名状态） */
  operationsCount: number
  schemaTableCount: number
  /** B11：包类型（官方插件 / GICS 行业包）与 GICS 分类 */
  packType: "official-plugin" | "industry-pack"
  gics: {
    sector: string
    sectorName?: string
    industryGroup?: string
    vertical?: string
  } | null
  signature: { signed: boolean; valid: boolean; keyId: string | null }
  /**
   * manifest 声明的 adminOnly 标记：营销工作室（/growth）未上线期间，
   * 纯模板资产包（ecommerce-performance / marketing-reference）暂不对普通用户曝光。
   * 缓存保留全量扫描结果，按请求方身份在响应前过滤。
   */
  adminOnly: boolean
}

// ─── 路径解析 ─────────────────────────────────────────
function resolvePacksDir(): string {
  const cwd = process.cwd()
  const candidates = [
    path.join(cwd, "industry-packs"),
    path.resolve(cwd, "..", "industry-packs"),
    path.resolve(cwd, "..", "..", "industry-packs"),
  ]

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      logger.info(`[available-packs] packsDir 命中: ${candidate} (cwd=${cwd})`)
      return candidate
    }
  }
  logger.warn(`[available-packs] 所有候选路径均不存在，cwd=${cwd}，候选=${candidates.join(', ')}`)
  return candidates[candidates.length - 1]
}

// ─── manifest 读取 ────────────────────────────────────
function readPackManifest(packsDir: string, packId: string): Record<string, unknown> | null {
  const exts = [".yaml", ".yml", ".json"]
  for (const ext of exts) {
    const filePath = path.join(packsDir, packId, `manifest${ext}`)
    if (!fs.existsSync(filePath)) continue

    try {
      const raw = fs.readFileSync(filePath, "utf-8")
      if (ext === ".json") return JSON.parse(raw)

      // 动态 require yaml 以避免顶层 import 在极端环境下的解析问题
       
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- 有意的延迟加载，见上方注释
      const yaml = require("yaml")
      return yaml.parse(raw) as Record<string, unknown>
    } catch (err) {
      logger.warn(`[available-packs] 解析 manifest 失败 ${filePath}: ${(err as Error).message}`)
      return null
    }
  }
  logger.warn(`[available-packs] ${packId}: 未找到 manifest 文件 (已尝试 ${exts.join(', ')})`)
  return null
}

// ─── 字段提取 ─────────────────────────────────────────
// P3 修复（2026-07-30）：移除 "1.0.0" 默认 fallback，缺失时返回空字符串
//   原 default "1.0.0" 掩盖了 manifest 缺失 compatibleHermesApi/compatibleRuntimeApi 声明的问题，
//   让用户误以为包声明了 1.0.0 兼容性。改为空字符串后，前端 truthy check 会自动隐藏未声明字段。
function getApiVersionField(field: unknown): string {
  if (typeof field === "object" && field !== null) {
    const obj = field as Record<string, unknown>
    return String(obj.min || obj.version || "")
  }
  return String(field || "")
}

// ─── B8：清单签名校验（文件信任源；DB PackSigningKey 由安装器负责） ──
function loadTrustedKeys(packsDir: string): Map<string, string> {
  const keys = new Map<string, string>()
  const file = path.join(packsDir, "trusted-keys.json")
  if (!fs.existsSync(file)) return keys
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Array<{
      keyId?: string
      publicKey?: string
    }>
    for (const key of parsed) {
      if (key.keyId && key.publicKey) keys.set(key.keyId, key.publicKey)
    }
  } catch {
    // 信任文件损坏 → 返回空集合（包显示为未签名/签名异常，不阻断列表）
  }
  return keys
}

function verifyPackSignature(
  packsDir: string,
  packId: string,
  trustedKeys: Map<string, string>,
): { signed: boolean; valid: boolean; keyId: string | null } {
  try {
    const yamlPath = path.join(packsDir, packId, "manifest.yaml")
    const sigPath = path.join(packsDir, packId, "manifest.sig.json")
    if (!fs.existsSync(sigPath)) return { signed: false, valid: false, keyId: null }
    const signature = JSON.parse(fs.readFileSync(sigPath, "utf8")) as {
      keyId?: string
      signature?: string
      algorithm?: string
    }
    const keyId = signature.keyId ?? null
    const publicKey = keyId ? trustedKeys.get(keyId) : undefined
    if (!publicKey) return { signed: true, valid: false, keyId }
    const result = verifyManifestFileSignature({
      yamlBytes: fs.readFileSync(yamlPath),
      signature: signature as never,
      publicKeyPem: publicKey,
    })
    return { signed: true, valid: result.ok, keyId }
  } catch {
    return { signed: true, valid: false, keyId: null }
  }
}

// ─── 进程级缓存（PERF v3.44.00-dev） ──────────────────
// 行业包 manifest 不常变，每次扫描 readdirSync + readFileSync 会阻塞事件循环
// 缓存整个扫描结果（已解析的 AvailablePackSummary 列表），仅在 packsDir mtime 变化时失效
interface CachedScanResult {
  /** packsDir 路径（用于校验） */
  packsDir: string
  /** packsDir mtime，命中时无需重新扫描 */
  mtimeMs: number
  /** 已解析的 pack 列表 */
  available: AvailablePackSummary[]
  /** 缓存时的 source 标记 */
  source: string
}
let cachedScan: CachedScanResult | null = null

/** 执行一次完整扫描，返回 AvailablePackSummary 列表 */
function scanAllPacks(packsDir: string): AvailablePackSummary[] {
  const entries = fs.readdirSync(packsDir, { withFileTypes: true })
  logger.info(`[available-packs] 扫描目录 ${packsDir}，发现 ${entries.filter(e => e.isDirectory()).length} 个子目录`)

  const trustedKeys = loadTrustedKeys(packsDir)
  const available: AvailablePackSummary[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const packId = entry.name
    if (packId.startsWith(".") || packId === "node_modules") continue

    const manifest = readPackManifest(packsDir, packId)
    if (!manifest) continue

    const dir = (manifest.directory || {}) as Record<string, unknown>
    const skills = Array.isArray(dir.skills) ? dir.skills.length : 0
    const workflows = Array.isArray(dir.workflows) ? dir.workflows.length : 0
    const connectors = Array.isArray(dir.connectors) ? dir.connectors.length : 0
    const agents = Array.isArray(dir.agents) ? dir.agents.length : 0

    available.push({
      packId: String(manifest.packId || manifest.id || packId),
      packName: String(manifest.name || packId),
      version: String(manifest.version || "0.0.0"),
      description: String(manifest.description || ""),
      targetIndustry: String(manifest.industry || "general"),
      compatibleHermesApi: getApiVersionField(manifest.compatibleHermesApi),
      compatibleRuntimeApi: getApiVersionField(manifest.compatibleRuntimeApi),
      capabilityCount: skills + workflows + connectors,
      agentCount: agents,
      operationsCount: Array.isArray(manifest.operations) ? manifest.operations.length : 0,
      schemaTableCount: Array.isArray(manifest.schemaDeclarations)
        ? manifest.schemaDeclarations.length
        : 0,
      packType: manifest.packType === "official-plugin" ? "official-plugin" : "industry-pack",
      gics:
        manifest.gics && typeof manifest.gics === "object"
          ? (manifest.gics as {
              sector: string
              sectorName?: string
              industryGroup?: string
              vertical?: string
            })
          : null,
      signature: verifyPackSignature(packsDir, packId, trustedKeys),
      adminOnly: manifest.adminOnly === true,
    })
  }

  return available
}

// ─── GET /api/industry-packs/available ─────────────────
export const GET = withRBAC(async (_request: Request, _ctx: WorkspaceContext) => {
  let packsDir = ""

  // adminOnly 包过滤（2026-10-07）：营销工作室（/growth）未上线期间，
  // 纯模板资产包（manifest.adminOnly=true，如 ecommerce-performance / marketing-reference）
  // 仅对全局管理员（User.role === "admin"）可见，判定与 /growth layout 服务端门禁同源。
  // 缓存始终保留全量扫描结果，按请求方身份在响应前过滤，避免污染跨请求缓存。
  const session = await auth()
  const isGlobalAdmin = (session?.user as { role?: string } | undefined)?.role === "admin"
  const visiblePacks = (list: AvailablePackSummary[]): AvailablePackSummary[] => {
    // 库包不进插件列表（2026-10-28 验收反馈）：纯模板资产包（capabilityCount=0 且
    // agentCount=0，如 ecommerce-performance / marketing-reference）的能力消费面在
    // 内容工厂（template-pack-seed SYSTEM_PACK_CODES / 营销工作室），不是可安装插件
    // ——以「官方插件」身份陈列且可安装，控制台却全 0，属陈列错位。目录保留（seed
    // 依赖），仅从安装列表隐匿。
    const installable = list.filter((p) => p.capabilityCount > 0 || p.agentCount > 0)
    return isGlobalAdmin ? installable : installable.filter((p) => !p.adminOnly)
  }

  try {
    packsDir = resolvePacksDir()

    if (!fs.existsSync(packsDir)) {
      logger.warn(`[available-packs] packsDir 不存在: ${packsDir}`)
      return ApiResponse.ok({
        available: [],
        source: "filesystem",
        diagnostic: `packsDir not found: ${packsDir}`,
      })
    }

    // PERF(v3.44.00-dev): 缓存命中检查 —— mtime 未变直接复用
    if (cachedScan && cachedScan.packsDir === packsDir) {
      try {
        const currentMtime = statSyncSafe(packsDir)
        if (currentMtime !== null && currentMtime === cachedScan.mtimeMs) {
          return ApiResponse.ok({
            available: visiblePacks(cachedScan.available),
            source: cachedScan.source,
            cached: true, // 调试用：标识命中缓存
          })
        }
      } catch {
        // stat 失败，降级为重新扫描
      }
    }

    // 缓存未命中或 mtime 变化 → 完整扫描
    const scanned = scanAllPacks(packsDir)
    const mtimeMs = statSyncSafe(packsDir) ?? 0
    cachedScan = { packsDir, mtimeMs, available: scanned, source: "filesystem" }

    logger.info(`[available-packs] 成功返回 ${scanned.length} 个可用包: ${scanned.map(p => p.packId).join(', ')}`)
    return ApiResponse.ok({ available: visiblePacks(scanned), source: "filesystem" })
  } catch (error) {
    logger.error(`[available-packs] 未预期错误: ${(error as Error).message}`)
    return ApiResponse.error(
      `无法扫描行业包目录 (packsDir=${packsDir}): ${(error as Error).message}`,
      500
    )
  }
}, "VIEWER")

/** 安全 statSync，失败返回 null 而不抛异常（避免缓存命中路径上抛错） */
function statSyncSafe(filePath: string): number | null {
  try {
    return fs.statSync(filePath).mtimeMs
  } catch {
    return null
  }
}