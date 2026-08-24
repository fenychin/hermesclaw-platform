/**
 * M9 RuntimeIncidentMonitor 单元测试
 *
 * 覆盖三类事件分类：
 * - A 类：自动可恢复故障（心跳超时/进程崩溃）→ 自动 fallback
 * - B 类：连续 fallback 失败 → 报警不自动
 * - C 类：资源边界（跨 workspace 或高成本 provider）→ 触发审批
 *
 * 关于 30 秒崩溃到 fallback 完成时间的真实情况：
 *   本测试套件**无法证明真实生产路径下"30 秒内完成 fallback"的硬指标**。
 *   理由（详细说明见测试文件底部 describe 块）：
 *   1. mock 端口下 scanRuntime 不发起真实 I/O，scanDuration ≈ 0ms 是必然结果；
 *   2. 没有真实 process crash 等待、没有真实 fallback provider 切换；
 *   3. 真实 30s 端到端时间需要 staging 环境 + 真实 Prisma + 真实 webhook 投递
 *      才能验证。
 *
 *   本套件可保证的：
 *   - 三类事件分类决策正确
 *   - 状态机推进逻辑正确
 *   - cooldown 在真实墙钟时间下工作正常（有专门的 1.5s 真实等待测试）
 *   - mock 端口下从 scanRuntime 到 reportFallbackResult 的纯逻辑路径耗时 < 30s
 *
 *   本套件无法保证的：
 *   - 真实进程崩溃 → 真实 fallback 完成的端到端墙钟时间
 */

import { describe, it, expect, vi } from "vitest"
import {
  RuntimeIncidentMonitor,
  IncidentClassification,
  AlarmChannel,
  FallbackStrategy,
  decideFallback,
  decideAlarm,
  type IncidentRepositoryPort,
  type AlarmDispatcherPort,
  type FallbackDecisionInput,
} from "../runtime-incident-monitor"

// ============================================================
// Mock Ports
// ============================================================

function makeMockRepo(): IncidentRepositoryPort & {
  created: any[]
  updated: Array<{ incidentId: string; patch: any }>
} {
  const created: any[] = []
  const updated: Array<{ incidentId: string; patch: any }> = []
  return {
    created,
    updated,
    createIncident: vi.fn(async (input) => {
      const incidentId = `inc-${created.length + 1}`
      created.push({ ...input, incidentId })
      return { incidentId }
    }) as any,
    updateIncident: vi.fn(async (incidentId, patch) => {
      updated.push({ incidentId, patch })
    }) as any,
    listIncidents: vi.fn(async () => []),
  }
}

function makeMockAlarm(): AlarmDispatcherPort & { dispatched: any[] } {
  const dispatched: any[] = []
  return {
    dispatched,
    dispatch: vi.fn(async (input) => {
      dispatched.push(input)
      return { delivered: true }
    }),
  }
}

// ============================================================
// decideFallback 单元测试
// ============================================================

