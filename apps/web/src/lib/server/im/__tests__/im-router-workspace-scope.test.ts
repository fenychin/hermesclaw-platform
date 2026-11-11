/**
 * IM 入站路由回归测试（2026-11-07 入口隔离模型）
 *
 * 安全模型（Workspace ADMIN 指令）：
 * - 个人入口（personal）：定时任务 + 个人助手；项目上下文必须经 /project 显式选择，
 *   且每条消息都按 ProjectMember 重新授权；未选择项目时绝不进入任何项目沙盒。
 * - 项目客服入口（project_cs）：外部客户专用；不查询/不使用 ImUserBinding，
 *   所有消息只进该项目客服会话。
 * - 绑定必须与入站渠道账号同工作区，跨工作区绑定不得劫持消息。
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const findUniqueBinding = vi.fn()
const findUniqueMapping = vi.fn()
const findFirstMember = vi.fn()
const findManyMember = vi.fn()
const findFirstProject = vi.fn()
const findManyProject = vi.fn()
const getOrCreatePersonalChatMapping = vi.fn()
const getOrCreateProjectExternalChatMapping = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    imUserBinding: {
      findUnique: (...a: unknown[]) => findUniqueBinding(...a),
      update: vi.fn(async () => ({})),
    },
    imChatMapping: { findUnique: (...a: unknown[]) => findUniqueMapping(...a) },
    projectMember: {
      findFirst: (...a: unknown[]) => findFirstMember(...a),
      findMany: (...a: unknown[]) => findManyMember(...a),
    },
    project: {
      findFirst: (...a: unknown[]) => findFirstProject(...a),
      findMany: (...a: unknown[]) => findManyProject(...a),
    },
  },
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn(async () => undefined),
}))

vi.mock("../binding-codes", () => {
  class BindCodeError extends Error {
    constructor(readonly code: string, message: string) {
      super(message)
    }
  }
  return { BindCodeError, consumeBindCode: vi.fn() }
})

vi.mock("../chat-mappings", () => ({
  getOrCreatePersonalChatMapping: (...a: unknown[]) => getOrCreatePersonalChatMapping(...a),
  getOrCreateProjectExternalChatMapping: (...a: unknown[]) =>
    getOrCreateProjectExternalChatMapping(...a),
}))

import { routeInboundMessage } from "../im-router"

const SENDER = "ou_07133724538792cae7e56ad069532cd2"

const BASE = {
  channel: "feishu",
  messageId: "om_1",
  chatId: "oc_1",
  senderId: SENDER,
  msgType: "text",
}

const PERSONAL_ACCOUNT = {
  id: "acc-personal",
  workspaceId: "ws-1",
  purpose: "personal",
  projectId: null,
  agentId: null,
}

const CS_ACCOUNT = {
  id: "acc-cs",
  workspaceId: "ws-1",
  purpose: "project_cs",
  projectId: "proj-1",
  agentId: "agent-cs",
}

const BINDING = {
  id: "bind-1",
  workspaceId: "ws-1",
  channel: "feishu",
  platformUserId: SENDER,
  platformName: "用户896678",
  userId: "user-1",
  workspaceRole: "OWNER",
  status: "active",
  activeProjectId: null as string | null,
  bindCode: null,
  bindCodeExpireAt: null,
  boundAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
}

const PERSONAL_MAPPING_RESULT = {
  mapping: { id: "map-1", conversationId: "conv-personal", projectId: null },
  created: true,
}

const PROJECT_MAPPING_RESULT = {
  mapping: { id: "map-1", conversationId: "conv-project", projectId: "proj-1" },
  created: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  getOrCreatePersonalChatMapping.mockResolvedValue(PERSONAL_MAPPING_RESULT)
  getOrCreateProjectExternalChatMapping.mockResolvedValue(PROJECT_MAPPING_RESULT)
  findManyMember.mockResolvedValue([{ projectId: "proj-1", role: "OWNER" }])
  findManyProject.mockResolvedValue([{ id: "proj-1", name: "外贸事业部", status: "active" }])
  findFirstProject.mockResolvedValue({ id: "proj-1", name: "外贸事业部" })
})

describe("个人入口：默认绝不进入项目沙盒", () => {
  it("已绑定成员、无项目上下文 → 个人助手会话（chat_routed），不调用项目映射", async () => {
    findUniqueBinding.mockResolvedValue(BINDING)
    findUniqueMapping.mockResolvedValue(null)

    const action = await routeInboundMessage({ ...BASE, text: "你好", account: PERSONAL_ACCOUNT })

    expect(action.kind).toBe("chat_routed")
    expect(getOrCreatePersonalChatMapping).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", userId: "user-1" }),
    )
    expect(getOrCreateProjectExternalChatMapping).not.toHaveBeenCalled()
  })

  it("历史遗留 mapping.projectId 不再决定归属（activeProjectId 为空 → 个人助手）", async () => {
    findUniqueBinding.mockResolvedValue(BINDING)
    findUniqueMapping.mockResolvedValue({
      id: "map-1",
      workspaceId: "ws-1",
      projectId: "proj-legacy",
      conversationId: "conv-legacy-project",
    })

    const action = await routeInboundMessage({ ...BASE, text: "测试", account: PERSONAL_ACCOUNT })

    expect(action.kind).toBe("chat_routed")
    expect(getOrCreatePersonalChatMapping).toHaveBeenCalled()
    expect(getOrCreateProjectExternalChatMapping).not.toHaveBeenCalled()
  })

  it("绑定属于其它工作区 → 绑定引导（不得跨工作区劫持）", async () => {
    findUniqueBinding.mockResolvedValue({ ...BINDING, workspaceId: "ws-other" })

    const action = await routeInboundMessage({ ...BASE, text: "你好", account: PERSONAL_ACCOUNT })

    expect(action.kind).toBe("bind_prompt")
    expect(getOrCreatePersonalChatMapping).not.toHaveBeenCalled()
  })
})

describe("个人入口：/project 显式切换 + 逐消息授权", () => {
  it("/projects 列出我参与的项目", async () => {
    findUniqueBinding.mockResolvedValue(BINDING)

    const action = await routeInboundMessage({ ...BASE, text: "/projects", account: PERSONAL_ACCOUNT })

    expect(action.kind).toBe("command_reply")
    if (action.kind === "command_reply") {
      expect(action.reply).toContain("外贸事业部")
    }
  })

  it("/project 外贸事业部 → 写入项目上下文（归属本人）", async () => {
    findUniqueBinding.mockResolvedValue(BINDING)

    const action = await routeInboundMessage({
      ...BASE,
      text: "/project 外贸事业部",
      account: PERSONAL_ACCOUNT,
    })

    expect(action.kind).toBe("command_reply")
    expect(getOrCreateProjectExternalChatMapping).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "proj-1", senderUserId: "user-1" }),
    )
    expect(getOrCreatePersonalChatMapping).not.toHaveBeenCalled()
  })

  it("/project 未参与的项目 → 拒绝并给出可用列表", async () => {
    findUniqueBinding.mockResolvedValue(BINDING)

    const action = await routeInboundMessage({
      ...BASE,
      text: "/project 不存在的项目",
      account: PERSONAL_ACCOUNT,
    })

    expect(action.kind).toBe("command_reply")
    expect(getOrCreateProjectExternalChatMapping).not.toHaveBeenCalled()
    if (action.kind === "command_reply") {
      expect(action.reply).toContain("未找到")
    }
  })

  it("Web 开关打开（activeProjectId）且仍是成员 → project_chat_routed（归属本人）", async () => {
    findUniqueBinding.mockResolvedValue({ ...BINDING, activeProjectId: "proj-1" })
    findUniqueMapping.mockResolvedValue({
      id: "map-1",
      workspaceId: "ws-1",
      projectId: "proj-1",
      conversationId: "conv-project",
    })
    findFirstMember.mockResolvedValue({ id: "pm-1" })

    const action = await routeInboundMessage({ ...BASE, text: "查一下本周订单", account: PERSONAL_ACCOUNT })

    expect(action.kind).toBe("project_chat_routed")
    if (action.kind === "project_chat_routed") {
      expect(action.projectId).toBe("proj-1")
      expect(action.senderUserId).toBe("user-1")
      expect(action.senderName).toBe("用户896678")
    }
  })

  it("开关指向的项目失效（成员被移出）→ 强制回个人助手", async () => {
    findUniqueBinding.mockResolvedValue({ ...BINDING, activeProjectId: "proj-1" })
    findUniqueMapping.mockResolvedValue({
      id: "map-1",
      workspaceId: "ws-1",
      projectId: "proj-1",
      conversationId: "conv-project",
    })
    findFirstMember.mockResolvedValue(null)

    const action = await routeInboundMessage({ ...BASE, text: "查一下本周订单", account: PERSONAL_ACCOUNT })

    expect(action.kind).toBe("command_reply")
    expect(getOrCreatePersonalChatMapping).toHaveBeenCalled()
    expect(getOrCreateProjectExternalChatMapping).not.toHaveBeenCalled()
  })

  it("/personal → 退出项目上下文", async () => {
    findUniqueBinding.mockResolvedValue(BINDING)

    const action = await routeInboundMessage({ ...BASE, text: "/personal", account: PERSONAL_ACCOUNT })

    expect(action.kind).toBe("command_reply")
    expect(getOrCreatePersonalChatMapping).toHaveBeenCalled()
  })
})

describe("项目客服入口：与个人入口物理隔离", () => {
  it("外部客户消息 → 项目客服会话，且完全不查询 ImUserBinding", async () => {
    const action = await routeInboundMessage({
      ...BASE,
      senderId: "ou_customer_unknown",
      text: "请问报价多少",
      account: CS_ACCOUNT,
    })

    expect(action.kind).toBe("project_chat_routed")
    if (action.kind === "project_chat_routed") {
      expect(action.projectId).toBe("proj-1")
      expect(action.senderUserId).toBeNull()
      expect(action.agentId).toBe("agent-cs")
    }
    expect(findUniqueBinding).not.toHaveBeenCalled()
    expect(getOrCreatePersonalChatMapping).not.toHaveBeenCalled()
  })

  it("客服入口禁止 /bind（不得产生平台身份）", async () => {
    const action = await routeInboundMessage({
      ...BASE,
      text: "/bind 123456",
      account: CS_ACCOUNT,
    })

    expect(action.kind).toBe("command_reply")
    if (action.kind === "command_reply") {
      expect(action.reply).toContain("不支持绑定")
    }
    expect(findUniqueBinding).not.toHaveBeenCalled()
    expect(getOrCreateProjectExternalChatMapping).not.toHaveBeenCalled()
  })

  it("客服入口未绑定项目 → 直接拒绝，不落任何项目数据", async () => {
    const action = await routeInboundMessage({
      ...BASE,
      text: "你好",
      account: { ...CS_ACCOUNT, projectId: null },
    })

    expect(action.kind).toBe("command_reply")
    expect(getOrCreateProjectExternalChatMapping).not.toHaveBeenCalled()
  })

  it("已绑定平台的用户从客服入口发消息 → 仍按外部客户处理（个人会话不可达）", async () => {
    findUniqueBinding.mockResolvedValue(BINDING)

    const action = await routeInboundMessage({ ...BASE, text: "你好", account: CS_ACCOUNT })

    expect(action.kind).toBe("project_chat_routed")
    if (action.kind === "project_chat_routed") {
      expect(action.senderUserId).toBeNull()
    }
    expect(findUniqueBinding).not.toHaveBeenCalled()
  })
})

describe("Slack 普通消息命令（平台保留 / 前缀）", () => {
  it("[长期红线] 未绑定提示使用 !bind 普通消息语法（不能教用户 /bind）", async () => {
    findUniqueBinding.mockResolvedValue(null)

    const action = await routeInboundMessage({
      ...BASE,
      channel: "slack",
      text: "你好",
      account: PERSONAL_ACCOUNT,
    })

    expect(action.kind).toBe("bind_prompt")
    if (action.kind === "bind_prompt") {
      expect(action.reply).toContain("!bind")
      expect(action.reply).not.toContain("回复：/bind")
    }
  })

  it("[长期红线] !help 翻译为内部 /help 并返回 Slack 前缀帮助", async () => {
    const action = await routeInboundMessage({
      ...BASE,
      channel: "slack",
      text: "!help",
      account: PERSONAL_ACCOUNT,
    })

    expect(action.kind).toBe("help")
    if (action.kind === "help") {
      expect(action.reply).toContain("!bind")
      expect(action.reply).toContain("!project")
    }
  })
})
