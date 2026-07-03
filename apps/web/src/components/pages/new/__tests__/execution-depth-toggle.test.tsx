// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { ExecutionDepthToggle } from "../execution-depth-toggle"

describe("ExecutionDepthToggle —— 2 档执行深度切换", () => {
  it("渲染 2 档（标准/增强）", () => {
    render(
      <ExecutionDepthToggle value="standard" onChange={() => {}} />,
    )
    expect(screen.getByRole("radio", { name: "标准" })).toBeTruthy()
    expect(screen.getByRole("radio", { name: "增强" })).toBeTruthy()
  })

  it("当前值对应按钮 aria-checked=true", () => {
    render(<ExecutionDepthToggle value="enhanced" onChange={() => {}} />)
    const enhanced = screen.getByRole("radio", { name: "增强" })
    expect(enhanced.getAttribute("aria-checked")).toBe("true")
    expect(screen.getByRole("radio", { name: "标准" }).getAttribute("aria-checked")).toBe(
      "false",
    )
  })

  it("点击不同按钮触发 onChange", () => {
    const onChange = vi.fn()
    render(<ExecutionDepthToggle value="standard" onChange={onChange} />)
    fireEvent.click(screen.getByRole("radio", { name: "增强" }))
    expect(onChange).toHaveBeenCalledWith("enhanced")
  })

  it("disabled 时禁用所有按钮", () => {
    render(
      <ExecutionDepthToggle value="standard" onChange={() => {}} disabled />,
    )
    expect(screen.getByRole("radio", { name: "标准" })).toBeDisabled()
    expect(screen.getByRole("radio", { name: "增强" })).toBeDisabled()
  })
})
