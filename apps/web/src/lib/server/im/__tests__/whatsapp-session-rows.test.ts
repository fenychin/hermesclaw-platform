/**
 * extractSessionRows 单测（2026-11-10 OpenClaw 2026.11.2 升级）
 *
 * 红线：两代会话列表形状都必须枚举到 `key`；返回空数组等于 WhatsApp 入站
 * 静默零订阅（消息永不进 pipeline）。
 */
import { describe, expect, it } from "vitest"
import { extractSessionRows } from "../whatsapp-session-rows"

describe("extractSessionRows", () => {
  it("≤2026.6 形状：{ sessions: [...] }", () => {
    const rows = extractSessionRows({
      sessions: [{ key: "agent:a:whatsapp:direct:8613800000000" }, { key: "agent:a:telegram:direct:x" }],
    })
    expect(rows).toHaveLength(2)
    expect(rows[0].key).toBe("agent:a:whatsapp:direct:8613800000000")
  })

  it("≥2026.11 形状：rows / items / data 任一数组", () => {
    expect(extractSessionRows({ rows: [{ key: "k1" }] })).toHaveLength(1)
    expect(extractSessionRows({ items: [{ key: "k2" }] })).toHaveLength(1)
    expect(extractSessionRows({ data: [{ key: "k3" }] })).toHaveLength(1)
  })

  it("嵌套 result 包装", () => {
    const rows = extractSessionRows({ result: { sessions: [{ key: "k4" }] } })
    expect(rows).toEqual([{ key: "k4" }])
  })

  it("非对象/空值/超深嵌套 → 空数组（不抛错）", () => {
    expect(extractSessionRows(null)).toEqual([])
    expect(extractSessionRows("oops")).toEqual([])
    expect(extractSessionRows({ result: { result: { result: { sessions: [{ key: "x" }] } } } })).toEqual([])
  })

  it("过滤数组中的非对象项", () => {
    expect(extractSessionRows({ sessions: [null, 1, "x", { key: "ok" }] })).toEqual([{ key: "ok" }])
  })
})
