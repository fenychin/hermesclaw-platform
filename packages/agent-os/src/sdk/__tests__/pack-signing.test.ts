import { describe, it, expect } from "vitest"
import { generateKeyPairSync } from "node:crypto"
import {
  computeManifestHash,
  signManifestFile,
  verifyManifestFileSignature,
  PACK_SIGNATURE_ALGORITHM,
} from "../pack-signing"

function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  }
}

describe("B5 pack manifest detached signature", () => {
  const yamlBytes = Buffer.from("packId: demo\nversion: 1.0.0\n", "utf8")
  const keys = makeKeyPair()

  it("签名后可验证，hash 稳定", () => {
    const sig = signManifestFile({ yamlBytes, privateKeyPem: keys.privateKeyPem, keyId: "test-key" })
    expect(sig.algorithm).toBe(PACK_SIGNATURE_ALGORITHM)
    expect(sig.keyId).toBe("test-key")
    const verified = verifyManifestFileSignature({
      yamlBytes,
      signature: sig,
      publicKeyPem: keys.publicKeyPem,
    })
    expect(verified.ok).toBe(true)
    expect(verified.manifestHash).toBe(computeManifestHash(yamlBytes))
  })

  it("manifest 字节被篡改 → 验签失败", () => {
    const sig = signManifestFile({ yamlBytes, privateKeyPem: keys.privateKeyPem, keyId: "test-key" })
    const tampered = Buffer.from("packId: demo\nversion: 9.9.9\n", "utf8")
    const verified = verifyManifestFileSignature({
      yamlBytes: tampered,
      signature: sig,
      publicKeyPem: keys.publicKeyPem,
    })
    expect(verified.ok).toBe(false)
  })

  it("公钥不匹配 → 验签失败", () => {
    const other = makeKeyPair()
    const sig = signManifestFile({ yamlBytes, privateKeyPem: keys.privateKeyPem, keyId: "test-key" })
    const verified = verifyManifestFileSignature({
      yamlBytes,
      signature: sig,
      publicKeyPem: other.publicKeyPem,
    })
    expect(verified.ok).toBe(false)
  })

  it("缺少 signature/keyId → 结构校验失败", () => {
    const verified = verifyManifestFileSignature({
      yamlBytes,
      signature: { algorithm: "ed25519", keyId: "", signature: "" } as never,
      publicKeyPem: keys.publicKeyPem,
    })
    expect(verified.ok).toBe(false)
  })
})
