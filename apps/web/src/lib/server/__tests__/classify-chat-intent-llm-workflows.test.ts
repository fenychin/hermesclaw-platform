import { describe, it, expect, vi } from "vitest"

// ---- Mock LLM Provider（避免 import 链触发 @/lib/anthropic 的浏览器环境检查）----
const mockCallAnthropicStructured = vi.fn()
const mockCallDeepSeekJson = vi.fn()
const mockCallLlmText = vi.fn()
const mockResolveLlmProvider = vi.fn()
const mockIsProviderAvailable = vi.fn()
vi.mock("@/lib/server/llm-provider", () => ({
  callAnthropicStructured: (args: any) => mockCallAnthropicStructured(args),
  callDeepSeekJson: (args: any) => mockCallDeepSeekJson(args),
  callLlmText: (args: any) => mockCallLlmText(args),
  resolveLlmProvider: () => mockResolveLlmProvider(),
  isProviderAvailable: () => mockIsProviderAvailable(),
  DEFAULT_ANTHROPIC_MODEL: "claude-sonnet-4-6",
  DEFAULT_DEEPSEEK_MODEL: "deepseek-chat",
}))

// ---- Mock Model Router（model-router 也从 llm-provider 引入常量）----
const mockSelectModel = vi.fn()
vi.mock("@/lib/server/model-router", () => ({
  selectModel: (args: any) => mockSelectModel(args),
}))

// ---- Mock OpenClaw Adapter（避免真实 Tavily 调用）----
vi.mock("@hermesclaw/openclaw-adapter", () => ({
  isTavilyAvailable: () => true,
}))

// ---- Mock Prisma（避免数据库连接）----
vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: { findMany: vi.fn() },
    connector: { findFirst: vi.fn(), create: vi.fn() },
  },
}))

// ---- Mock Audit（避免 audit 链加载）----
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn(),
  actorFromSession: vi.fn(() => Promise.resolve("test-user")),
}))

// ---- Import intent service under test ----
import { classifyChatIntent } from "@/lib/server/intent-service"

/**
 * v3.44.x-dev 回归测试
 *
 * 历史问题：四个快捷工作流（分析询盘/生成开发信/创建报价单/客户画像）的 prompt
 * 模板以 `[触发工作流: ...]` 开头,被通用 `触发(工作流|任务)` 通配吞噬,被误判为
 * `connector.call` deliverable → /api/chat 返回 JSON 而不调 LLM → 前端
 * Streamdown 只能渲染 "已派发交付任务（connector.call）" 短文本,看不到 LLM
 * 实际生成的询盘分析/开发信/报价表/客户画像内容。
 *
 * 修复：在 classifyChatIntent 入口优先匹配 LLM_DRIVEN_SKILL_WORKFLOWS,命中则
 * 直接判定为 answer/actionType=skill.compose,走 LLM 流。
 *
 * 严禁:把 `触发工作流` / `触发任务` 加到这四个 prompt 模板里后,直接把修复回滚。
 */
describe("classifyChatIntent - LLM 驱动的快捷工作流 (v3.44.x-dev 回归)", () => {
  it("[修复] 分析询盘 → answer / skill.compose", () => {
    const result = classifyChatIntent(
      `[触发工作流: 分析询盘 · inquiry-grade]
[Skill: #inquiry-grade] [Agent: 询盘分拣员]

请对以下询盘进行深度分析,输出:
1. 客户意向强度评分(0-10分)
2. 客户画像速写

<询盘原文>HI, looking for solar inverters.</询盘原文>`,
    )
    expect(result.decision).toBe("answer")
    expect(result.actionType).toBe("skill.compose")
    expect(result.requiresApproval).toBe(false)
    expect(result.rationale).toContain("分析询盘")
  })

  it("[修复] 生成开发信 → answer / skill.compose", () => {
    const result = classifyChatIntent(
      `[触发工作流: 生成开发信 · dev-letter]
[Skill: #dev-letter] [Agent: 开发信写作专家]

请生成一封专业外贸开发信。

<客户背景>欧洲太阳能系统集成商</客户背景>`,
    )
    expect(result.decision).toBe("answer")
    expect(result.actionType).toBe("skill.compose")
    expect(result.rationale).toContain("生成开发信")
  })

  it("[修复] 创建报价单 → answer / skill.compose", () => {
    const result = classifyChatIntent(
      `[触发工作流: 创建报价单 · quote-gen]
[Skill: #quote-gen] [Agent: 报价策略顾问]

请为以下产品设计专业报价策略。

<产品明细>304不锈钢板 2mm, 20吨</产品明细>`,
    )
    expect(result.decision).toBe("answer")
    expect(result.actionType).toBe("skill.compose")
    expect(result.rationale).toContain("创建报价单")
  })

  it("[修复] 客户画像 → answer / skill.compose", () => {
    const result = classifyChatIntent(
      `[触发工作流: 客户画像 · customer-profile]
[Skill: #customer-profile] [Agent: 客户画像分析师]

请对以下企业进行穿透式客户画像分析。

<公司名称>Green Energy Systems GmbH</公司名称>`,
    )
    expect(result.decision).toBe("answer")
    expect(result.actionType).toBe("skill.compose")
    expect(result.rationale).toContain("客户画像")
  })

  it("[回归] 部署代码仍应走 deliverable", () => {
    const result = classifyChatIntent("请帮我部署最新的代码到生产环境")
    expect(result.decision).toBe("deliverable")
    expect(result.actionType).toBe("deploy")
  })

  it("[回归] 部署/发布 → deliverable", () => {
    // 「部署」命中 `/部署|发布上线|上线|publish|deploy|rollout/i`
    const result = classifyChatIntent("帮我部署一下最新的代码")
    expect(result.decision).toBe("deliverable")
    expect(result.actionType).toBe("deploy")
  })

  it("[回归] 纯问答 → answer / chat.answer", () => {
    const result = classifyChatIntent("今天天气怎么样?")
    expect(result.decision).toBe("answer")
    expect(result.actionType).toBe("chat.answer")
  })

  it("[回归] 通用触发工作流(非四个已知工作流)仍应走 deliverable", () => {
    // 未来新增的快捷工作流如果没在 LLM_DRIVEN_SKILL_WORKFLOWS 注册,
    // 应该安全降级为通用 deliverable(避免静默走 LLM 流)
    const result = classifyChatIntent(
      `[触发工作流: 未知的新工作流 · unknown]
请处理一些事情。`,
    )
    expect(result.decision).toBe("deliverable")
    expect(result.actionType).toBe("connector.call")
  })

  it("[回归] 显式触发任务(非四个已知工作流) → deliverable", () => {
    // 没有 [触发工作流: ...] 前缀,且 prompt 含发邮件意图 → 命中 email.send 通配
    const result = classifyChatIntent("触发任务: 帮我发邮件给客户")
    expect(result.decision).toBe("deliverable")
    // email.send 比 connector.call 优先级高(先匹配)
    expect(result.actionType).toBe("email.send")
  })
})
