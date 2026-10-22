// @vitest-environment node
/**
 * notify-publish-review 单测（M4 / Prompt 6 · 注入 6 IM 通知）
 *
 * 覆盖：
 * - formatChecklistSummary：空数组 / 全 passed / 混合三态（✓/✗/－）渲染
 * - notifyPublishReviewCreated：
 *   - 零连接通道 → skipped=true，不建 dispatcher 不投递
 *   - 仅对 status=connected 通道投递（pending/disconnected 过滤）
 *   - 部分投递成功 → delivered 计数 + logger.info
 *   - 全部失败 → delivered=0 + logger.warn（不阻塞审批流程）
 *   - listBindings/dispatch 异常兜底 → 返回 delivered=0 + logger.warn，绝不向上抛
 *   - 通知内容：标题含任务名、body 含 revision/checklist 摘要/审批点/审批中心入口
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const mockListBindings = vi.fn()
vi.mock("../../notification-channels/store", () => ({
  listBindings: (...args: unknown[]) => mockListBindings(...args),
}))

const mockDispatchToChannels = vi.fn()
vi.mock("../../webhook-alarm-dispatcher", () => ({
  createWebhookAlarmDispatcher: () => ({
    dispatchToChannels: (...args: unknown[]) => mockDispatchToChannels(...args),
  }),
}))

const mockLoggerWarn = vi.fn()
const mockLoggerInfo = vi.fn()
vi.mock("../../../logger", () => ({
  logger: {
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    info: (...args: unknown[]) => mockLoggerInfo(...args),
    error: vi.fn(),
  },
}))

import { formatChecklistSummary, notifyPublishReviewCreated } from "../notify-publish-review"

const WORKSPACE = "ws-1"

function buildInput() {
  return {
    workspaceId: WORKSPACE,
    publishTaskId: "pt-1",
    publishTaskTitle: "健身视频发布",
    checkpointId: "acp-publish-pt-1-r0",
    revision: 0,
    requestedBy: "user-admin",
    checklist: [
      { id: "asset-license", label: "素材授权", status: "passed" as const, detail: null },
      { id: "brand-compliance", label: "品牌合规", status: "passed" as const, detail: null },
      { id: "brand-info", label: "品牌信息", status: "passed" as const, detail: null },
    ],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("formatChecklistSummary", () => {
  it("空数组 → 无检查项占位", () => {
    expect(formatChecklistSummary([])).toBe("（无检查项）")
  })

  it("全 passed → 逐项 ✓ 以／分隔", () => {
    const summary = formatChecklistSummary(buildInput().checklist)
    expect(summary).toBe("素材授权 ✓／品牌合规 ✓／品牌信息 ✓")
  })

  it("混合三态 → ✓/✗/－ 渲染", () => {
    const summary = formatChecklistSummary([
      { id: "a", label: "素材授权", status: "passed", detail: null },
      { id: "b", label: "品牌合规", status: "failed", detail: "命中禁用词" },
      { id: "c", label: "品牌信息", status: "skipped", detail: null },
    ])
    expect(summary).toBe("素材授权 ✓／品牌合规 ✗／品牌信息 －")
  })
})

describe("notifyPublishReviewCreated", () => {
  it("零连接通道 → skipped=true，零投递零 dispatcher 调用", async () => {
    mockListBindings.mockReturnValue([])
    const result = await notifyPublishReviewCreated(buildInput())
    expect(result).toEqual({ skipped: true, delivered: 0, channels: [] })
    expect(mockDispatchToChannels).not.toHaveBeenCalled()
    expect(mockLoggerWarn).not.toHaveBeenCalled()
    expect(mockLoggerInfo).not.toHaveBeenCalled()
  })

  it("仅对 connected 通道投递（pending/disconnected 被过滤）", async () => {
    mockListBindings.mockReturnValue([
      { type: "feishu", status: "connected" },
      { type: "email", status: "pending" },
      { type: "webhook", status: "disconnected" },
      { type: "wecom", status: "connected" },
    ])
    mockDispatchToChannels.mockResolvedValue([
      { channel: "feishu", delivered: true },
      { channel: "wecom", delivered: true },
    ])
    const result = await notifyPublishReviewCreated(buildInput())
    expect(result).toEqual({ skipped: false, delivered: 2, channels: ["feishu", "wecom"] })
    const [payload, targetChannels] = mockDispatchToChannels.mock.calls[0] as [
      Record<string, unknown>,
      string[],
    ]
    expect(targetChannels).toEqual(["feishu", "wecom"])
    expect(payload.severity).toBe("medium")
    expect(payload.workspaceId).toBe(WORKSPACE)
    expect(payload.incidentId).toBe("acp-publish-pt-1-r0")
    expect(String(payload.title)).toContain("健身视频发布")
    const body = String(payload.body)
    expect(body).toContain("pt-1")
    expect(body).toContain("r0")
    expect(body).toContain("user-admin")
    expect(body).toContain("素材授权 ✓／品牌合规 ✓／品牌信息 ✓")
    expect(body).toContain(`acp-publish-pt-1-r0`)
    expect(body).toContain(encodeURIComponent("acp-publish-pt-1-r0"))
    expect(mockLoggerInfo).toHaveBeenCalledTimes(1)
  })

  it("全部投递失败 → delivered=0 + logger.warn（不阻塞审批流程）", async () => {
    mockListBindings.mockReturnValue([{ type: "email", status: "connected" }])
    mockDispatchToChannels.mockResolvedValue([
      { channel: "email", delivered: false, error: "smtp unavailable" },
    ])
    const result = await notifyPublishReviewCreated(buildInput())
    expect(result).toEqual({ skipped: false, delivered: 0, channels: ["email"] })
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
    expect(mockLoggerInfo).not.toHaveBeenCalled()
  })

  it("dispatch 抛异常 → 兜底返回 delivered=0 + logger.warn，绝不向上抛", async () => {
    mockListBindings.mockReturnValue([{ type: "feishu", status: "connected" }])
    mockDispatchToChannels.mockRejectedValue(new Error("network down"))
    const result = await notifyPublishReviewCreated(buildInput())
    expect(result).toEqual({ skipped: false, delivered: 0, channels: [] })
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
    expect(mockLoggerWarn.mock.calls[0][1]).toMatchObject({
      workspaceId: WORKSPACE,
      checkpointId: "acp-publish-pt-1-r0",
      error: "network down",
    })
  })

  it("listBindings 抛异常 → 同样兜底不向上抛", async () => {
    mockListBindings.mockImplementation(() => {
      throw new Error("store boom")
    })
    const result = await notifyPublishReviewCreated(buildInput())
    expect(result).toEqual({ skipped: false, delivered: 0, channels: [] })
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1)
    expect(mockLoggerWarn.mock.calls[0][1]).toMatchObject({ error: "store boom" })
  })
})
