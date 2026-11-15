/**
 * 入站渠道账号消歧回归测试（2026-11-06 生产事故）
 *
 * 事故：同一飞书应用（cli_a94c852691385bb7）被两个工作区重复配置为
 * ImChannelAccount 后，appId 线索同时命中两条账号 → findAccountForIngress
 * 返回 ambiguous → webhook 对每条飞书消息返回 409，用户「在项目空间里发指令
 * 完全没反应、定时任务也收不到」。
 *
 * 修复：payload 增加发送者 open_id 线索，ambiguous 时用发送者已生效的
 * ImUserBinding 反查所属工作区，唯一定位应使用的渠道账号。
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const findUniqueAccount = vi.fn()
const findManyAccount = vi.fn()
const findUniqueBinding = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    imChannelAccount: {
      findUnique: (...args: unknown[]) => findUniqueAccount(...args),
      findMany: (...args: unknown[]) => findManyAccount(...args),
    },
    imUserBinding: {
      findUnique: (...args: unknown[]) => findUniqueBinding(...args),
    },
  },
}))

vi.mock("@/lib/server/crypto", () => ({
  encryptCredential: vi.fn(async (v: string) => `enc:${v}`),
  decryptCredential: vi.fn(async (v: string) => v.replace(/^enc:/, "")),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/server/notification-channels/feishu-oauth", () => ({
  getFeishuOAuthConfig: () => null,
}))

vi.mock("@/lib/server/notification-channels/wecom-oauth", () => ({
  getWecomOAuthConfig: () => null,
}))

import {
  extractIngressAccountHints,
  findAccountForIngress,
  type ImChannelAccountRow,
} from "../channel-accounts"

function accountRow(workspaceId: string, appId = "cli_a94c852691385bb7"): ImChannelAccountRow {
  return {
    id: `acc-${workspaceId}`,
    workspaceId,
    channel: "feishu",
    displayName: null,
    ingressMode: "webhook",
    enabled: true,
    encryptedCredentials: `enc:${JSON.stringify({ appId, appSecret: "s", verificationToken: "t" })}`,
    credentialHint: null,
    projectId: null,
    agentId: null,
    lastEventAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

const FEISHU_EVENT = JSON.stringify({
  schema: "2.0",
  header: { event_type: "im.message.receive_v1", app_id: "cli_a94c852691385bb7", token: "t" },
  event: {
    sender: { sender_id: { open_id: "ou_07133724538792cae7e56ad069532cd2" } },
    message: { chat_id: "oc_x", message_id: "om_x", message_type: "text", content: '{"text":"hi"}' },
  },
})

beforeEach(() => {
  findUniqueAccount.mockReset()
  findManyAccount.mockReset()
  findUniqueBinding.mockReset()
})

describe("extractIngressAccountHints", () => {
  it("提取 v2.0 事件的 appId / token / 发送者 open_id", () => {
    const hints = extractIngressAccountHints("feishu", FEISHU_EVENT)
    expect(hints.appId).toBe("cli_a94c852691385bb7")
    expect(hints.verificationToken).toBe("t")
    expect(hints.senderId).toBe("ou_07133724538792cae7e56ad069532cd2")
  })

  it("url_verification 握手无 event 时不报错，senderId 为 null", () => {
    const hints = extractIngressAccountHints(
      "feishu",
      JSON.stringify({ type: "url_verification", token: "t", challenge: "c" }),
    )
    expect(hints.senderId).toBeNull()
  })

  it("非法 JSON 返回空线索（不抛错）", () => {
    expect(extractIngressAccountHints("feishu", "not-json")).toEqual({})
  })
})

describe("findAccountForIngress 多工作区同应用消歧", () => {
  it("按发送者 open_id 的生效绑定定位工作区，避免 409", async () => {
    findManyAccount.mockResolvedValue([accountRow("default"), accountRow("ws-user-dfb8200c")])
    findUniqueBinding.mockResolvedValue({ workspaceId: "ws-user-dfb8200c", status: "active" })

    const resolution = await findAccountForIngress(
      "feishu",
      null,
      extractIngressAccountHints("feishu", FEISHU_EVENT),
    )

    expect(resolution.kind).toBe("account")
    if (resolution.kind === "account") {
      expect(resolution.account.workspaceId).toBe("ws-user-dfb8200c")
    }
  })

  it("发送者无生效绑定时返回 ambiguous，并给出冲突工作区清单", async () => {
    findManyAccount.mockResolvedValue([accountRow("default"), accountRow("ws-user-dfb8200c")])
    findUniqueBinding.mockResolvedValue(null)

    const resolution = await findAccountForIngress(
      "feishu",
      null,
      extractIngressAccountHints("feishu", FEISHU_EVENT),
    )

    expect(resolution.kind).toBe("ambiguous")
    if (resolution.kind === "ambiguous") {
      expect(resolution.enabledCount).toBe(2)
      expect(resolution.workspaces).toEqual(["default", "ws-user-dfb8200c"])
    }
  })

  it("只有单个启用账号时直接命中（无需线索）", async () => {
    findManyAccount.mockResolvedValue([accountRow("ws-user-dfb8200c")])

    const resolution = await findAccountForIngress("feishu", null, {})

    expect(resolution.kind).toBe("account")
    if (resolution.kind === "account") {
      expect(resolution.account.workspaceId).toBe("ws-user-dfb8200c")
    }
  })
})
