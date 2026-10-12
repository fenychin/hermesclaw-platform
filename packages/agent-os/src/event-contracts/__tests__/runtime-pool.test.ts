import { describe, it, expect } from "vitest"
import {
  RuntimeLeaseRequestSchema,
  RuntimeLeaseSchema,
  RuntimeInvokeRequestSchema,
  RuntimeInvokeResultSchema,
  RuntimeHeartbeatEventSchema,
  RuntimeIncidentSchema,
  LeaseModeSchema,
  RuntimeLeaseStatusSchema,
  SessionActionSchema,
  RuntimeInvokeStatusSchema,
  RuntimeHealthStatusSchema,
  RuntimeIncidentSeveritySchema,
  RUNTIME_POOL_CONTRACT_VERSION,
  type RuntimeLeaseRequest,
  type RuntimeLease,
  type RuntimeInvokeRequest,
  type RuntimeInvokeResult,
  type RuntimeHeartbeatEvent,
  type RuntimeIncident,
} from "../runtime-pool"

const baseTimestamp = "2026-07-05T10:00:00Z"
const laterTimestamp = "2026-07-05T11:00:00Z"

const validLeaseRequest: RuntimeLeaseRequest = {
  workspaceId: "ws_1",
  taskId: "task_1",
  workflowRunId: "run_1",
  capabilityKey: "capability_email_send",
  requiredVersion: "1.0.0",
  leaseMode: "exclusive",
  resourceProfile: {
    cpu: 1.5,
    memoryMb: 2048,
    timeoutSec: 300,
    maxSessions: 10,
  },
  approvalSnapshotId: "acp_1",
  policySnapshotVersion: "1.0.0",
  traceId: "trace_1",
  version: RUNTIME_POOL_CONTRACT_VERSION,
}

const validLease: RuntimeLease = {
  leaseId: "lease_1",
  runtimeId: "runtime_1",
  workspaceId: "ws_1",
  leaseMode: "exclusive",
  grantedAt: baseTimestamp,
  expiresAt: laterTimestamp,
  providerVersion: "1.0.0",
  status: "granted",
  reason: "allocated",
  version: RUNTIME_POOL_CONTRACT_VERSION,
}

const validInvokeRequest: RuntimeInvokeRequest = {
  leaseId: "lease_1",
  sessionAction: "invoke",
  sessionId: "session_1",
  payload: { input: "hello" },
  idempotencyKey: "idem_1",
  callbackTarget: "topic:result",
  deadlineMs: 60000,
  version: RUNTIME_POOL_CONTRACT_VERSION,
}

const validInvokeResult: RuntimeInvokeResult = {
  runtimeId: "runtime_1",
  sessionId: "session_1",
  status: "accepted",
  summaryRef: "summary://1",
  eventStreamRef: "stream://1",
  version: RUNTIME_POOL_CONTRACT_VERSION,
}

const validHeartbeat: RuntimeHeartbeatEvent = {
  runtimeId: "runtime_1",
  workspaceId: "ws_1",
  status: "healthy",
  cpuPct: 45.5,
  memoryMb: 1024,
  queueDepth: 3,
  activeSessionCount: 2,
  lastProgressAt: baseTimestamp,
  incidentOpen: false,
  version: RUNTIME_POOL_CONTRACT_VERSION,
}

const validIncident: RuntimeIncident = {
  incidentId: "incident_1",
  runtimeId: "runtime_1",
  workspaceId: "ws_1",
  type: "heartbeat_timeout",
  severity: "high",
  reason: "heartbeat timeout",
  status: "open",
  openedAt: baseTimestamp,
  resolvedAt: laterTimestamp,
  version: RUNTIME_POOL_CONTRACT_VERSION,
}

