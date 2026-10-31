import { describe, it, expect } from "vitest"
import {
  PackConsoleNotFoundError,
  getPackConsoleDetail,
  type PackConsoleDeps,
} from "../pack-console-service"

const fakeSignature = async () => ({
  mode: "warn" as const,
  signed: true,
  valid: true,
  keyId: "test-key",
  manifestHash: "a".repeat(64),
})

const noInstallation: PackConsoleDeps["getInstallation"] = async () => null

describe("B11 pack console service", () => {
  it("返回官方包的控制台数据（operations / schema / 签名）", async () => {
    // Beta（外贸发行版）官方包集合：content-factory 属 B3.2 包化迁移产物未随回迁
    const detail = await getPackConsoleDetail("foreign-trade", "ws-test", {
      getInstallation: noInstallation,
      verifySignature: fakeSignature,
    })
    expect(detail.manifest.version).toBe("1.3.0")
    expect(detail.operations.length).toBeGreaterThan(0)
    expect(detail.schemaTables.length).toBeGreaterThan(0)
    expect(detail.signature.valid).toBe(true)
    expect(detail.installation).toBeNull()
  })

  it("未知包号 → PackConsoleNotFoundError", async () => {
    await expect(
      getPackConsoleDetail("no-such-pack", "ws-test", {
        getInstallation: noInstallation,
        verifySignature: fakeSignature,
      }),
    ).rejects.toBeInstanceOf(PackConsoleNotFoundError)
  })
})
