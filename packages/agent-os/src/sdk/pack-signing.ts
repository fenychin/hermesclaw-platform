/**
 * Pack 清单签名（B5）—— Ed25519 detached signature
 *
 * 设计：签名覆盖 **manifest.yaml 原始文件字节的 SHA-256**，签名块独立存放于
 * `industry-packs/<packId>/manifest.sig.json`，不修改 YAML 本身。
 *
 * 优点：
 *   - 安装期无需重放 YAML 解析/编译（compilePackManifest 会扩展 manifest，字节不一致）；
 *   - 对 manifest.yaml 任意字节变化（含注释/顺序）敏感，篡改必失败；
 *   - 私钥不进入仓库（`.keys/` gitignore），公钥通过 trusted-keys / DB 登记。
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto"

export const PACK_SIGNATURE_FILE = "manifest.sig.json"
export const PACK_SIGNATURE_ALGORITHM = "ed25519"

export interface PackManifestSignature {
  algorithm: "ed25519"
  keyId: string
  /** base64 编码的 detached signature */
  signature: string
  signedAt?: string
}

export interface VerifyManifestSignatureInput {
  yamlBytes: Buffer | string
  signature: PackManifestSignature
  publicKeyPem: string
}

/** 计算 manifest.yaml 原始字节的 SHA-256（hex）。 */
export function computeManifestHash(yamlBytes: Buffer | string): string {
  return createHash("sha256").update(yamlBytes).digest("hex")
}

/** 生成签名块（供 `pnpm packs:sign` 使用）。 */
export function signManifestFile(input: {
  yamlBytes: Buffer | string
  privateKeyPem: string
  keyId: string
  signedAt?: string
}): PackManifestSignature {
  const hash = computeManifestHash(input.yamlBytes)
  const privateKey = createPrivateKey(input.privateKeyPem)
  const signature = cryptoSign(null, Buffer.from(hash, "utf8"), privateKey).toString("base64")
  return {
    algorithm: PACK_SIGNATURE_ALGORITHM,
    keyId: input.keyId,
    signature,
    signedAt: input.signedAt ?? new Date().toISOString(),
  }
}

/** 验证 detached signature 是否匹配 manifest.yaml 字节与公钥。 */
export function verifyManifestFileSignature(input: VerifyManifestSignatureInput): {
  ok: boolean
  reason?: string
  manifestHash: string
} {
  const manifestHash = computeManifestHash(input.yamlBytes)
  if (input.signature.algorithm !== PACK_SIGNATURE_ALGORITHM) {
    return { ok: false, reason: `不支持的签名算法：${input.signature.algorithm}`, manifestHash }
  }
  if (!input.signature.signature || !input.signature.keyId) {
    return { ok: false, reason: "签名块缺少 signature/keyId", manifestHash }
  }
  try {
    const publicKey = createPublicKey(input.publicKeyPem)
    const ok = cryptoVerify(
      null,
      Buffer.from(manifestHash, "utf8"),
      publicKey,
      Buffer.from(input.signature.signature, "base64"),
    )
    return ok
      ? { ok: true, manifestHash }
      : { ok: false, reason: "签名校验失败（manifest 被篡改或公钥不匹配）", manifestHash }
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "签名解析失败",
      manifestHash,
    }
  }
}
