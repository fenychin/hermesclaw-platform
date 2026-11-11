/**
 * 渠道用途隔离（2026-11-07）回归测试
 *
 * 安全不变式：
 * 1. personal（个人入口）**禁止**绑定项目空间 —— 个人 DM 不得进入任何项目沙盒；
 * 2. personal 与 project_cs（项目客服入口）**禁止复用同一平台应用凭据** ——
 *    否则入站 app_id 无法消歧（2026-11-06 生产 409 事故同型根因）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const findMany = vi.fn()
const update = vi.fn()
const upsert = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    imChannelAccount: {
      findMany: (...a: unknown[]) => findMany(...a),
      findUnique: vi.fn(async () => null),
      update: (...a: unknown[]) => update(...a),
      upsert: (...a: unknown[]) => upsert(...a),
      delete: vi.fn(async () => null),
    },
    project: { findFirst: vi.fn(async () => ({ id: "proj-1" })) },
    agent: { findFirst: vi.fn(async () => ({ id: "agent-1" })) },
    projectMember: { findFirst: vi.fn(async () => ({ id: "pm-1" })) },
    imUserBinding: { findUnique: vi.fn(async () => null) },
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
  ChannelPurposeError,
  updateChannelAccount,
  upsertChannelAccount,
} from "../channel-accounts"

beforeEach(() => {
  findMany.mockReset()
  update.mockReset()
  upsert.mockReset()
  findMany.mockResolvedValue([])
})

describe("personal 入口禁止绑定项目", () => {
  it("updateChannelAccount(purpose=personal, projectId=xxx) 直接抛 ChannelPurposeError，不触库", async () => {
    await expect(
      updateChannelAccount("ws-1", "feishu", { projectId: "proj-1" }, "personal"),
    ).rejects.toBeInstanceOf(ChannelPurposeError)
    expect(update).not.toHaveBeenCalled()
  })

  it("personal 解绑（projectId=null）是允许的（幂等清理）", async () => {
    update.mockResolvedValue({
      id: "acc-1",
      workspaceId: "ws-1",
      channel: "feishu",
      purpose: "personal",
      displayName: null,
      ingressMode: "webhook",
      enabled: true,
      encryptedCredentials: "enc:{}",
      credentialHint: null,
      projectId: null,
      agentId: null,
      lastEventAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const summary = await updateChannelAccount("ws-1", "feishu", { projectId: null }, "personal")
    expect(summary?.purpose).toBe("personal")
    expect(update).toHaveBeenCalled()
  })

  it("project_cs 允许绑定项目", async () => {
    update.mockResolvedValue({
      id: "acc-cs",
      workspaceId: "ws-1",
      channel: "feishu",
      purpose: "project_cs",
      displayName: null,
      ingressMode: "webhook",
      enabled: true,
      encryptedCredentials: "enc:{}",
      credentialHint: null,
      projectId: "proj-1",
      agentId: null,
      lastEventAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const summary = await updateChannelAccount("ws-1", "feishu", { projectId: "proj-1" }, "project_cs")
    expect(summary?.purpose).toBe("project_cs")
    expect(summary?.projectId).toBe("proj-1")
  })
})

describe("个人入口与客服入口不得复用同一 App ID", () => {
  it("保存 project_cs 时若 appId 与 personal 相同 → ChannelPurposeError", async () => {
    findMany.mockResolvedValue([
      {
        id: "acc-personal",
        purpose: "personal",
        encryptedCredentials: `enc:${JSON.stringify({ appId: "cli_same", appSecret: "s" })}`,
      },
    ])

    await expect(
      upsertChannelAccount({
        workspaceId: "ws-1",
        channel: "feishu",
        purpose: "project_cs",
        credentials: { appId: "cli_same", appSecret: "another", verificationToken: "vt" },
      }),
    ).rejects.toBeInstanceOf(ChannelPurposeError)
    expect(upsert).not.toHaveBeenCalled()
  })

  it("独立 appId 正常保存", async () => {
    findMany.mockResolvedValue([
      {
        id: "acc-personal",
        purpose: "personal",
        encryptedCredentials: `enc:${JSON.stringify({ appId: "cli_personal", appSecret: "s" })}`,
      },
    ])
    upsert.mockResolvedValue({
      id: "acc-cs",
      workspaceId: "ws-1",
      channel: "feishu",
      purpose: "project_cs",
      displayName: null,
      ingressMode: "webhook",
      enabled: true,
      encryptedCredentials: "enc:{}",
      credentialHint: "appId=cli****cs",
      projectId: null,
      agentId: null,
      lastEventAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    const summary = await upsertChannelAccount({
      workspaceId: "ws-1",
      channel: "feishu",
      purpose: "project_cs",
      credentials: { appId: "cli_cs", appSecret: "another", verificationToken: "vt" },
    })
    expect(summary.purpose).toBe("project_cs")
    expect(upsert).toHaveBeenCalled()
  })
})
