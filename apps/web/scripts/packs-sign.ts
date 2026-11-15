/**
 * B5 签名工具：为行业包 manifest.yaml 生成 detached Ed25519 签名
 * （industry-packs/<packId>/manifest.sig.json）
 *
 * 用法：
 *   pnpm packs:sign                       # 为全部含 manifest.yaml 的包签名
 *   pnpm packs:sign --pack content-factory
 *   ORRIX_PACK_SIGNING_KEY_FILE=.keys/orrix-dev-ed25519.pem pnpm packs:sign
 *
 * 私钥来源：ORRIX_PACK_SIGNING_KEY_FILE（PEM 文件路径）或 ORRIX_PACK_SIGNING_KEY（PEM 内容）。
 * keyId：ORRIX_PACK_SIGNING_KEY_ID（默认 orrix-dev-2026）。
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { signManifestFile, PACK_SIGNATURE_FILE } from "@orrix/agent-os/sdk"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..")
const packsDir = path.join(repoRoot, "industry-packs")
const keyFile = process.env.ORRIX_PACK_SIGNING_KEY_FILE
  ? path.resolve(repoRoot, process.env.ORRIX_PACK_SIGNING_KEY_FILE)
  : path.join(repoRoot, ".keys", "orrix-dev-ed25519.pem")
const keyId = process.env.ORRIX_PACK_SIGNING_KEY_ID || "orrix-dev-2026"

const filterArgIndex = process.argv.indexOf("--pack")
const filter = filterArgIndex >= 0 ? process.argv[filterArgIndex + 1] : undefined

function resolvePrivateKey(): string {
  const inline = process.env.ORRIX_PACK_SIGNING_KEY
  if (inline) return inline.replace(/\\n/g, "\n")
  if (!fs.existsSync(keyFile)) {
    throw new Error(
      `私钥不存在：${path.relative(repoRoot, keyFile)}（可用 node scripts/packs/generate-dev-key.mjs 生成，或设置 ORRIX_PACK_SIGNING_KEY_FILE）`,
    )
  }
  return fs.readFileSync(keyFile, "utf8")
}

const privateKeyPem = resolvePrivateKey()
const packIds = fs
  .readdirSync(packsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((id) => !filter || id === filter)
  .filter((id) => fs.existsSync(path.join(packsDir, id, "manifest.yaml")))

if (packIds.length === 0) {
  console.error("❌ 没有可签名的包（缺少 manifest.yaml）")
  process.exit(1)
}

for (const packId of packIds) {
  const yamlPath = path.join(packsDir, packId, "manifest.yaml")
  const sig = signManifestFile({
    yamlBytes: fs.readFileSync(yamlPath),
    privateKeyPem,
    keyId,
  })
  const outPath = path.join(packsDir, packId, PACK_SIGNATURE_FILE)
  fs.writeFileSync(outPath, `${JSON.stringify(sig, null, 2)}\n`, "utf8")
  console.log(`✅ 已签名 ${packId}（keyId=${keyId}）→ ${path.relative(repoRoot, outPath)}`)
}
