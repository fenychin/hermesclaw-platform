/**
 * P3-3 降级/回归双向演练（docker 实机演练的自动化等价证据）
 *
 * 演练时序（对应计划文档 P3-3 规格：kill hermes 容器 → chat 记忆读写无感降级
 * → 审计观测 → 重启容器 → 自动回归）：
 *   1. 降级向：hermes 不可达（fetch ECONNREFUSED）→ queryMemory/writeMemory 返回
 *      error + degradedTo（hermes.kernel.memory），不抛异常，调用方可接管 Prisma
 *      MemoryService 兜底，chat 主链路无感
 *   2. 审计观测：不可达产生可检索审计事件 hermes.remote.unreachable（60s 节流防风暴）
 *   3. 回归向：hermes 恢复后同一调用链自动回归 remote success，无人工干预
 *
 * 本机无 docker：以 fetch 桩模拟容器 kill/恢复的真实网络时序；
 * docker 实机演练登记部署主机执行（与 P3-2 DoD 处置一致）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { queryMemory, writeMemory } from "../memory-adapter"
import { resetUnreachableAuditThrottleForTest } from "../degradation-audit"
import { writeAuditLog } from "@/lib/server/audit"
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace"

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
}))

/** 模拟容器 kill 后的连接拒绝（与真实 undici fetch 失败形态对齐） */
const fetchErr = () => new TypeError("fetch failed: ECONNREFUSED 127.0.0.1:8000")

const readOkResponse = (key: string, value: unknown) =>
  new Response(
    JSON.stringify({ key, value, level: "long", writtenAt: "2026-09-03T00:00:00.000Z" }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  )

const writeOkResponse = () =>
  new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })

/** 审计为 fire-and-forget（动态 import + 异步写）：宏任务边界确保微任务队列排空 */
const flushAudit = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("P3-3 降级/回归双向演练", () => {
  beforeEach(() => {
    vi.stubEnv("HERMES_USE_MOCK", "")
    resetUnreachableAuditThrottleForTest()
    vi.mocked(writeAuditLog).mockClear()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("降级向｜读：hermes 不可达 → error + degradedTo 不抛异常 + 可检索审计事件", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(fetchErr())

    const r = await queryMemory("sess_drill", { key: "p33:degrade-read" })
    await flushAudit()

    expect(r.status).toBe("error")
    expect(r.errorCode).toBe("MEMORY_READ_ERROR")
    expect(r.reason).toContain("ECONNREFUSED")
    expect(r.degradedTo).toContain("hermes.kernel.memory")
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    expect(writeAuditLog).toHaveBeenCalledTimes(1)
    const arg = vi.mocked(writeAuditLog).mock.calls[0][0]
    expect(arg.action).toBe("hermes.remote.unreachable")
    expect(arg.targetType).toBe("service")
    expect(arg.targetId).toBe("hermes")
    expect(arg.actor).toBe("system")
    expect(arg.triggeredBy).toBe("system")
    expect(arg.workspaceId).toBe(SYSTEM_WORKSPACE_ID)
    expect(arg.riskLevel).toBe("medium")
    expect(arg.detail).toContain("/memory/read")
    expect(arg.detail).toContain("ECONNREFUSED")
  })

  it("降级向｜写：hermes 不可达 → error + degradedTo；节流窗口内风暴去重为一条审计", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(fetchErr())

    const w1 = await writeMemory("sess_drill", { key: "p33:degrade-write", value: 1 })
    const w2 = await writeMemory("sess_drill", { key: "p33:degrade-write", value: 2 })
    await flushAudit()

    expect(w1.status).toBe("error")
    expect(w1.errorCode).toBe("MEMORY_WRITE_ERROR")
    expect(w1.degradedTo).toContain("hermes.kernel.memory")
    expect(w2.status).toBe("error")
    expect(w2.errorCode).toBe("MEMORY_WRITE_ERROR")

    expect(writeAuditLog).toHaveBeenCalledTimes(1)
    expect(vi.mocked(writeAuditLog).mock.calls[0][0].detail).toContain("/memory/write")
  })

  it("回归向｜读：hermes 恢复后同一调用链自动回归 remote success（无人工干预）", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(fetchErr())
      .mockResolvedValueOnce(readOkResponse("p33:recover-read", { ok: 1 }))

    const degraded = await queryMemory("sess_drill", { key: "p33:recover-read" })
    expect(degraded.status).toBe("error")
    expect(degraded.degradedTo).toContain("hermes.kernel.memory")

    const recovered = await queryMemory("sess_drill", { key: "p33:recover-read" })
    expect(recovered.status).toBe("success")
    expect(recovered.entries).toHaveLength(1)
    expect(recovered.entries?.[0]?.value).toEqual({ ok: 1 })
    expect(recovered.entries?.[0]?.writtenAt).toBeTruthy()
    expect(recovered.degradedTo).toBeUndefined()

    await flushAudit()
    expect(writeAuditLog).toHaveBeenCalledTimes(1)
  })

  it("回归向｜写：hermes 恢复后自动回归 success + writtenKey", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(fetchErr())
      .mockResolvedValueOnce(writeOkResponse())

    const degraded = await writeMemory("sess_drill", { key: "p33:recover-write", value: 1 })
    expect(degraded.status).toBe("error")
    expect(degraded.errorCode).toBe("MEMORY_WRITE_ERROR")

    const recovered = await writeMemory("sess_drill", { key: "p33:recover-write", value: 2 })
    expect(recovered.status).toBe("success")
    expect(recovered.writtenKey).toBe("p33:recover-write")
  })

  it("审计面｜恢复后的成功调用不产生不可达审计事件（audit 只记故障不记常态）", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(readOkResponse("p33:healthy", null))

    const r = await queryMemory("sess_drill", { key: "p33:healthy" })
    await flushAudit()

    expect(r.status).toBe("success")
    expect(r.entries).toEqual([])
    expect(writeAuditLog).not.toHaveBeenCalled()
  })
})
