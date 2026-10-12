import { describe, it, expect, vi, beforeEach } from "vitest"
import { extractAutomationJson, isScheduleConfirmation } from "@/lib/server/chat/automation-extractor"

// Mock callLlmText,避免 extractAutomationViaLLM 真实调用 LLM
const mockCallLlmText = vi.fn()
vi.mock("@/lib/server/llm-provider", () => ({
  callLlmText: (args: any) => mockCallLlmText(args),
}))

describe("extractAutomationJson", () => {
  it("模式0:[SCHEDULE_JSON]...[/SCHEDULE_JSON] 块", () => {
    const content = `已为您创建任务：
[SCHEDULE_JSON]
{"name":"每日新闻摘要","cronExpression":"0 9 * * *","description":"每天9点推送"}
[/SCHEDULE_JSON]`
    const result = extractAutomationJson(content)
    expect(result).not.toBeNull()
    expect(result?.name).toBe("每日新闻摘要")
    expect(result?.cronExpression).toBe("0 9 * * *")
  })

  it("模式3:```json``` 含 name + cron", () => {
    const content = "方案1：\n```json\n{\"name\":\"test\",\"cron\":\"0 9 * * *\"}\n```"
    const result = extractAutomationJson(content)
    expect(result).not.toBeNull()
    expect(result?.name).toBe("test")
  })

  it("4 段 cron 自动补齐为 5 段", () => {
    const content = `[SCHEDULE_JSON]
{"name":"任务","cronExpression":"0 9 * *"}
[/SCHEDULE_JSON]`
    const result = extractAutomationJson(content)
    expect(result).not.toBeNull()
    expect(result?.cronExpression).toBe("0 9 * * *")
  })

  it("无匹配 → 返回 null", () => {
    const content = "确认执行方案1"
    const result = extractAutomationJson(content)
    expect(result).toBeNull()
  })
})

describe("isScheduleConfirmation — v3.00.18.04-beta.2 放宽匹配", () => {
  // 修复背景:原逻辑要求"确认关键词 + cron/时间词"同时命中,
  // 但用户回复"确认执行方案1"时不含 cron,导致兜底 LLM 提取永远不触发。

  it("纯确认短语(无 cron) → 命中(修复关键场景)", () => {
    expect(isScheduleConfirmation("确认执行方案1")).toBe(true)
    expect(isScheduleConfirmation("我决定采纳方案2")).toBe(true)
    expect(isScheduleConfirmation("选定方案3")).toBe(true)
    expect(isScheduleConfirmation("采纳第一个方案")).toBe(true)
  })

  it("含 cron + 确认关键词 → 命中(原行为保留)", () => {
    expect(isScheduleConfirmation("确认创建定时任务,每天9:00执行")).toBe(true)
    expect(isScheduleConfirmation("任务名称:测试,Cron:0 9 * * *")).toBe(true)
  })

  it("纯问答/无关文本 → 不命中", () => {
    expect(isScheduleConfirmation("你好")).toBe(false)
    expect(isScheduleConfirmation("什么是 MOE 架构?")).toBe(false)
    expect(isScheduleConfirmation("请给3个方案")).toBe(false)
  })

  it("仅方案编号无确认动词 → 不命中", () => {
    expect(isScheduleConfirmation("方案1")).toBe(false)
    expect(isScheduleConfirmation("方案3 不错")).toBe(false)
  })
})
