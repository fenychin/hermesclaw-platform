/**
 * B5：官方行业包清单签名校验测试（真实 manifest.sig.json + trusted-keys.json）
 */
import { describe, it, expect } from "vitest"
import {
  getPackSignatureMode,
  verifyInstalledPackSignature,
} from "../lib/server/pack-signing-service"

describe("B5 pack manifest signature (official packs)", () => {
  it("默认签名模式为 warn（生产建议 require）", () => {
    delete process.env.ORRIX_PACK_SIGNATURE_MODE
    expect(getPackSignatureMode()).toBe("warn")
    process.env.ORRIX_PACK_SIGNATURE_MODE = "require"
    expect(getPackSignatureMode()).toBe("require")
    delete process.env.ORRIX_PACK_SIGNATURE_MODE
  })

  it("off 模式跳过校验（兼容未签名存量包）", async () => {
    process.env.ORRIX_PACK_SIGNATURE_MODE = "off"
    try {
      const result = await verifyInstalledPackSignature("foreign-trade")
      expect(result.mode).toBe("off")
      expect(result.valid).toBe(true)
    } finally {
      delete process.env.ORRIX_PACK_SIGNATURE_MODE
    }
  })

  for (const packId of ["foreign-trade", "content-factory", "industry-intelligence"]) {
    it(`${packId} 官方签名可通过 trusted-keys 校验`, async () => {
      const result = await verifyInstalledPackSignature(packId)
      expect(result.signed).toBe(true)
      expect(result.valid).toBe(true)
      expect(result.keyId).toBe("orrix-dev-2026")
      expect(result.manifestHash).toMatch(/^[a-f0-9]{64}$/)
    })
  }
})
