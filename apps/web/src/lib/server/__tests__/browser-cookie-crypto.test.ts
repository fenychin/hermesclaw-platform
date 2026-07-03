// @vitest-environment node
import { describe, it, expect } from "vitest"
import {
  encryptCookies,
  decryptCookies,
  deriveWorkspaceKey,
  COOKIE_CRYPTO_META,
} from "../browser-cookie-crypto"

describe("browser-cookie-crypto — workspace key 派生", () => {
  it("同一 workspaceId 派生同样的 key", () => {
    const a = deriveWorkspaceKey("ws-A")
    const b = deriveWorkspaceKey("ws-A")
    expect(a.equals(b)).toBe(true)
    expect(a.length).toBe(COOKIE_CRYPTO_META.keyLength) // 32 字节
  })

  it("不同 workspaceId 派生不同的 key", () => {
    const a = deriveWorkspaceKey("ws-A")
    const b = deriveWorkspaceKey("ws-B")
    expect(a.equals(b)).toBe(false)
  })

  it("key 与 workspaceId 之间没有任何反向可推关系（防止 key 长度泄露 workspaceId）", () => {
    expect(deriveWorkspaceKey("").length).toBe(32)
    expect(deriveWorkspaceKey("x".repeat(10000)).length).toBe(32)
  })
})

describe("browser-cookie-crypto — encrypt/decrypt round-trip", () => {
  it("基本 round-trip：encrypt → decrypt 还原原文", () => {
    const plaintext = "session=abc123; csrf=xyz789"
    const cipher = encryptCookies(plaintext, "ws-1")
    expect(cipher).not.toContain(plaintext)
    expect(decryptCookies(cipher, "ws-1")).toBe(plaintext)
  })

  it("每次加密输出不同（IV 随机）", () => {
    const plaintext = "session=abc"
    const c1 = encryptCookies(plaintext, "ws-1")
    const c2 = encryptCookies(plaintext, "ws-1")
    const c3 = encryptCookies(plaintext, "ws-1")
    expect(c1).not.toBe(c2)
    expect(c2).not.toBe(c3)
    expect(c1).not.toBe(c3)
    // 但都能解出同一原文
    expect(decryptCookies(c1, "ws-1")).toBe(plaintext)
    expect(decryptCookies(c2, "ws-1")).toBe(plaintext)
    expect(decryptCookies(c3, "ws-1")).toBe(plaintext)
  })

  it("空字符串 round-trip", () => {
    const cipher = encryptCookies("", "ws-1")
    expect(decryptCookies(cipher, "ws-1")).toBe("")
  })

  it("超长 plaintext round-trip（10KB 接近单 profile cookie 上限）", () => {
    const plaintext = "x".repeat(10_000)
    const cipher = encryptCookies(plaintext, "ws-1")
    expect(decryptCookies(cipher, "ws-1")).toBe(plaintext)
  })

  it("中文 / emoji / 换行 round-trip", () => {
    const plaintext = "🍪=chinese; 名称=Müller; \n新行=yes\t制表符=ok"
    const cipher = encryptCookies(plaintext, "ws-1")
    expect(decryptCookies(cipher, "ws-1")).toBe(plaintext)
  })
})

describe("browser-cookie-crypto — 跨 workspace 隔离", () => {
  it("用错的 workspaceId 解密必然抛错（authTag 校验失败）", () => {
    const plaintext = "session=secret"
    const cipher = encryptCookies(plaintext, "ws-A")
    // 即使 workspaceA 创建的密文，用 workspaceB 的 key 必然失败
    expect(() => decryptCookies(cipher, "ws-B")).toThrow()
    expect(() => decryptCookies(cipher, "ws-other")).toThrow()
    // 空 workspaceId 也应失败（防止 caller 漏传参数）
    expect(() => decryptCookies(cipher, "")).toThrow()
  })

  it("同 workspaceId 不同大小写视为不同 key（避免大小写绕过隔离）", () => {
    const plaintext = "session=secret"
    const cipher = encryptCookies(plaintext, "WS-A")
    expect(decryptCookies(cipher, "WS-A")).toBe(plaintext)
    expect(() => decryptCookies(cipher, "ws-a")).toThrow()
  })
})

describe("browser-cookie-crypto — 完整性 / tamper 检测", () => {
  it("篡改密文后解密必然抛错（GCM authTag 校验）", () => {
    const plaintext = "session=secret"
    const cipher = encryptCookies(plaintext, "ws-1")
    const buf = Buffer.from(cipher, "base64")
    // 翻转最后 1 字节（属于 ciphertext 区域）
    buf[buf.length - 1] = buf[buf.length - 1] ^ 0xff
    const tampered = buf.toString("base64")
    expect(() => decryptCookies(tampered, "ws-1")).toThrow()
  })

  it("篡改 IV 后解密必然抛错", () => {
    const plaintext = "session=secret"
    const cipher = encryptCookies(plaintext, "ws-1")
    const buf = Buffer.from(cipher, "base64")
    // 翻转 IV 第 1 字节
    buf[0] = buf[0] ^ 0xff
    const tampered = buf.toString("base64")
    expect(() => decryptCookies(tampered, "ws-1")).toThrow()
  })

  it("篡改 authTag 后解密必然抛错", () => {
    const plaintext = "session=secret"
    const cipher = encryptCookies(plaintext, "ws-1")
    const buf = Buffer.from(cipher, "base64")
    // 翻转 authTag 第 1 字节
    buf[12] = buf[12] ^ 0xff
    const tampered = buf.toString("base64")
    expect(() => decryptCookies(tampered, "ws-1")).toThrow()
  })

  it("密文长度 < 28 字节（IV + authTag）时抛错", () => {
    // 28 字节以下的 base64 解码后无法凑齐 IV+tag
    expect(() => decryptCookies("AAAA", "ws-1")).toThrow()
    expect(() => decryptCookies("", "ws-1")).toThrow()
  })

  it("非法 base64 输入抛错", () => {
    // base64 解码不会抛错，但内容短于 28 字节会触发长度校验
    expect(() => decryptCookies("not_base64!@#", "ws-1")).toThrow()
  })
})