/**
 * IM 入站路由回归测试（2026-11-06 生产事故）
 *
 * 事故：ImUserBinding 的唯一键是 [channel, platformUserId] 全平台唯一，用户在
 * default 工作区被误绑定后，自己工作区的飞书渠道账号收到的消息仍命中那条绑定，
 * 被路由进 default 工作区的私人会话 —— 项目空间里既收不到指令、也看不到历史。
 *
 * 修复：绑定必须与入站渠道账号同工作区才生效；项目绑定渠道 + 项目成员直聊时
 * 进入项目会话（project_chat_routed），外部客户仍走原有客服路径。
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const findUniqueBinding = vi.fn()
const findFirstMember = vi.fn()
const getOrCreateChatMapping = vi.fn()
const getOrCreateProjectExternalChatMapping = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    imUserBinding: { findUnique: (...args: unknown[]) => findUniqueBinding(...args) },
    projectMember: { findFirst: (...args: unknown[]) => findFirstMember(...args) },
  },
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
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
  getOrCreateChatMapping: (...args: unknown[]) => getOrCreateChatMapping(...args),
  getOrCreateProjectExternalChatMapping: (...args: unknown[]) =>
    getOrCreateProjectExternalChatMapping(...args),
}))

import { routeInboundMessage } from "../im-router"

const BASE_INPUT = {
  channel: "feishu",
  messageId: "om_1",
  chatId: "oc_1",
  senderId: "ou_07133724538792cae7e56ad069532cd2",
  msgType: "text",
  text: "帮我在项目里建一个任务",
}

const BOUND_IN_DEFAULT = {
  id: "bind-1",
  workspaceId: "default",
  channel: "feishu",
  platformUserId: BASE_INPUT.senderId,
  platformName: null,
  userId: "user-admin",
  workspaceRole: "OWNER",
  status: "active",
  bindCode: null,
  bindCodeExpireAt: null,
  boundAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
}

const USER_ACCOUNT = {
  id: "acc-user",
  workspaceId: "ws-user-dfb8200c",
  projectId: "proj-1",
  agentId: null,
}

beforeEach(() => {
  findUniqueBinding.mockReset()
  findFirstMember.mockReset()
  getOrCreateChatMapping.mockReset()
  getOrCreateProjectExternalChatMapping.mockReset()
  getOrCreateChatMapping.mockResolvedValue({
    mapping: { conversationId: "conv-personal" },
    created: false,
  })
  getOrCreateProjectExternalChatMapping.mockResolvedValue({
    mapping: { conversationId: "conv-project" },
    created: true,
  })
})

describe("routeInboundMessage 跨工作区隔离", () => {
  it("绑定属于其它工作区 + 本工作区渠道账号未绑定项目 → 返回绑定引导，不串到别人的会话", async () => {
    findUniqueBinding.mockResolvedValue(BOUND_IN_DEFAULT)

    const action = await routeInboundMessage({
      ...BASE_INPUT,
      account: { id: "acc-a", workspaceId: "ws-user-other", projectId: null, agentId: null },
    })

    expect(action.kind).toBe("bind_prompt")
    expect(getOrCreateChatMapping).not.toHaveBeenCalled()
  })

  it("绑定属于其它工作区 + 渠道账号绑定项目 → 作为外部客户进入项目会话", async () => {
    findUniqueBinding.mockResolvedValue(BOUND_IN_DEFAULT)

    const action = await routeInboundMessage({
      ...BASE_INPUT,
      account: USER_ACCOUNT,
    })

    expect(action.kind).toBe("project_chat_routed")
    if (action.kind === "project_chat_routed") {
      expect(action.workspaceId).toBe("ws-user-dfb8200c")
      expect(action.projectId).toBe("proj-1")
      expect(action.senderUserId).toBeNull()
    }
  })

  it("绑定属于本工作区但发送者不是项目成员 → 个人会话（行为不变）", async () => {
    findUniqueBinding.mockResolvedValue({ ...BOUND_IN_DEFAULT, workspaceId: "ws-user-dfb8200c" })
    findFirstMember.mockResolvedValue(null)

    const action = await routeInboundMessage({
      ...BASE_INPUT,
      account: USER_ACCOUNT,
    })

    expect(action.kind).toBe("chat_routed")
    expect(getOrCreateChatMapping).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-user-dfb8200c", userId: "user-admin" }),
    )
  })

  it("绑定属于本工作区且发送者是项目成员 → 项目会话并归属本人", async () => {
    findUniqueBinding.mockResolvedValue({ ...BOUND_IN_DEFAULT, workspaceId: "ws-user-dfb8200c" })
    findFirstMember.mockResolvedValue({ id: "pm-1", role: "OWNER" })

    const action = await routeInboundMessage({
      ...BASE_INPUT,
      account: USER_ACCOUNT,
    })

    expect(action.kind).toBe("project_chat_routed")
    if (action.kind === "project_chat_routed") {
      expect(action.senderUserId).toBe("user-admin")
      expect(action.agentId).toBeNull()
    }
    expect(getOrCreateProjectExternalChatMapping).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-user-dfb8200c",
        projectId: "proj-1",
        senderUserId: "user-admin",
      }),
    )
  })

  it("未绑定 + 渠道未绑定项目 → 原有绑定引导", async () => {
    findUniqueBinding.mockResolvedValue(null)

    const action = await routeInboundMessage({
      ...BASE_INPUT,
      account: { id: "acc-a", workspaceId: "ws-user-other", projectId: null, agentId: null },
    })

    expect(action.kind).toBe("bind_prompt")
  })
})