describe("decideFallback — 三类事件分类决策", () => {
  it("A 类：所有候选可用且同 workspace 低成本 → switch_provider 自动可恢复", () => {
    const decision = decideFallback({
      primaryProviderId: "primary",
      candidates: [
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
      severity: "high",
      consecutiveFallbackFailures: 0,
    })
    expect(decision.classification).toBe(IncidentClassification.AUTO_RECOVERABLE)
    expect(decision.strategy).toBe(FallbackStrategy.SWITCH_PROVIDER)
    expect(decision.providerId).toBe("p1")
  })

  it("B 类：所有候选 provider 不可用 → escalate 人工介入", () => {
    const decision = decideFallback({
      primaryProviderId: "primary",
      candidates: [
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: false },
        { providerId: "p2", costMultiplier: 1.5, sameWorkspace: true, available: false },
      ],
      severity: "high",
      consecutiveFallbackFailures: 0,
    })
    expect(decision.classification).toBe(IncidentClassification.HUMAN_INTERVENTION_REQUIRED)
    expect(decision.strategy).toBe(FallbackStrategy.ESCALATE)
    expect(decision.providerId).toBeUndefined()
  })

  it("B 类：连续 3 次以上 fallback 失败 → escalate", () => {
    const decision = decideFallback({
      primaryProviderId: "primary",
      candidates: [
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
      severity: "high",
      consecutiveFallbackFailures: 3,
    })
    expect(decision.classification).toBe(IncidentClassification.HUMAN_INTERVENTION_REQUIRED)
    expect(decision.strategy).toBe(FallbackStrategy.ESCALATE)
  })

  it("C 类：跨 workspace 候选 → resource_boundary 需审批", () => {
    const decision = decideFallback({
      primaryProviderId: "primary",
      candidates: [
        { providerId: "p-cross", costMultiplier: 1.0, sameWorkspace: false, available: true },
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: false },
      ],
      severity: "high",
      consecutiveFallbackFailures: 0,
    })
    expect(decision.classification).toBe(IncidentClassification.RESOURCE_BOUNDARY)
    expect(decision.providerId).toBe("p-cross")
  })

  it("C 类：高成本候选（costMultiplier > 1.5）→ resource_boundary 需审批", () => {
    const decision = decideFallback({
      primaryProviderId: "primary",
      candidates: [
        { providerId: "p-expensive", costMultiplier: 2.0, sameWorkspace: true, available: true },
      ],
      severity: "high",
      consecutiveFallbackFailures: 0,
    })
    expect(decision.classification).toBe(IncidentClassification.RESOURCE_BOUNDARY)
    expect(decision.providerId).toBe("p-expensive")
  })
})

// ============================================================
// decideAlarm 单元测试
// ============================================================

describe("decideAlarm — severity 驱动报警", () => {
  it("critical severity 触发 webhook 报警", () => {
    expect(decideAlarm("critical")).toEqual({
      shouldAlarm: true,
      channel: AlarmChannel.WEBHOOK,
    })
  })
  it("high severity 触发 webhook 报警", () => {
    expect(decideAlarm("high")).toEqual({
      shouldAlarm: true,
      channel: AlarmChannel.WEBHOOK,
    })
  })
  it("medium severity 不报警", () => {
    expect(decideAlarm("medium")).toEqual({
      shouldAlarm: false,
      channel: AlarmChannel.NONE,
    })
  })
  it("low severity 不报警", () => {
    expect(decideAlarm("low")).toEqual({
      shouldAlarm: false,
      channel: AlarmChannel.NONE,
    })
  })
})

// ============================================================
// RuntimeIncidentMonitor 集成测试
// ============================================================

