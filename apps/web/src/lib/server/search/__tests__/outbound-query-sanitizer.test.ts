/**
 * outbound-query-sanitizer 测试 — G2 合规外发脱敏门
 *
 * 覆盖：
 * 1. PUBLIC 直通（无敏感内容）
 * 2. RESTRICTED 命中 → 阻断外发（Fail Closed）：AWS Key / 凭据赋值 / Bearer JWT / 数据库连接串
 * 3. PII 脱敏 → CONFIDENTIAL：邮箱 / 手机号 / 身份证号（替换占位符）
 * 4. 内部痕迹脱敏 → INTERNAL：localhost / 私网 IP / 内部域名 / 自身对外域名
 * 5. 空输入
 */

import { describe, it, expect } from "vitest"
import { sanitizeOutboundQuery } from "../outbound-query-sanitizer"

describe("OutboundQuerySanitizer · 合规外发脱敏门", () => {
  it("空输入 → PUBLIC，不阻断，空串", () => {
    const r = sanitizeOutboundQuery("")
    expect(r.classification).toBe("PUBLIC")
    expect(r.restricted).toBe(false)
    expect(r.sanitizedQuery).toBe("")
  })

  it("普通关键字 → PUBLIC 直通", () => {
    const r = sanitizeOutboundQuery("2026 年中国新能源市场报告")
    expect(r.classification).toBe("PUBLIC")
    expect(r.restricted).toBe(false)
    expect(r.sanitizedQuery).toBe("2026 年中国新能源市场报告")
    expect(r.hits).toEqual([])
  })

  // ─── RESTRICTED 阻断 ──────────────────────────────────────────
  it("AWS Access Key → RESTRICTED，阻断外发", () => {
    const r = sanitizeOutboundQuery("AKIAIOSFODNN7EXAMPLE 泄露检测")
    expect(r.classification).toBe("RESTRICTED")
    expect(r.restricted).toBe(true)
    expect(r.sanitizedQuery).toBe("")
  })

  it("api_key=xxx 赋值 → RESTRICTED，阻断", () => {
    const r = sanitizeOutboundQuery("开放平台 api_key=sk-abc123def456 怎么用")
    expect(r.restricted).toBe(true)
    expect(r.sanitizedQuery).toBe("")
  })

  it("password=xxx 赋值 → RESTRICTED，阻断", () => {
    const r = sanitizeOutboundQuery("请查 password=simplepassword 是否泄露")
    expect(r.restricted).toBe(true)
    expect(r.sanitizedQuery).toBe("")
  })

  it("Bearer JWT → RESTRICTED，阻断", () => {
    const r = sanitizeOutboundQuery("Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U")
    expect(r.restricted).toBe(true)
    expect(r.sanitizedQuery).toBe("")
  })

  it("数据库连接串 → RESTRICTED，阻断", () => {
    const r = sanitizeOutboundQuery("mongodb://user:pass@db.internal:27017/db 是什么")
    expect(r.restricted).toBe(true)
    expect(r.sanitizedQuery).toBe("")
  })

  // ─── PII 脱敏 → CONFIDENTIAL ──────────────────────────────────
  it("邮箱 → 脱敏为 [EMAIL]，分级 CONFIDENTIAL，仍可外发", () => {
    const r = sanitizeOutboundQuery("请联系 zhangsan@example.com 了解详情")
    expect(r.classification).toBe("CONFIDENTIAL")
    expect(r.restricted).toBe(false)
    expect(r.sanitizedQuery).toContain("[EMAIL]")
    expect(r.sanitizedQuery).not.toContain("zhangsan@example.com")
    expect(r.hits).toContain("email")
  })

  it("手机号 → 脱敏为 [PHONE]", () => {
    const r = sanitizeOutboundQuery("找 13800138000 的归属地")
    expect(r.classification).toBe("CONFIDENTIAL")
    expect(r.sanitizedQuery).toContain("[PHONE]")
    expect(r.sanitizedQuery).not.toContain("13800138000")
    expect(r.hits).toContain("phone")
  })

  it("身份证号 → 脱敏为 [ID_CARD]", () => {
    const r = sanitizeOutboundQuery("11010519491231002X 对应地区")
    expect(r.classification).toBe("CONFIDENTIAL")
    expect(r.sanitizedQuery).toContain("[ID_CARD]")
    expect(r.sanitizedQuery).not.toContain("11010519491231002X")
    expect(r.hits).toContain("id_card")
  })

  // ─── 内部痕迹 → INTERNAL ──────────────────────────────────────
  it("localhost → 脱敏为 [INTERNAL_HOST]，分级 INTERNAL", () => {
    const r = sanitizeOutboundQuery("localhost:3000 的日志报错排查")
    expect(r.classification).toBe("INTERNAL")
    expect(r.restricted).toBe(false)
    expect(r.sanitizedQuery).toContain("[INTERNAL_HOST]")
    expect(r.sanitizedQuery).not.toContain("localhost")
    expect(r.hits).toContain("internal_localhost")
  })

  it("私网 IP → 脱敏为 [INTERNAL_HOST]", () => {
    const r = sanitizeOutboundQuery("192.168.1.10 与 10.0.0.5 连通吗")
    expect(r.classification).toBe("INTERNAL")
    expect(r.sanitizedQuery).toContain("[INTERNAL_HOST]")
    expect(r.sanitizedQuery).not.toContain("192.168.1.10")
  })

  it("自身对外域名 → 脱敏为 [INTERNAL_DOMAIN]", () => {
    const r = sanitizeOutboundQuery("os.acadai.cn 部署检查")
    expect(r.classification).toBe("INTERNAL")
    expect(r.sanitizedQuery).toContain("[INTERNAL_DOMAIN]")
    expect(r.sanitizedQuery).not.toContain("os.acadai.cn")
    expect(r.hits).toContain("internal_self_domain")
  })

  // ─── 组合 / 边界 ──────────────────────────────────────────────
  it("RESTRICTED + PII 混入 → 以 RESTRICTED 为准（阻断）", () => {
    const r = sanitizeOutboundQuery("请验证 sk_live_1234567890 和 zhang@x.com")
    expect(r.classification).toBe("RESTRICTED")
    expect(r.restricted).toBe(true)
    expect(r.sanitizedQuery).toBe("")
  })

  it("纯数字非手机号长度 → 不误报为 PII", () => {
    const r = sanitizeOutboundQuery("12345 的城市")
    expect(r.classification).toBe("PUBLIC")
    expect(r.sanitizedQuery).toBe("12345 的城市")
  })
})