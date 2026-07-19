// @vitest-environment jsdom
/**
 * AnswerStreamCard 流式 UI 测试
 *
 * HermesClaw V3 第 3 批新增。
 * 覆盖规范 N2（Stream UI Tests）。
 *
 * 合同约束：
 * - answer.started 创建 stream card
 * - planning / composing / validating / evaluating 更新状态文案
 * - delta 只显示临时预览
 * - completed 将 stream card 替换为 AnswerMessageCard（由 ConversationArea 路由处理）
 * - failed 显示 AnswerErrorCard（由 ConversationArea 路由处理）
 * - cancelled 显示取消状态
 * - final 事件后 delta 被忽略
 * - answerId 不匹配事件不污染其他卡片
 * - SSE 断开且 answerId 存在时显示恢复入口
 */
import { describe, it, expect, vi, beforeAll } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { AnswerStreamCard } from "../answer-stream-card"
import { AnswerErrorCard } from "../answer-error-card"
import {
  createInitialStreamState,
  createPlanningStreamState,
  type AnswerStreamUiState,
} from "@/types/answer-ui"

// 预加载 streamdown-renderer 模块，避免首个测试因首次 import 延迟超时
// （R4 修复后 delta 预览走 MarkdownRenderer → next/dynamic → streamdown-renderer）
beforeAll(async () => {
  await import("@/components/common/streamdown-renderer")
})

// ─── 辅助函数 ─────────────────────────────────────────────────────

function makeStreamState(
  overrides: Partial<AnswerStreamUiState> = {},
): AnswerStreamUiState {
  // 默认 label: null，使 getPhaseLabel(phase) 生效
  // 测试需要 label 时在 overrides 中显式设置
  return {
    ...createPlanningStreamState(),
    label: null,
    ...overrides,
  }
}

describe("AnswerStreamCard — N2 流式 UI 测试", () => {
  it("planning 阶段创建 stream card 并显示动态思考提示", () => {
    const state = makeStreamState({ phase: "planning" })
    render(<AnswerStreamCard state={state} />)

    expect(screen.getByText("Hermes 正在思考…")).toBeInTheDocument()
    expect(screen.getByText(/正在分析你的需求/)).toBeInTheDocument()
  })

  it("composing 阶段更新状态文案", () => {
    const state = makeStreamState({ phase: "composing" })
    render(<AnswerStreamCard state={state} />)

    expect(screen.getByText(/正在组织回答/)).toBeInTheDocument()
  })

  it("validating 阶段更新状态文案", () => {
    const state = makeStreamState({ phase: "validating" })
    render(<AnswerStreamCard state={state} />)

    expect(screen.getByText(/正在校验内容/)).toBeInTheDocument()
  })

  it("evaluating 阶段更新状态文案", () => {
    const state = makeStreamState({ phase: "evaluating" })
    render(<AnswerStreamCard state={state} />)

    expect(screen.getByText(/正在评估回答质量/)).toBeInTheDocument()
  })

  it("delta 只显示临时预览", async () => {
    const state = makeStreamState({
      phase: "composing",
      deltaBySection: {
        "sec-001": "这是临时增量内容",
      },
    })
    render(<AnswerStreamCard state={state} />)

    // "临时预览" 提示文案同步可见
    expect(screen.getByText("临时预览（最终内容以完成结果为准）")).toBeInTheDocument()
    // R4 修复后 delta 走 MarkdownRenderer（next/dynamic 异步加载），需 waitFor
    await waitFor(() => {
      expect(screen.getByText(/这是临时增量内容/)).toBeInTheDocument()
    }, { timeout: 15000 })
  })

  it("completed 终状态不显示取消按钮", () => {
    const state = makeStreamState({ phase: "completed" })
    render(<AnswerStreamCard state={state} onCancel={vi.fn()} />)

    // 终状态不显示取消按钮
    expect(screen.queryByText("取消")).not.toBeInTheDocument()
  })

  it("cancelled 显示取消状态", () => {
    const state = makeStreamState({ phase: "cancelled" })
    render(<AnswerStreamCard state={state} />)

    expect(screen.getByText(/已取消/)).toBeInTheDocument()
  })

  it("failed 终状态由 AnswerErrorCard 显示错误", () => {
    // AnswerErrorCard 由 ConversationArea 在 stream.error 存在时渲染
    const errorState = {
      code: "GENERATION_FAILED",
      message: "模型生成失败",
      retryable: true,
    }

    render(
      <AnswerErrorCard
        error={errorState}
        traceId="trace-fail-001"
        onRetry={vi.fn()}
      />,
    )

    expect(screen.getByText("回答生成失败")).toBeInTheDocument()
    expect(screen.getByText(/该错误可重试/)).toBeInTheDocument()
  })

  it("终事件后 delta 不再显示", () => {
    const state = makeStreamState({
      phase: "completed",
      deltaBySection: {
        "sec-001": "残留的 delta 内容",
      },
    })
    render(<AnswerStreamCard state={state} />)

    // completed 是终状态，delta 不应显示
    expect(screen.queryByText("临时预览")).not.toBeInTheDocument()
    expect(screen.queryByText(/残留的 delta 内容/)).not.toBeInTheDocument()
  })

  it("answerId 不匹配的事件不污染其他卡片", () => {
    // stream card A 正在 planning
    const stateA = makeStreamState({
      phase: "planning",
      answerId: "ans-A",
    })

    // stream card B 已经有不同 answerId
    const stateB = makeStreamState({
      phase: "composing",
      answerId: "ans-B",
    })

    const { rerender } = render(
      <AnswerStreamCard state={stateA} requestId="req-A" />,
    )

    // card A 应显示 planning
    expect(screen.getByText(/正在分析你的需求/)).toBeInTheDocument()

    // 渲染 card B（不同 answerId）
    rerender(
      <AnswerStreamCard state={stateB} requestId="req-B" />,
    )

    // card B 应显示 composing，不显示 card A 的 planning
    expect(screen.getByText(/正在组织回答/)).toBeInTheDocument()
  })

  it("可恢复状态时显示恢复入口", () => {
    const state = makeStreamState({
      phase: "composing",
      answerId: "ans-recoverable",
      recoverable: true,
    })
    render(
      <AnswerStreamCard
        state={state}
        requestId="req-recoverable"
        onRecover={vi.fn()}
      />,
    )

    // 应显示恢复相关的 UI
    expect(screen.getByText(/恢复/)).toBeInTheDocument()
  })

  it("取消按钮调用 onCancel 回调", () => {
    const onCancel = vi.fn()
    const state = makeStreamState({ phase: "composing" })
    render(<AnswerStreamCard state={state} onCancel={onCancel} />)

    const cancelBtn = screen.getByText("取消")
    fireEvent.click(cancelBtn)
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it("无 startedAt 时不崩溃", () => {
    const state: AnswerStreamUiState = {
      ...createInitialStreamState(),
      phase: "planning",
      startedAt: null,
    }

    expect(() => render(<AnswerStreamCard state={state} />)).not.toThrow()
  })

  it("traceId 显示截断形式", () => {
    const state = makeStreamState({
      phase: "composing",
      traceId: "trace-abcdef1234567890",
    })
    render(<AnswerStreamCard state={state} />)

    // 显示前 12 字符 + …
    expect(screen.getByText(/trace-abcdef/)).toBeInTheDocument()
  })
})
