/**
 * B5：Pack 清单签名校验（宿主侧）
 *
 * 信任源（按优先级）：
 *   1. 环境变量 ORRIX_PACK_TRUSTED_KEYS_JSON（JSON 数组 [{ keyId, publicKey }]）
 *   2. industry-packs/trusted-keys.json（仓库内官方 dev/运营公钥）
 *   3. DB `PackSigningKey`（status=active，运营期密钥轮换）
 *
 * 模式（ORRIX_PACK_SIGNATURE_MODE）：
 *   - off     跳过校验
 *   - warn    未签名/验签失败仅告警（默认，兼容存量未签名包）
 *   - require 未签名/验签失败 → 安装失败（生产建议）
 */
import fs from "fs"
import path from "path"

export type PackSignatureMode = "off" | "warn" | "require"

export interface TrustedPackKey {
  keyId: string
  publicKey: string
  source: "env" | "file" | "db"
}

export interface PackSignatureVerification {
  mode: PackSignatureMode
  signed: boolean
  valid: boolean
  keyId?: string
  manifestHash?: string
  reason?: string
  /** 原始签名块 JSON（写入安装记录 signature 列） */
  signatureJson?: string
}

export function getPackSignatureMode(): PackSignatureMode {
  const raw = (process.env.ORRIX_PACK_SIGNATURE_MODE || "warn").toLowerCase()
  return raw === "off" || raw === "require" ? raw : "warn"
}

/** 包根目录探测（与 pack-module-loader resolvePackRoot 同源：cwd 三候选）。 */
function resolvePackRoot(packId: string): string {
  const candidates = [
    path.join(process.cwd(), "industry-packs"),
    path.resolve(process.cwd(), "..", "industry-packs"),
    path.resolve(process.cwd(), "..", "..", "industry-packs"),
  ]
  const base = candidates.find((c) => fs.existsSync(c)) ?? candidates[candidates.length - 1]
  return path.join(base, packId)
}

function loadEnvKeys(): TrustedPackKey[] {
  const raw = process.env.ORRIX_PACK_TRUSTED_KEYS_JSON
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as Array<{ keyId?: string; publicKey?: string }>
    return parsed
      .filter((k) => k.keyId && k.publicKey)
      .map((k) => ({ keyId: k.keyId!, publicKey: k.publicKey!, source: "env" as const }))
  } catch {
    return []
  }
}

function loadFileKeys(): TrustedPackKey[] {
  const candidates = [
    path.join(process.cwd(), "industry-packs", "trusted-keys.json"),
    path.resolve(process.cwd(), "..", "industry-packs", "trusted-keys.json"),
    path.resolve(process.cwd(), "..", "..", "industry-packs", "trusted-keys.json"),
  ]
  const file = candidates.find((c) => fs.existsSync(c))
  if (!file) return []
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Array<{
      keyId?: string
      publicKey?: string
    }>
    return parsed
      .filter((k) => k.keyId && k.publicKey)
      .map((k) => ({ keyId: k.keyId!, publicKey: k.publicKey!, source: "file" as const }))
  } catch {
    return []
  }
}

/** 解析信任公钥集合（keyId → pem）。同 keyId 时 env 覆盖 file / db。 */
export async function resolveTrustedPackKeys(
  db?: { packSigningKey?: { findMany: (args: unknown) => Promise<unknown[]> } },
): Promise<Map<string, TrustedPackKey>> {
  const keys = new Map<string, TrustedPackKey>()
  for (const key of loadFileKeys()) keys.set(key.keyId, key)
  if (db?.packSigningKey) {
    try {
      const dbKeys = (await db.packSigningKey.findMany({
        where: { status: "active" },
        select: { keyName: true, publicKey: true },
      })) as Array<{ keyName: string; publicKey: string }>
      for (const k of dbKeys) {
        keys.set(k.keyName, { keyId: k.keyName, publicKey: k.publicKey, source: "db" })
      }
    } catch {
      // DB 不可用时忽略（env/file 仍生效）
    }
  }
  for (const key of loadEnvKeys()) keys.set(key.keyId, key)
  return keys
}

/** 读取包内 detached signature（缺失 = 未签名）。 */
export function readPackManifestSignature(packId: string): {
  yamlBytes: Buffer
  signature: unknown | null
} {
  const root = resolvePackRoot(packId)
  const yamlPath = path.join(root, "manifest.yaml")
  const sigPath = path.join(root, "manifest.sig.json")
  if (!fs.existsSync(yamlPath)) throw new Error(`manifest.yaml 不存在：${packId}`)
  const yamlBytes = fs.readFileSync(yamlPath)
  const signature = fs.existsSync(sigPath)
    ? JSON.parse(fs.readFileSync(sigPath, "utf8"))
    : null
  return { yamlBytes, signature }
}

/**
 * 校验包清单签名（安装期调用）。
 * 注意：校验对象是**磁盘上的 manifest.yaml 原始字节**，与 compilePackManifest 的 enriched 对象无关。
 */
export async function verifyInstalledPackSignature(
  packId: string,
  db?: { packSigningKey?: { findMany: (args: unknown) => Promise<unknown[]> } },
): Promise<PackSignatureVerification> {
  const mode = getPackSignatureMode()
  if (mode === "off") return { mode, signed: false, valid: true }

  // 包目录/manifest 不在磁盘时（如单测用虚拟 pack、或运行期包已被移除），
  // 验签降级为“未签名”而不是抛错：warn 模式只告警，require 模式才拒绝安装。
  let yamlBytes: Buffer
  let signature: unknown
  try {
    const read = readPackManifestSignature(packId)
    yamlBytes = read.yamlBytes
    signature = read.signature
  } catch (error) {
    return {
      mode,
      signed: false,
      valid: false,
      reason: `无法读取包清单（${error instanceof Error ? error.message : String(error)}）`,
    }
  }

  if (!signature) {
    return { mode, signed: false, valid: false, reason: "manifest.sig.json 缺失（未签名）" }
  }
  if (
    typeof signature !== "object" ||
    signature === null ||
    !("keyId" in signature) ||
    !("signature" in signature)
  ) {
    return { mode, signed: true, valid: false, reason: "manifest.sig.json 结构非法" }
  }

  const sig = signature as { keyId: string; signature: string; algorithm?: string }
  const keys = await resolveTrustedPackKeys(db)
  const trusted = keys.get(sig.keyId)
  if (!trusted) {
    return {
      mode,
      signed: true,
      valid: false,
      keyId: sig.keyId,
      reason: `签名公钥未登记：${sig.keyId}`,
      signatureJson: JSON.stringify(signature),
    }
  }

  const { verifyManifestFileSignature } = await import("@orrix/agent-os/sdk")
  const result = verifyManifestFileSignature({
    yamlBytes,
    signature: sig as never,
    publicKeyPem: trusted.publicKey,
  })
  return {
    mode,
    signed: true,
    valid: result.ok,
    keyId: sig.keyId,
    manifestHash: result.manifestHash,
    reason: result.reason,
    signatureJson: JSON.stringify(signature),
  }
}