describe("RuntimeLeaseRequest", () => {
  it("合法 payload 通过", () => {
    expect(RuntimeLeaseRequestSchema.parse(validLeaseRequest)).toEqual(
      validLeaseRequest,
    )
  })

  it("序列化 round-trip 一致", () => {
    const restored = RuntimeLeaseRequestSchema.parse(
      JSON.parse(JSON.stringify(validLeaseRequest)),
    )
    expect(restored).toEqual(validLeaseRequest)
  })

  it("resourceProfile 各字段必须为正数", () => {
    const fields = ["cpu", "memoryMb", "timeoutSec", "maxSessions"] as const
    for (const field of fields) {
      const broken = {
        ...validLeaseRequest,
        resourceProfile: { ...validLeaseRequest.resourceProfile, [field]: 0 },
      }
      expect(
        RuntimeLeaseRequestSchema.safeParse(broken).success,
        `${field} 为 0 应被拒`,
      ).toBe(false)
    }
  })

  it("缺必填字段被拒，可选字段缺失通过", () => {
    const required = [
      "workspaceId",
      "taskId",
      "workflowRunId",
      "capabilityKey",
      "leaseMode",
      "resourceProfile",
      "policySnapshotVersion",
      "traceId",
      "version",
    ] as const
    for (const key of required) {
      const broken = { ...validLeaseRequest }
      delete (broken as Record<string, unknown>)[key]
      expect(
        RuntimeLeaseRequestSchema.safeParse(broken).success,
        `缺 ${key} 应被拒`,
      ).toBe(false)
    }

    const optionalOmitted = { ...validLeaseRequest }
    delete (optionalOmitted as Record<string, unknown>).requiredVersion
    delete (optionalOmitted as Record<string, unknown>).approvalSnapshotId
    expect(RuntimeLeaseRequestSchema.safeParse(optionalOmitted).success).toBe(
      true,
    )
  })

  it("非法 leaseMode 被拒", () => {
    expect(
      RuntimeLeaseRequestSchema.safeParse({
        ...validLeaseRequest,
        leaseMode: "shared",
      }).success,
    ).toBe(false)
  })
})

describe("RuntimeLease", () => {
  it("合法 payload 通过", () => {
    expect(RuntimeLeaseSchema.parse(validLease)).toEqual(validLease)
  })

  it("expiresAt 必须晚于 grantedAt", () => {
    expect(
      RuntimeLeaseSchema.safeParse({
        ...validLease,
        grantedAt: laterTimestamp,
        expiresAt: baseTimestamp,
      }).success,
    ).toBe(false)
  })

  it("相同时间戳也被拒", () => {
    expect(
      RuntimeLeaseSchema.safeParse({
        ...validLease,
        grantedAt: baseTimestamp,
        expiresAt: baseTimestamp,
      }).success,
    ).toBe(false)
  })

  it("缺必填字段被拒", () => {
    const required = [
      "leaseId",
      "runtimeId",
      "workspaceId",
      "leaseMode",
      "grantedAt",
      "expiresAt",
      "providerVersion",
      "status",
      "version",
    ] as const
    for (const key of required) {
      const broken = { ...validLease }
      delete (broken as Record<string, unknown>)[key]
      expect(
        RuntimeLeaseSchema.safeParse(broken).success,
        `缺 ${key} 应被拒`,
      ).toBe(false)
    }
  })

  it("非法 status 被拒", () => {
    expect(
      RuntimeLeaseSchema.safeParse({ ...validLease, status: "pending" }).success,
    ).toBe(false)
  })
})

describe("RuntimeInvokeRequest", () => {
  it("合法 payload 通过", () => {
    expect(RuntimeInvokeRequestSchema.parse(validInvokeRequest)).toEqual(
      validInvokeRequest,
    )
  })

  it("deadlineMs 必须为正数", () => {
    expect(
      RuntimeInvokeRequestSchema.safeParse({
        ...validInvokeRequest,
        deadlineMs: 0,
      }).success,
    ).toBe(false)
    expect(
      RuntimeInvokeRequestSchema.safeParse({
        ...validInvokeRequest,
        deadlineMs: -1,
      }).success,
    ).toBe(false)
  })

  it("deadlineMs 超过 300000ms 被拒", () => {
    expect(
      RuntimeInvokeRequestSchema.safeParse({
        ...validInvokeRequest,
        deadlineMs: 300001,
      }).success,
    ).toBe(false)
  })

  it("非法 sessionAction 被拒", () => {
    expect(
      RuntimeInvokeRequestSchema.safeParse({
        ...validInvokeRequest,
        sessionAction: "restart",
      }).success,
    ).toBe(false)
  })

  it("可选字段缺失通过", () => {
    const optionalOmitted = { ...validInvokeRequest }
    delete (optionalOmitted as Record<string, unknown>).sessionId
    delete (optionalOmitted as Record<string, unknown>).callbackTarget
    expect(RuntimeInvokeRequestSchema.parse(optionalOmitted)).toEqual(
      optionalOmitted,
    )
  })
})

describe("RuntimeInvokeResult", () => {
  it("合法 payload 通过", () => {
    expect(RuntimeInvokeResultSchema.parse(validInvokeResult)).toEqual(
      validInvokeResult,
    )
  })

  it("非法 status 被拒", () => {
    expect(
      RuntimeInvokeResultSchema.safeParse({
        ...validInvokeResult,
        status: "timeout",
      }).success,
    ).toBe(false)
  })

  it("缺必填字段被拒", () => {
    const required = [
      "runtimeId",
      "sessionId",
      "status",
      "version",
    ] as const
    for (const key of required) {
      const broken = { ...validInvokeResult }
      delete (broken as Record<string, unknown>)[key]
      expect(
        RuntimeInvokeResultSchema.safeParse(broken).success,
        `缺 ${key} 应被拒`,
      ).toBe(false)
    }
  })
})

