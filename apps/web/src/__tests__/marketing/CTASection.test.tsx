/**
 * CTASection 组件单元测试
 *
 * 邀约注册制（申请制）调整：
 * CTA 区块展示「邀约注册制」提示卡片 + 申请表单
 * （提交 /api/marketing/early-access → 管理员审批 → 邮件签发邀约）。
 */
import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"

import { CTASection } from "@/components/marketing/CTASection"
import { BRAND } from "@/lib/branding"

/** 与 CTASection 同规则派生统计块短版本号：V3.00.24.00-Beta → V3.00 */
const SHORT_VERSION = `V${BRAND.displayVersion.replace(/^V/, "").split(".").slice(0, 2).join(".")}`

describe("CTASection", () => {
  it("renders invite notice + application form (apply-and-review flow)", () => {
    render(<CTASection />)
    expect(screen.getByTestId("cta-invite-notice")).toBeInTheDocument()
    // 申请制：渲染申请表单（企业邮箱 / 公司 / 用途 / 提交按钮），提交后走管理员审批
    expect(screen.getByTestId("cta-form")).toBeInTheDocument()
    expect(screen.getByTestId("cta-email-input")).toBeInTheDocument()
    expect(screen.getByTestId("cta-company-input")).toBeInTheDocument()
    expect(screen.getByTestId("cta-usecase-input")).toBeInTheDocument()
    expect(screen.getByTestId("cta-submit-btn")).toBeInTheDocument()
  })

  it("notice shows required 邀约注册制 copy", () => {
    render(<CTASection />)
    const notice = screen.getByTestId("cta-invite-notice")
    expect(notice).toHaveTextContent(
      "测试阶段，暂时不对外开放个人注册，实施邀约注册制。提交下方申请，管理员审核通过后将向您发送邀约邮件。",
    )
  })

  it("stats bar renders all 4 stats", () => {
    render(<CTASection />)
    expect(screen.getByText("4+")).toBeInTheDocument()
    expect(screen.getByText("20+")).toBeInTheDocument()
    expect(screen.getByText("100%")).toBeInTheDocument()
    expect(screen.getByText(SHORT_VERSION)).toBeInTheDocument()
  })

  it("section anchor id remains #cta for nav scroll target", () => {
    render(<CTASection />)
    const section = screen.getByTestId("cta-section")
    expect(section).toHaveAttribute("id", "cta")
  })
})
