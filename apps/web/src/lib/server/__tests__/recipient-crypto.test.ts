// @vitest-environment node
/**
 * Recipient Crypto 单测（Stage 1 P1 PII 整改）
 *
 * 覆盖：
 *   1. encrypt + decrypt 往返
 *   2. IV 每次随机（密文不重复）
 *   3. authTag 校验：篡改密文 → decrypt throw
 *   4. 缺 INVITE_RECIPIENT_KEY → encrypt/decrypt throw
 *   5. 批量加解密
 *   6. 版本号校验
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest"
import {
  encryptRecipient,
  decryptRecipient,
  encryptRecipientBatch,
  decryptRecipientBatch,
  isRecipientCryptoConfigured,
  resetRecipientCryptoCache,
} from "@/lib/server/invite/recipient-crypto"

const TEST_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

describe("Recipient Crypto (PII 整改)", () => {
  beforeEach(() => {
    process.env.INVITE_RECIPIENT_KEY = TEST_KEY
    resetRecipientCryptoCache()
  })

  afterEach(() => {
    delete process.env.INVITE_RECIPIENT_KEY
    resetRecipientCryptoCache()
  })

  it("encrypt + decrypt 往返保持原文", () => {
    const email = "Alice.Test@Example.com"
    const encrypted = encryptRecipient(email)
    const decrypted = decryptRecipient(encrypted)
    expect(decrypted).toBe(email)
  })

  it("每次 encrypt 的密文都不同（IV 随机）", () => {
    const email = "fixed@email.com"
    const a = encryptRecipient(email)
    const b = encryptRecipient(email)
    const c = encryptRecipient(email)
    expect(a).not.toBe(b)
    expect(b).not.toBe(c)
    // 但三个都能 decrypt 回原文
    expect(decryptRecipient(a)).toBe(email)
    expect(decryptRecipient(b)).toBe(email)
    expect(decryptRecipient(c)).toBe(email)
  })

  it("authTag 校验：篡改密文 → decrypt throw", () => {
    const email = "secure@test.com"
    const encrypted = encryptRecipient(email)
    // 篡改 ciphertext 部分（最后 5 字节）
    const buf = Buffer.from(encrypted, "base64")
    buf[buf.length - 1] = (buf[buf.length - 1] ?? 0) ^ 0xff
    buf[buf.length - 2] = (buf[buf.length - 2] ?? 0) ^ 0x55
    const tampered = buf.toString("base64")

    expect(() => decryptRecipient(tampered)).toThrow(/auth tag mismatch/)
  })

  it("authTag 校验：篡改 IV → decrypt throw", () => {
    const email = "secure@test.com"
    const encrypted = encryptRecipient(email)
    const buf = Buffer.from(encrypted, "base64")
    // 篡改 IV 第一个字节
    buf[0] = (buf[0] ?? 0) ^ 0x80
    const tampered = buf.toString("base64")

    expect(() => decryptRecipient(tampered)).toThrow()
  })

  it("缺 INVITE_RECIPIENT_KEY 时 encrypt throw（不静默降级）", () => {
    delete process.env.INVITE_RECIPIENT_KEY
    resetRecipientCryptoCache()

    expect(() => encryptRecipient("test@x.com")).toThrow(
      /INVITE_RECIPIENT_KEY 未配置/,
    )
  })

  it("缺 INVITE_RECIPIENT_KEY 时 decrypt throw", () => {
    // 先用 key 加密
    const encrypted = encryptRecipient("test@x.com")

    delete process.env.INVITE_RECIPIENT_KEY
    resetRecipientCryptoCache()

    expect(() => decryptRecipient(encrypted)).toThrow(
      /INVITE_RECIPIENT_KEY 未配置/,
    )
  })

  it("非法长度的 KEY（< 32 字节）throw", () => {
    process.env.INVITE_RECIPIENT_KEY = "short"
    resetRecipientCryptoCache()

    expect(() => encryptRecipient("x@y.com")).toThrow(
      /至少需要 32 字节/,
    )
  })

  it("batch 加密 + 解密：往返保持原文顺序", () => {
    const emails = [
      "alice@example.com",
      "Bob@EXAMPLE.com",
      "carol@example.org",
    ]
    const encrypted = encryptRecipientBatch(emails)
    const decrypted = decryptRecipientBatch(encrypted)
    expect(decrypted).toEqual(emails)
  })

  it("batch 加密：每次密文都不同", () => {
    const emails = ["a@x.com", "b@x.com"]
    const a = encryptRecipientBatch(emails)
    const b = encryptRecipientBatch(emails)
    expect(a).not.toBe(b)
  })

  it("batch 解密版本校验", () => {
    // 手动构造 v=0 的旧格式
    const oldFormat = JSON.stringify({ v: 0, items: ["encrypted"] })
    expect(() => decryptRecipientBatch(oldFormat)).toThrow(
      /Unsupported recipient batch version/,
    )
  })

  it("isRecipientCryptoConfigured: 已配置 / 未配置", () => {
    expect(isRecipientCryptoConfigured()).toBe(true)
    delete process.env.INVITE_RECIPIENT_KEY
    resetRecipientCryptoCache()
    expect(isRecipientCryptoConfigured()).toBe(false)
  })

  it("特殊字符邮箱：能正常加解密", () => {
    const emails = [
      "user+tag@sub.domain.com",
      "测试@例え.jp",
      "x.x.x@x.x.x.x.x",
    ]
    for (const email of emails) {
      const enc = encryptRecipient(email)
      const dec = decryptRecipient(enc)
      expect(dec).toBe(email)
    }
  })

  it("非 base64 输入 throw", () => {
    expect(() => decryptRecipient("not-base64-!!!")).toThrow()
  })
})