describe("RuntimeIncidentMonitor — 完整流程", () => {
  it("心跳超时（无崩溃）→ A 类自动 fallback + 报警（high severity）", async () => {
    const repo = makeMockRepo()
    const alarm = makeMockAlarm()
    const monitor = new RuntimeIncidentMonitor({ repo, alarm })

    const result = await monitor.scanRuntime({
      runtimeId: "rt-1",
      workspaceId: "ws-1",
      lastHeartbeatAt: new Date(Date.now() - 35_000), // 35 秒前
      processAlive: true,
      consecutiveTimeouts: 1,
      candidates: [
        { providerId: "p-backup", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
    })

    expect(result.incidentId).toBeTruthy()
    expect(result.classification).toBe(IncidentClassification.AUTO_RECOVERABLE)
    expect(result.decision.strategy).toBe(FallbackStrategy.SWITCH_PROVIDER)
    expect(result.decision.providerId).toBe("p-backup")

    // repo 记录
    expect(repo.created[0].type).toBe("heartbeat_timeout")
    expect(repo.created[0].severity).toBe("high")
    expect(repo.updated.find((u) => u.patch.fallbackStrategy)).toBeTruthy()

    // alarm 触发（high → webhook）
    expect(alarm.dispatched.length).toBe(1)
    expect(alarm.dispatched[0].channel).toBe(AlarmChannel.WEBHOOK)
    expect(alarm.dispatched[0].incidentId).toBe(result.incidentId)
  })

  it("进程崩溃 → critical severity → 报警 + escalate（如无可用候选）", async () => {
    const repo = makeMockRepo()
    const alarm = makeMockAlarm()
    const monitor = new RuntimeIncidentMonitor({ repo, alarm })

    const result = await monitor.scanRuntime({
      runtimeId: "rt-2",
      workspaceId: "ws-1",
      lastHeartbeatAt: null,
      processAlive: false,
      consecutiveTimeouts: 3,
      candidates: [
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: false },
      ],
    })

    expect(result.classification).toBe(IncidentClassification.HUMAN_INTERVENTION_REQUIRED)
    expect(result.decision.strategy).toBe(FallbackStrategy.ESCALATE)
    expect(repo.created[0].type).toBe("process_crash")
    expect(repo.created[0].severity).toBe("critical")
    expect(alarm.dispatched.length).toBe(1)
    expect(alarm.dispatched[0].severity).toBe("critical")
  })

  it("资源边界 fallback → C 类需审批（不自动触发）", async () => {
    const repo = makeMockRepo()
    const alarm = makeMockAlarm()
    const monitor = new RuntimeIncidentMonitor({ repo, alarm })

    const result = await monitor.scanRuntime({
      runtimeId: "rt-3",
      workspaceId: "ws-1",
      lastHeartbeatAt: new Date(Date.now() - 40_000),
      processAlive: true,
      consecutiveTimeouts: 1,
      candidates: [
        // 只有跨 workspace 候选
        { providerId: "p-other-ws", costMultiplier: 1.0, sameWorkspace: false, available: true },
      ],
    })

    expect(result.classification).toBe(IncidentClassification.RESOURCE_BOUNDARY)
    // C 类需要走审批链路，不立即切换 providerId 到 switchResult
    // 决策中保留 providerId 供审批展示，但不写入 switchResult
    expect(result.decision.providerId).toBe("p-other-ws")
    expect(result.decision.strategy).toBe(FallbackStrategy.SWITCH_PROVIDER)
  })

  it("冷却期内不重复开 incident", async () => {
    const repo = makeMockRepo()
    const alarm = makeMockAlarm()
    const monitor = new RuntimeIncidentMonitor({ repo, alarm, reopenCooldownMs: 60_000 })

    const args = {
      runtimeId: "rt-cool",
      workspaceId: "ws-1",
      lastHeartbeatAt: new Date(Date.now() - 35_000),
      processAlive: true,
      consecutiveTimeouts: 1,
      candidates: [
        { providerId: "p-backup", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
    }

    const r1 = await monitor.scanRuntime(args)
    expect(r1.incidentId).toBeTruthy()

    const r2 = await monitor.scanRuntime(args) // 立即再次扫描
    expect(r2.incidentId).toBe(r1.incidentId) // 复用同一 incidentId
    expect(repo.created.length).toBe(1) // 没有创建新的
  })

  it("fallback 成功 → status=auto_resolved + 连续失败计数清零", async () => {
    const repo = makeMockRepo()
    const alarm = makeMockAlarm()
    const monitor = new RuntimeIncidentMonitor({ repo, alarm })

    const r1 = await monitor.scanRuntime({
      runtimeId: "rt-success",
      workspaceId: "ws-1",
      lastHeartbeatAt: new Date(Date.now() - 35_000),
      processAlive: true,
      consecutiveTimeouts: 1,
      candidates: [
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
    })

    await monitor.reportFallbackResult("rt-success", r1.incidentId!, {
      success: true,
      newProviderId: "p1",
    })

    const final = repo.updated.find((u) => u.patch.status === "auto_resolved")
    expect(final).toBeTruthy()
    expect(final!.patch.resolvedBy).toBe("runtime")
    expect(final!.patch.switchResult.success).toBe(true)
    expect(monitor.listOpenIncidents().find((i) => i.runtimeId === "rt-success")).toBeUndefined()
  })

  it("fallback 失败 → status=escalated + 连续失败计数 +1", async () => {
    const repo = makeMockRepo()
    const alarm = makeMockAlarm()
    const monitor = new RuntimeIncidentMonitor({ repo, alarm })

    const r1 = await monitor.scanRuntime({
      runtimeId: "rt-fail",
      workspaceId: "ws-1",
      lastHeartbeatAt: new Date(Date.now() - 35_000),
      processAlive: true,
      consecutiveTimeouts: 1,
      candidates: [
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
    })

    await monitor.reportFallbackResult("rt-fail", r1.incidentId!, {
      success: false,
      error: "provider p1 not responding",
    })

    const final = repo.updated.find((u) => u.patch.status === "escalated")
    expect(final).toBeTruthy()
    expect(final!.patch.switchResult.success).toBe(false)
    expect(monitor.listOpenIncidents().find((i) => i.runtimeId === "rt-fail")).toBeTruthy()
  })
})

// ============================================================
// 30 秒崩溃到 fallback 计时（M9 验收硬指标）
//
// 重要说明（避免误读）：
//   本测试文件**未使用 vi.useFakeTimers() / vi.advanceTimersByTime()，
//   也未 mock Date 或 vitest 计时器**。所有时间测量均通过 Date.now()
//   真实墙钟时间获取（见 grep "fake\|useFakeTimers\|setSystemTime"
//   无结果可证明）。
//
//   但本测试的"30 秒内"断言**不等价于真实生产路径下的 30 秒承诺**，
//   原因如下：
//
//   1. scanRuntime() 在 mock IncidentRepositoryPort / AlarmDispatcherPort
//      下不发起任何真实 I/O（无 DB 写入、无 HTTP webhook），所以
//      scanDuration 几乎必然 < 5ms；
//   2. 没有真实 process crash 等待、没有真实 fallback provider 切换
//      （fallback 在测试中是同步 return）；
//   3. 没有 30s 心跳超时定时器实际触发——只是构造了一个"心跳 35 秒前"
//      的 Date.now() - 35_000 输入，让 monitor 的逻辑判定为"超时"；
//
//   结论：本次测试**仅验证了"当心跳已被检测为超时时，分类决策 +
//   incident 创建 + fallback 报告路径在 mock 端口下能在 < 30s 内完成
//   这件事的逻辑正确性**。**真实生产路径下，从进程崩溃到 fallback
//   完成的端到端墙钟时间尚未通过实际等待过程验证**——这需要：
//     * 真实 ProcessProvisioner 接管 runtime
//     * 真实 Prisma runtimeIncident.create / update 持久化
//     * 真实 webhook HTTP 请求投递
//     * 真实 provider 实例切换
//   上述链路至少涉及异步网络 I/O，墙钟时间通常在 1-10s 区间，但仍需
//   集成测试或 staging 环境实测才能确认是否满足 30s 硬指标。
// ============================================================

describe("30 秒崩溃到 fallback 计时（M9 验收硬指标）", () => {
  it("逻辑路径（mock 端口）：心跳超时 → incident → fallback 完成 在墙钟时间内可完成", async () => {
    const repo = makeMockRepo()
    const alarm = makeMockAlarm()
    const monitor = new RuntimeIncidentMonitor({ repo, alarm })

    // 构造"35 秒前"心跳时间戳，让 monitor 逻辑判定为心跳超时
    const scanStart = Date.now()
    const result = await monitor.scanRuntime({
      runtimeId: "rt-30s",
      workspaceId: "ws-perf",
      lastHeartbeatAt: new Date(Date.now() - 35_000),
      processAlive: false,
      consecutiveTimeouts: 1,
      candidates: [
        { providerId: "p-backup", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
    })
    const scanEnd = Date.now()
    const scanDuration = scanEnd - scanStart

    expect(result.incidentId).toBeTruthy()
    expect(result.classification).toBe(IncidentClassification.AUTO_RECOVERABLE)

    const fallbackStart = Date.now()
    await monitor.reportFallbackResult("rt-30s", result.incidentId!, {
      success: true,
      newProviderId: "p-backup",
    })
    const fallbackEnd = Date.now()
    const fallbackReportDuration = fallbackEnd - fallbackStart

    const totalDuration = fallbackEnd - scanStart

    // 断言：mock 端口下逻辑路径可在 30s 内完成（这是显然成立的，因为没有 I/O）
    expect(scanDuration).toBeLessThan(30_000)
    expect(fallbackReportDuration).toBeLessThan(30_000)
    expect(totalDuration).toBeLessThan(30_000)

    console.log(
      `[M9 timing] mode=mock-ports, scanDuration=${scanDuration}ms, ` +
      `fallbackReportDuration=${fallbackReportDuration}ms, ` +
      `totalDuration=${totalDuration}ms. ` +
      `说明：mock 端口无 I/O，真实生产路径墙钟时间未通过实际等待验证。`,
    )
  }, 30_000) // vitest timeout 30 秒

  // ----------------------------------------------------------------
  // 真实墙钟时间测试（用于交叉验证 cooldown 行为）
  //
  // 这个测试**真实等待 1.5 秒**，不使用任何 fake timer。它验证
  // "cooldown 机制在真实经过 1.5s 后仍能正确重新创建 incident"。
  // 这一测试不能替代端到端 30s 性能指标——它只验证时间逻辑的
  // wall-clock 一致性（即 monitor 不依赖 fake clock 即可正确
  // 计算"自上次 incident 多久"）。
  //
  // 注意：完整 30s 心跳超时 → fallback 端到端时间，需要 staging
  // 环境真实进程崩溃 + 真实 Prisma + 真实 webhook 投递才能验证。
  // 本测试套件不模拟这条路径，因为它需要跨进程协作，超出单元测试
  // 范围（应在 e2e/integration 测试中覆盖）。
  // ----------------------------------------------------------------
  it("真实墙钟时间（1.5s 等待）：cooldown 过期后允许重新开 incident", async () => {
    const repo = makeMockRepo()
    const alarm = makeMockAlarm()
    // cooldown 设为 1000ms（1s），便于在 1.5s 等待后验证重新开启
    const monitor = new RuntimeIncidentMonitor({ repo, alarm, reopenCooldownMs: 1_000 })

    // 第一次扫描：心跳超时 → 创建 incident
    const r1 = await monitor.scanRuntime({
      runtimeId: "rt-cooldown-real",
      workspaceId: "ws-real",
      lastHeartbeatAt: new Date(Date.now() - 35_000),
      processAlive: true,
      consecutiveTimeouts: 1,
      candidates: [
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
    })
    expect(r1.incidentId).toBeTruthy()

    // 真实等待 1.5s（墙钟时间，不是 mock）
    const waitStart = Date.now()
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    const waitedMs = Date.now() - waitStart
    expect(waitedMs).toBeGreaterThanOrEqual(1_400) // 真实经过的墙钟时间

    // 1.5s 后再次扫描：cooldown 已过，应创建新 incident
    const r2 = await monitor.scanRuntime({
      runtimeId: "rt-cooldown-real",
      workspaceId: "ws-real",
      lastHeartbeatAt: new Date(Date.now() - 35_000),
      processAlive: true,
      consecutiveTimeouts: 2,
      candidates: [
        { providerId: "p1", costMultiplier: 1.0, sameWorkspace: true, available: true },
      ],
    })
    expect(r2.incidentId).not.toBe(r1.incidentId)
    expect(repo.created.length).toBe(2)

    console.log(
      `[M9 timing] mode=real-wall-clock, waitedMs=${waitedMs}ms. ` +
      `结论：cooldown 在真实墙钟时间下工作正常。` +
      `限制：本测试不验证 30s 端到端崩溃→fallback 时间，需 staging 集成测试。`,
    )
  }, 10_000) // vitest timeout 10s（实际只等 1.5s）
})