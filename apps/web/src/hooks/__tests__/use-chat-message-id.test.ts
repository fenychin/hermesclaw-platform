// @vitest-environment jsdom
/**
 * L7 修复回归测试：messageId 必须带 `msg-` 前缀 + UUID，禁止纯时间戳
 *
 * 背景：修复前 useChat.ts 用 `Date.now().toString()` 与 `(Date.now() + 1).toString()` 生成 messageId，
 *   1) 无前缀 — 与服务端 `msg-${UUID}` 约定不一致，回放/对账无法识别来源
 *   2) 同毫秒并发冲突 — Date.now()+1 仅隔 1ms，快速发消息可能撞 ID
 *   3) 可猜可伪造 — 纯时间戳不防碰撞
 *
 * 修复后：统一用 `genMessageId() => \`msg-${crypto.randomUUID()}\``
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { genMessageId } from "../useChat"

// RFC4122 v4 UUID 正则（不区分大小写）
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

describe("L7 修复 — genMessageId messageId 生成", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("生成的 messageId 必须以 `msg-` 前缀开头", () => {
    const id = genMessageId()
    expect(id.startsWith("msg-")).toBe(true)
  })

  it("生成的 messageId 去除前缀后必须是合法 RFC4122 v4 UUID", () => {
    const id = genMessageId()
    const uuid = id.replace(/^msg-/, "")
    expect(UUID_V4_REGEX.test(uuid)).toBe(true)
  })

  it("禁止使用纯时间戳（不含字母 a-f 或不含连字符）", () => {
    // 修复前的 Date.now().toString() 只有数字，无连字符
    // 修复后的 msg-${UUID} 含连字符和字母
    const id = genMessageId()
    expect(id).toContain("-") // UUID 含连字符
    expect(/^[0-9]+$/.test(id)).toBe(false) // 不能纯数字
  })

  it("连续生成 100 次 ID 必须全部唯一（无碰撞）", () => {
    const ids = new Set<string>()
    for (let i = 0; i < 100; i++) {
      ids.add(genMessageId())
    }
    expect(ids.size).toBe(100)
  })

  it("并发场景：快速连续调用不会因同毫秒冲突（修复前 Date.now()+1 仅隔 1ms）", () => {
    // 模拟快速连续生成（同毫秒内）
    const ids = Array.from({ length: 10 }, () => genMessageId())
    const uniqueIds = new Set(ids)
    expect(uniqueIds.size).toBe(10)
    // 所有 ID 都必须符合格式
    ids.forEach((id) => {
      expect(id.startsWith("msg-")).toBe(true)
      expect(UUID_V4_REGEX.test(id.replace(/^msg-/, ""))).toBe(true)
    })
  })

  it("crypto.randomUUID 不可用时必须抛错（fail-fast，不降级为时间戳）", () => {
    // 临时移除 crypto.randomUUID 模拟不可用
    const originalRandomUUID = crypto.randomUUID
    // @ts-expect-error 故意置空模拟环境异常
    crypto.randomUUID = undefined

    expect(() => genMessageId()).toThrow()

    // 恢复
    crypto.randomUUID = originalRandomUUID
  })
})
