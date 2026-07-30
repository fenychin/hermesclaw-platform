/**
 * CTASection 组件单元测试
 *
 * 邀约注册制调整后，CTA 区块不再提供个人注册表单，
 * 改为展示「邀约注册制」提示卡片。
 */
import { describe, it, expect } from "vitest"
import { render, screen } from "@testing-library/react"

import { CTASection } from "@/components/marketing/CTASection"

describe("CTASection", () => {
  it("renders invite-only notice instead of personal registration form", () => {
    render(<CTASection />)
    expect(screen.getByTestId("cta-invite-notice")).toBeInTheDocument()
    // 个人注册入口已关闭：不再渲染邮箱输入框与提交按钮
    expect(screen.queryByTestId("cta-email-input")).not.toBeInTheDocument()
    expect(screen.queryByTestId("cta-submit-btn")).not.toBeInTheDocument()
    expect(screen.queryByTestId("cta-form")).not.toBeInTheDocument()
  })

  it("notice shows required 邀约注册制 copy", () => {
    render(<CTASection />)
    const notice = screen.getByTestId("cta-invite-notice")
    expect(notice).toHaveTextContent(
      "测试阶段，暂时不对外开放个人注册，实施邀约注册制，有需要请与管理员联系。",
    )
  })

  it("stats bar renders all 4 stats", () => {
    render(<CTASection />)
    expect(screen.getByText("4+")).toBeInTheDocument()
    expect(screen.getByText("20+")).toBeInTheDocument()
    expect(screen.getByText("100%")).toBeInTheDocument()
    expect(screen.getByText("V2.20")).toBeInTheDocument()
  })

  it("section anchor id remains #cta for nav scroll target", () => {
    render(<CTASection />)
    const section = screen.getByTestId("cta-section")
    expect(section).toHaveAttribute("id", "cta")
  })
})
