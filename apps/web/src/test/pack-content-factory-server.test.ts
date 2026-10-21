/**
 * B3.2b-1：content-factory 包服务层运行时测试（宿主注入 fake db，不连接真实 PG）
 *
 * 验证迁移后的包 runtime 可被宿主驱动、operation 白名单与 manifest 一致、
 * workspaceId 由宿主上下文强制注入（禁止从请求体透传）。
 */
import { describe, it, expect, vi } from "vitest"
import type { PackRuntimeContext } from "@orrix/agent-os/event-contracts"
import { setPackHost } from "../../../../industry-packs/content-factory/src/server/host"
import { operations } from "../../../../industry-packs/content-factory/src/runtime"

function makeHost(db: Record<string, unknown>) {
  setPackHost({
    db,
    audit: async () => undefined,
    storeReceipt: async () => ({}),
    verifyReceiptHash: () => ({ valid: true }),
    quoteStudioBilling: () => ({}),
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as never)
}

function makeContext(workspaceId: string): PackRuntimeContext {
  return {
    packId: "content-factory",
    packVersion: "1.0.0",
    workspaceId,
    traceId: "test-trace",
    db: undefined,
    services: {} as PackRuntimeContext["services"],
  }
}

describe("content-factory pack runtime（B3.2b-1）", () => {
  it("operation 白名单与 manifest 声明一致（3 只读 + 2 写入）", () => {
    expect(Object.keys(operations).sort()).toEqual([
      "brief.list",
      "campaign.create",
      "campaign.list",
      "campaign.transition",
      "script.list",
    ])
  })

  it("campaign.list 强制使用宿主注入的 workspaceId 并透传筛选/分页", async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: "c1" }])
    makeHost({ campaign: { findMany } })

    const result = await operations["campaign.list"]!(
      { limit: 5, status: "DRAFT", workspaceId: "ws-attacker" },
      makeContext("ws-host"),
    )

    expect(findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-host", status: "DRAFT" },
      orderBy: { createdAt: "desc" },
      take: 5,
    })
    expect(result).toEqual([{ id: "c1" }])
  })

  it("brief.list 支持 campaignId 过滤；limit 上限 100", async () => {
    const findMany = vi.fn().mockResolvedValue([])
    makeHost({ creativeBrief: { findMany } })

    await operations["brief.list"]!(
      { limit: 500, campaignId: "cmp-1" },
      makeContext("ws-1"),
    )

    expect(findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-1", campaignId: "cmp-1" },
      orderBy: { createdAt: "desc" },
      take: 100,
    })
  })

  it("script.list 读取包 schema 的 videoScript 表", async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: "s1" }])
    makeHost({ videoScript: { findMany } })

    const result = await operations["script.list"]!({}, makeContext("ws-2"))

    expect(findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-2" },
      orderBy: { createdAt: "desc" },
      take: 20,
    })
    expect(result).toEqual([{ id: "s1" }])
  })
})