describe("RuntimeHeartbeatEvent", () => {
  it("合法 payload 通过", () => {
    expect(RuntimeHeartbeatEventSchema.parse(validHeartbeat)).toEqual(
      validHeartbeat,
    )
  })

  it("cpuPct 必须在 0–100 之间", () => {
    expect(
      RuntimeHeartbeatEventSchema.safeParse({
        ...validHeartbeat,
        cpuPct: -1,
      }).success,
    ).toBe(false)
    expect(
      RuntimeHeartbeatEventSchema.safeParse({
        ...validHeartbeat,
        cpuPct: 101,
      }).success,
    ).toBe(false)
  })

  it("memoryMb / queueDepth / activeSessionCount 不能为负", () => {
    for (const field of [
      "memoryMb",
      "queueDepth",
      "activeSessionCount",
    ] as const) {
      expect(
        RuntimeHeartbeatEventSchema.safeParse({
          ...validHeartbeat,
          [field]: -1,
        }).success,
        `${field} 为负数应被拒`,
      ).toBe(false)
    }
  })

  it("非法 status 被拒", () => {
    expect(
      RuntimeHeartbeatEventSchema.safeParse({
        ...validHeartbeat,
        status: "unknown",
      }).success,
    ).toBe(false)
  })
})

describe("RuntimeIncident", () => {
  it("合法 payload 通过", () => {
    expect(RuntimeIncidentSchema.parse(validIncident)).toEqual(validIncident)
  })

  it("resolvedAt 必须晚于 openedAt", () => {
    expect(
      RuntimeIncidentSchema.safeParse({
        ...validIncident,
        openedAt: laterTimestamp,
        resolvedAt: baseTimestamp,
      }).success,
    ).toBe(false)
  })

  it("resolvedAt 等于 openedAt 被拒", () => {
    expect(
      RuntimeIncidentSchema.safeParse({
        ...validIncident,
        resolvedAt: baseTimestamp,
      }).success,
    ).toBe(false)
  })

  it("resolvedAt 缺失通过", () => {
    const omitted = { ...validIncident }
    delete (omitted as Record<string, unknown>).resolvedAt
    expect(RuntimeIncidentSchema.parse(omitted)).toEqual(omitted)
  })

  it("非法 severity 被拒", () => {
    expect(
      RuntimeIncidentSchema.safeParse({
        ...validIncident,
        severity: "urgent",
      }).success,
    ).toBe(false)
  })
})

describe("Runtime Pool 版本常量", () => {
  it("RUNTIME_POOL_CONTRACT_VERSION 为 semver", () => {
    expect(RUNTIME_POOL_CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe("Runtime Pool 枚举 schema", () => {
  it("LeaseModeSchema 只接受合法值", () => {
    expect(LeaseModeSchema.safeParse("exclusive").success).toBe(true)
    expect(LeaseModeSchema.safeParse("shared").success).toBe(false)
  })

  it("RuntimeLeaseStatusSchema 只接受合法值", () => {
    expect(RuntimeLeaseStatusSchema.safeParse("granted").success).toBe(true)
    expect(RuntimeLeaseStatusSchema.safeParse("active").success).toBe(false)
  })

  it("SessionActionSchema 只接受合法值", () => {
    expect(SessionActionSchema.safeParse("open").success).toBe(true)
    expect(SessionActionSchema.safeParse("restart").success).toBe(false)
  })

  it("RuntimeInvokeStatusSchema 只接受合法值", () => {
    expect(RuntimeInvokeStatusSchema.safeParse("accepted").success).toBe(true)
    expect(RuntimeInvokeStatusSchema.safeParse("pending").success).toBe(false)
  })

  it("RuntimeHealthStatusSchema 只接受合法值", () => {
    expect(RuntimeHealthStatusSchema.safeParse("healthy").success).toBe(true)
    expect(RuntimeHealthStatusSchema.safeParse("ok").success).toBe(false)
  })

  it("RuntimeIncidentSeveritySchema 只接受合法值", () => {
    expect(RuntimeIncidentSeveritySchema.safeParse("critical").success).toBe(
      true,
    )
    expect(RuntimeIncidentSeveritySchema.safeParse("fatal").success).toBe(false)
  })
})
