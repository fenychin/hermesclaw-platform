// @vitest-environment node
/**
 * 内网/保留地址判定单测（2026-09-10 安全加固）
 *
 * 修复背景：defaultIsUrlAllowed 与 defaultTaskGuard 此前口径不一致，
 * 浏览器导航白名单漏掉 172.16/12、169.254.169.254（云元数据）、[::1]、100.64/10，
 * 形成"防内网探测"规则的旁路。
 */

import { describe, it, expect } from "vitest"
import { isPrivateOrReservedHost, defaultTaskGuard } from "../ai-bridge"

describe("isPrivateOrReservedHost", () => {
  it.each([
    "localhost",
    "127.0.0.1",
    "0.0.0.0",
    "::1",
    "10.1.2.3",
    "192.168.1.1",
    "172.16.0.1",
    "172.31.255.255",
    "169.254.169.254", // 云元数据（AWS/GCP/Aliyun）
    "100.64.0.1", // CGNAT
    "metadata.google.internal",
    "postgres",
    "browser-vnc.internal",
    "fd00::1",
    "fe80::1",
  ])("拦截内网/保留地址: %s", (host) => {
    expect(isPrivateOrReservedHost(host)).toBe(true)
  })

  it.each(["example.com", "www.baidu.com", "8.8.8.8", "172.32.0.1", "172.15.0.1", "100.128.0.1"])(
    "放行公网地址: %s",
    (host) => {
      expect(isPrivateOrReservedHost(host)).toBe(false)
    },
  )
})

describe("defaultTaskGuard（口径与导航白名单统一）", () => {
  it("拦截云元数据地址", async () => {
    await expect(defaultTaskGuard("访问 http://169.254.169.254/latest/meta-data")).resolves.toContain(
      "内网/保留地址",
    )
  })

  it("拦截 172.16/12 段", async () => {
    await expect(defaultTaskGuard("打开 http://172.20.1.5/admin")).resolves.toContain("内网/保留地址")
  })

  it("放行正常公网站点", async () => {
    await expect(defaultTaskGuard("打开 https://www.baidu.com 搜索关键词")).resolves.toBeNull()
  })
})
