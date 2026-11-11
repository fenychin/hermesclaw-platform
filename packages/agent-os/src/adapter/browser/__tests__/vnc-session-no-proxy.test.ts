/**
 * ensureHostBypassesProxy 回归测试（2026-10-19 生产修复）
 *
 * 长期红线：HTTP_PROXY 注入环境下，动态画像容器 CDP 端点主机必须被精确追加进
 * NO_PROXY，否则 Playwright（proxy-from-env：无前导点条目 = 仅精确匹配）会把
 * docker 内网主机名转发给出站代理 → 503，创建实时浏览器 session 失败。
 */

import { afterEach, describe, expect, it } from "vitest"
import { ensureHostBypassesProxy } from "../vnc-session"

const SAVED_NO_PROXY = process.env.NO_PROXY
const SAVED_LOWER = process.env.no_proxy

afterEach(() => {
  if (SAVED_NO_PROXY === undefined) delete process.env.NO_PROXY
  else process.env.NO_PROXY = SAVED_NO_PROXY
  if (SAVED_LOWER === undefined) delete process.env.no_proxy
  else process.env.no_proxy = SAVED_LOWER
})

describe("ensureHostBypassesProxy · NO_PROXY 精确追加守卫", () => {
  it("长期红线：动态画像容器主机被精确追加进 NO_PROXY", () => {
    process.env.NO_PROXY = "localhost,127.0.0.1,hermes"
    ensureHostBypassesProxy("http://hermes-browser-cmu0m739j06bx01o43qiq7q63:9222")
    const entries = process.env.NO_PROXY!.split(",")
    expect(entries).toContain("hermes-browser-cmu0m739j06bx01o43qiq7q63")
    // 原有条目保留
    expect(entries).toContain("localhost")
    expect(entries).toContain("hermes")
  })

  it("幂等：同一主机重复调用不产生重复条目", () => {
    process.env.NO_PROXY = "localhost"
    const endpoint = "http://hermes-browser-abc:9222"
    ensureHostBypassesProxy(endpoint)
    const after = process.env.NO_PROXY!
    ensureHostBypassesProxy(endpoint)
    expect(process.env.NO_PROXY).toBe(after)
    expect(after.split(",").filter((e) => e === "hermes-browser-abc")).toHaveLength(1)
  })

  it("NO_PROXY 为空时仅写入该主机", () => {
    process.env.NO_PROXY = ""
    ensureHostBypassesProxy("http://hermes-browser-xyz:9222")
    expect(process.env.NO_PROXY).toBe("hermes-browser-xyz")
  })

  it("非法 URL 不抛错且不改写环境", () => {
    process.env.NO_PROXY = "localhost"
    expect(() => ensureHostBypassesProxy("not-a-url")).not.toThrow()
    expect(process.env.NO_PROXY).toBe("localhost")
  })

  it("端口与路径不进入条目（只追加主机名）", () => {
    process.env.NO_PROXY = "localhost"
    ensureHostBypassesProxy("http://hermes-browser-p9:9222/json/version/")
    expect(process.env.NO_PROXY).toBe("localhost,hermes-browser-p9")
  })
})
