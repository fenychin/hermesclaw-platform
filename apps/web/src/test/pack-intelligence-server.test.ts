/**
 * B3.3：industry-intelligence 包运行时测试（fake 包 db，不连接真实 PG）
 */
import { describe, it, expect, vi } from "vitest"
import type { PackRuntimeContext } from "@orrix/agent-os/event-contracts"
import { operations } from "../../../../industry-packs/industry-intelligence/src/runtime"

function makeContext(workspaceId: string, db: unknown): PackRuntimeContext {
  return {
    packId: "industry-intelligence",
    packVersion: "1.0.0",
    workspaceId,
    traceId: "test-intel",
    db,
    services: {} as PackRuntimeContext["services"],
  }
}

describe("industry-intelligence pack runtime（B3.3）", () => {
  it("operation 白名单与 manifest 声明一致（intel.list）", () => {
    expect(Object.keys(operations)).toEqual(["intel.list"])
  })

  it("intel.list 强制使用宿主 workspaceId，并支持 impactLevel 过滤与 limit 上限", async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: "intel-1" }])
    const ctx = makeContext("ws-host", { marketIntelligence: { findMany } })

    const result = await operations["intel.list"]!(
      { limit: 500, impactLevel: "high", workspaceId: "ws-attacker" },
      ctx,
    )

    expect(findMany).toHaveBeenCalledWith({
      where: { workspaceId: "ws-host", impactLevel: "high" },
      orderBy: { publishedAt: "desc" },
      take: 100,
    })
    expect(result).toEqual([{ id: "intel-1" }])
  })
})
