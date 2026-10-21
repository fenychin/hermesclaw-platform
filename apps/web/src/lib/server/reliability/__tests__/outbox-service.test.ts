/**
 * B8：outbox / dead-letter 服务单元测试（fake db）
 */
import { describe, it, expect, vi } from "vitest"
import {
  OUTBOX_MAX_ATTEMPTS,
  claimDueOutboxEvents,
  enqueueOutbox,
  markOutboxFailed,
  markOutboxSent,
  resolveDeadLetter,
  type ReliabilityDeps,
} from "../outbox-service"

function makeDeps() {
  const created: unknown[] = []
  const updated: unknown[] = []
  const deadCreated: unknown[] = []
  const db = {
    operationOutbox: {
      create: vi.fn(async (args: unknown) => {
        created.push(args)
        return { id: "ob-1" }
      }),
      findMany: vi.fn(async () => []),
      update: vi.fn(async (args: unknown) => {
        updated.push(args)
        return {}
      }),
    },
    deadLetterJob: {
      create: vi.fn(async (args: unknown) => {
        deadCreated.push(args)
        return { id: "dl-1" }
      }),
      findMany: vi.fn(async () => []),
      update: vi.fn(async () => ({})),
    },
  }
  const deps: ReliabilityDeps = { db: db as never }
  return { deps, created, updated, deadCreated, db }
}

describe("B8 reliability outbox / dead-letter", () => {
  it("enqueueOutbox 写入 pending 事件", async () => {
    const { deps, created } = makeDeps()
    await enqueueOutbox(
      {
        workspaceId: "ws-1",
        eventType: "pack.installed",
        aggregateType: "pack",
        aggregateId: "content-factory",
        payload: { version: "1.0.0" },
      },
      deps,
    )
    expect(created).toHaveLength(1)
    expect(JSON.stringify(created[0])).toContain('"status":"pending"')
  })

  it("claimDueOutboxEvents 读取 pending 且 limit 上限 500", async () => {
    const { deps, db } = makeDeps()
    await claimDueOutboxEvents({ limit: 9999 }, deps)
    expect(db.operationOutbox.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 500 }),
    )
  })

  it("发送失败未达上限 → 保持 pending 并累计 attempts", async () => {
    const { deps, updated, deadCreated } = makeDeps()
    const result = await markOutboxFailed(
      {
        id: "ob-1",
        workspaceId: "ws-1",
        eventType: "pack.installed",
        aggregateId: "pack",
        payload: {},
        error: "boom",
        attempts: 1,
      },
      deps,
    )
    expect(result.deadLettered).toBe(false)
    expect(JSON.stringify(updated[0])).toContain('"attempts":2')
    expect(deadCreated).toHaveLength(0)
  })

  it("达到最大重试次数 → outbox dead + 写入 DeadLetterJob", async () => {
    const { deps, deadCreated } = makeDeps()
    const result = await markOutboxFailed(
      {
        id: "ob-1",
        workspaceId: "ws-1",
        eventType: "pack.installed",
        aggregateId: "pack",
        payload: {},
        error: "boom",
        attempts: OUTBOX_MAX_ATTEMPTS - 1,
      },
      deps,
    )
    expect(result.deadLettered).toBe(true)
    expect(deadCreated).toHaveLength(1)
    expect(JSON.stringify(deadCreated[0])).toContain('"kind":"outbox"')
  })

  it("markOutboxSent / resolveDeadLetter 更新状态", async () => {
    const { deps, db } = makeDeps()
    await markOutboxSent("ob-1", deps)
    await resolveDeadLetter({ workspaceId: "ws-1", id: "dl-1", resolvedBy: "admin" }, deps)
    expect(db.operationOutbox.update).toHaveBeenCalled()
    expect(db.deadLetterJob.update).toHaveBeenCalled()
  })
})
