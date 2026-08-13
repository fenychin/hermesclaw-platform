// @vitest-environment jsdom
// §L.17：长期回归测试 — workflowRunId 为 null 时 Banner 不应崩溃
//
// 真实场景：fallback / 简单 chat 消息等 dispatch 路径下，
// API 返回的 data.workflowRunId 为 null（不创建 WorkflowRun）。
// 修复前：第 107 行 workflowRunId.slice(0, 12) 抛 TypeError。
// 修复后：「执行」ID 按钮仅在有值时渲染，taskId 按钮始终渲染。

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { TaskDispatchBanner } from "../task-dispatch-banner"

beforeEach(() => {
  // 避免 jsdom 抛 Not implemented 警告
  if (!("clipboard" in navigator)) {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      writable: true,
      configurable: true,
    })
  }
})

const baseProps = {
  taskId: "abc12345-task-id",
  actionType: "chat.fallback",
  riskLevel: "low",
  automationLevel: "L2",
  fallback: true,
  durationMs: 1234,
}

describe("TaskDispatchBanner — workflowRunId 边界（§L.17 回归）", () => {
  it("workflowRunId 为 null 时不应崩溃，且「执行」按钮不渲染", () => {
    expect(() =>
      render(<TaskDispatchBanner {...baseProps} workflowRunId={null} />),
    ).not.toThrow()

    // taskId 按钮始终渲染
    expect(screen.getByTitle("点击复制 taskId")).toBeInTheDocument()
    // workflowRunId 按钮 null 时不渲染
    expect(screen.queryByTitle("点击复制 workflowRunId")).not.toBeInTheDocument()
  })

  it("workflowRunId 为 undefined 时不应崩溃", () => {
    expect(() =>
      render(
        <TaskDispatchBanner {...baseProps} workflowRunId={undefined} />,
      ),
    ).not.toThrow()
    expect(screen.getByTitle("点击复制 taskId")).toBeInTheDocument()
    expect(screen.queryByTitle("点击复制 workflowRunId")).not.toBeInTheDocument()
  })

  it("workflowRunId 有值时「执行」按钮正常渲染且可点击复制", () => {
    const wfId = "run-deadbeef-1234-5678"
    render(<TaskDispatchBanner {...baseProps} workflowRunId={wfId} />)

    const wfBtn = screen.getByTitle("点击复制 workflowRunId")
    expect(wfBtn).toBeInTheDocument()
    // 仅展示前 12 字符 + 省略号
    expect(wfBtn.textContent).toBe(`执行${wfId.slice(0, 12)}…`)

    fireEvent.click(wfBtn)
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(wfId)
  })

  it("fallback + null workflowRunId（最常见的真实崩溃场景）应稳定渲染", () => {
    // 这是用户原始报错 stack trace 对应的 props 组合
    expect(() =>
      render(
        <TaskDispatchBanner
          {...baseProps}
          workflowRunId={null}
          fallback={true}
        />,
      ),
    ).not.toThrow()

    // 标题应显示"手动模式任务"（fallback=true 分支）
    expect(screen.getByText("手动模式任务")).toBeInTheDocument()
    // 风险徽章
    expect(screen.getByText("低风险")).toBeInTheDocument()
    // 意图降级徽章
    expect(screen.getByText("意图降级")).toBeInTheDocument()
  })
})
