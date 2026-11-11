/**
 * B5：生成 ORRIX 官方包开发签名密钥（仅用于基线仓库验签；运营期请替换为企业自有密钥）
 *
 * 产物：
 *   .keys/orrix-dev-ed25519.pem         私钥（gitignore，绝不提交）
 *   industry-packs/trusted-keys.json    公钥登记（提交，验签信任源之一）
 *
 * 用法：node scripts/packs/generate-dev-key.mjs
 */
import fs from "node:fs"
import path from "node:path"
import { generateKeyPairSync } from "node:crypto"
import { fileURLToPath } from "node:url"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const keyId = process.env.ORRIX_PACK_SIGNING_KEY_ID || "orrix-dev-2026"
const keyDir = path.join(repoRoot, ".keys")
const privateKeyPath = path.join(keyDir, "orrix-dev-ed25519.pem")
const trustedKeysPath = path.join(repoRoot, "industry-packs", "trusted-keys.json")

fs.mkdirSync(keyDir, { recursive: true })

const { publicKey, privateKey } = generateKeyPairSync("ed25519")
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString()
const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()

fs.writeFileSync(privateKeyPath, privateKeyPem, { encoding: "utf8", mode: 0o600 })

let trusted = []
if (fs.existsSync(trustedKeysPath)) {
  try {
    trusted = JSON.parse(fs.readFileSync(trustedKeysPath, "utf8"))
  } catch {
    trusted = []
  }
}
trusted = trusted.filter((k) => k.keyId !== keyId)
trusted.push({
  keyId,
  algorithm: "ed25519",
  publicKey: publicKeyPem,
  note: "ORRIX OS 基线开发签名密钥；生产部署请替换为企业自有密钥（DB PackSigningKey 或 ORRIX_PACK_TRUSTED_KEYS_JSON）",
})
fs.writeFileSync(trustedKeysPath, `${JSON.stringify(trusted, null, 2)}\n`, "utf8")

console.log(`✅ 已生成开发密钥 keyId=${keyId}`)
console.log(`   私钥：${path.relative(repoRoot, privateKeyPath)}（gitignore）`)
console.log(`   公钥：${path.relative(repoRoot, trustedKeysPath)}`)
