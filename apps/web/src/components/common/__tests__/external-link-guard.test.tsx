// @vitest-environment jsdom
/**
 * UX-4 ExternalLinkGuard 组件测试。
 *
 * 覆盖：安全链接弹窗显示 URL/提示/打开按钮；危险链接弹窗显示拦截原因且无打开按钮；
 *       SafeExternalLink 点击后弹窗，确认后调用 window.open。
 */
import { describe, it, expect, vi, afterEach } from "vitest"
import { render, screen, cleanup, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {
  ExternalLinkGuardModal,
  SafeExternalLink,
} from "../external-link-guard"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe("ExternalLinkGuardModal —— 弹窗内容", () => {
  it("安全链接：显示 URL、管理员提示和「打开」按钮", () => {
    render(
      <ExternalLinkGuardModal
        isOpen={true}
        onClose={() => {}}
        onConfirm={() => {}}
        url="https://example.com/article"
      />,
    )

    expect(screen.getByText("即将访问外部链接")).toBeInTheDocument()
    expect(screen.getByText("https://example.com/article")).toBeInTheDocument()
    expect(
      screen.getByText("如页面无法访问，请检查网络或联系管理员。"),
    ).toBeInTheDocument()
    expect(screen.getByTestId("external-link-guard-confirm")).toBeInTheDocument()
  })

  it("危险链接：显示拦截文案，无「打开」按钮", () => {
    render(
      <ExternalLinkGuardModal
        isOpen={true}
        onClose={() => {}}
        onConfirm={() => {}}
        url="javascript:alert(1)"
      />,
    )

    expect(screen.getByText("链接已被拦截")).toBeInTheDocument()
    expect(
      screen.getByText(/检测到不安全的链接协议/),
    ).toBeInTheDocument()
    expect(
      screen.queryByTestId("external-link-guard-confirm"),
    ).not.toBeInTheDocument()
  })

  it("无效链接：显示无法解析提示", () => {
    render(
      <ExternalLinkGuardModal
        isOpen={true}
        onClose={() => {}}
        onConfirm={() => {}}
        url="ht!tp://[invalid"
      />,
    )

    expect(screen.getByText("链接已被拦截")).toBeInTheDocument()
    expect(screen.getByText("无法解析该链接，已阻止打开。")).toBeInTheDocument()
  })

  it("点击「打开」触发 onConfirm", async () => {
    const onConfirm = vi.fn()
    render(
      <ExternalLinkGuardModal
        isOpen={true}
        onClose={() => {}}
        onConfirm={onConfirm}
        url="https://example.com"
      />,
    )

    await userEvent.click(screen.getByTestId("external-link-guard-confirm"))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
})

describe("SafeExternalLink —— 非 Streamdown 场景包装", () => {
  it("点击后弹出验证窗，确认后在新标签页打开", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null)

    render(
      <SafeExternalLink url="https://example.com" data-testid="safe-link">
        点击查看
      </SafeExternalLink>,
    )

    await userEvent.click(screen.getByTestId("safe-link"))

    await waitFor(() => {
      expect(screen.getByText("即将访问外部链接")).toBeInTheDocument()
    })

    await userEvent.click(screen.getByTestId("external-link-guard-confirm"))

    expect(openSpy).toHaveBeenCalledWith(
      "https://example.com",
      "_blank",
      "noopener,noreferrer",
    )
  })

  it("危险链接点击后弹出拦截窗，无打开按钮", async () => {
    render(
      <SafeExternalLink url="javascript:alert(1)" data-testid="danger-link">
        危险链接
      </SafeExternalLink>,
    )

    await userEvent.click(screen.getByTestId("danger-link"))

    await waitFor(() => {
      expect(screen.getByText("链接已被拦截")).toBeInTheDocument()
    })

    expect(
      screen.queryByTestId("external-link-guard-confirm"),
    ).not.toBeInTheDocument()
  })
})
