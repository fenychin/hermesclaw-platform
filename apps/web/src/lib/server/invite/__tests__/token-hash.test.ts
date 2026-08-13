/**
 * token-hash.ts 单元测试（Stage 2 P0）
 *
 * 覆盖：
 *   - generateRawToken 长度、熵、唯一性
 *   - hashToken 确定性 + sha256 hex 输出
 *   - safeEqualTokenHash：相同 / 不同 / 不同长度 / 非字符串
 *   - fingerprintEmail：规范化 + 确定性
 */

import { describe, it, expect } from "vitest"
import {
  generateRawToken,
  hashToken,
  safeEqualTokenHash,
  fingerprintEmail,
  RAW_TOKEN_BYTE_LENGTH,
  RAW_TOKEN_ENCODING,
} from "../token-hash"

describe("generateRawToken", () => {
  it("长度符合 base64url 编码预期", () => {
    const t = generateRawToken()
    // 32 bytes → ceil(32 * 4 / 3) = 43 chars (无 padding)
    expect(t.length).toBeGreaterThanOrEqual(20)
    expect(typeof t).toBe("string")
  })
  it("每次生成不重复", () => {
    const set = new Set<string>()
    for (let i = 0; i < 100; i++) set.add(generateRawToken())
    expect(set.size).toBe(100)
  })
  it("base64url 字符集", () => {
    const t = generateRawToken()
    expect(/^[A-Za-z0-9_-]+$/.test(t)).toBe(true)
  })
  it("常量值合理", () => {
    expect(RAW_TOKEN_BYTE_LENGTH).toBe(32)
    expect(RAW_TOKEN_ENCODING).toBe("base64url")
  })
})

describe("hashToken", () => {
  it("sha256 hex 输出 64 字符", () => {
    const h = hashToken("test-input")
    expect(h).toMatch(/^[0-9a-f]{64}$/)
  })
  it("确定性", () => {
    expect(hashToken("a")).toBe(hashToken("a"))
  })
  it("不同输入产生不同 hash", () => {
    expect(hashToken("a")).not.toBe(hashToken("b"))
  })
  it("与 rawToken 不相同（避免 hash 即 token）", () => {
    const raw = "raw-token-123"
    expect(hashToken(raw)).not.toBe(raw)
  })
})

describe("safeEqualTokenHash", () => {
  it("相同 → true", () => {
    const h = hashToken("x")
    expect(safeEqualTokenHash(h, h)).toBe(true)
  })
  it("不同 hash → false", () => {
    expect(safeEqualTokenHash(hashToken("a"), hashToken("b"))).toBe(false)
  })
  it("不同长度 → false", () => {
    expect(safeEqualTokenHash("a", "aa")).toBe(false)
  })
  it("非字符串 → false", () => {
    expect(safeEqualTokenHash(null as any, "abc")).toBe(false)
    expect(safeEqualTokenHash(undefined as any, "abc")).toBe(false)
    expect(safeEqualTokenHash("abc", 123 as any)).toBe(false)
  })
})

describe("fingerprintEmail", () => {
  it("sha256 hex 输出 64 字符", () => {
    const f = fingerprintEmail("foo@bar.com")
    expect(f).toMatch(/^[0-9a-f]{64}$/)
  })
  it("trim + toLowerCase 规范化", () => {
    expect(fingerprintEmail("  Foo@Bar.COM ")).toBe(fingerprintEmail("foo@bar.com"))
  })
  it("不同 email 不同指纹", () => {
    expect(fingerprintEmail("a@x.com")).not.toBe(fingerprintEmail("b@x.com"))
  })
  it("normalizeEmail 层面 idempotent（不是 hash 层面）", () => {
    // fingerprintEmail = sha256(normalize(email))，对同一规范化 email 永远一致
    const a = fingerprintEmail("test@example.com")
    const b = fingerprintEmail("  TEST@Example.com ")
    expect(a).toBe(b)
    // 不要求 hash(hash(x)) === hash(x)
    expect(fingerprintEmail(a)).not.toBe(a)
  })
})

describe("End-to-end: generateRawToken → hashToken → safeEqualTokenHash", () => {
  it("生成的 raw token 哈希后可被比对识别", () => {
    const raw = generateRawToken()
    const stored = hashToken(raw)
    const lookupHash = hashToken(raw)
    expect(safeEqualTokenHash(stored, lookupHash)).toBe(true)
  })
  it("不同 raw token 不匹配", () => {
    const rawA = generateRawToken()
    const rawB = generateRawToken()
    expect(safeEqualTokenHash(hashToken(rawA), hashToken(rawB))).toBe(false)
  })
})