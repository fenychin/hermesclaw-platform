import { describe, it, expect } from "vitest"
import {
  MEMORY_CAPTURE_VERSION,
  MemoryCaptureInputSchema,
  MemoryCaptureResultSchema,
} from "../memory-capture"
import {
  MEMORY_SEARCH_VERSION,
  MemorySearchInputSchema,
  MemorySearchResultSchema,
} from "../memory-search"
import {
  MEMORY_DISTILL_VERSION,
  MemoryDistillJobSchema,
  MemoryDistillFindingSchema,
} from "../memory-distill"
import {
  SKILL_FORGE_VERSION,
  SkillForgeInputSchema,
  SkillForgeResultSchema,
} from "../skill-forge"
import {
  CRON_CONTINUITY_VERSION,
  CronContinuitySnapshotSchema,
  CronHandoffRecordSchema,
} from "../cron-continuity"
import { SUPERMEMORY_VERSION, SupermemoryModeSchema } from "../supermemory"

const captureInput = {
  workspaceId: "ws_default",
  source: "task-receipt",
  tier: "project",
  content: "M11 Phase 1 契约自测试样本",
}

const captureResult = {
  contractVersion: MEMORY_CAPTURE_VERSION,
  status: "captured",
  memoryId: "mem_pact_001",
  revision: 1,
}

describe("MemoryCapture Schema（M11 Phase 1 记忆捕获契约）", () => {
  it("合法 payload 通过，default 字段生效", () => {
    const parsed = MemoryCaptureInputSchema.parse(captureInput)
    expect(parsed.tags).toEqual([])
    expect(parsed.confidence).toBe(0.8)
    expect(parsed.retention).toBe("persistent")
    expect(parsed.sensitivity).toBe("standard")
  })

  it("枚举：source 必须为五种捕获来源之一", () => {
    expect(() =>
      MemoryCaptureInputSchema.parse({ ...captureInput, source: "guess" })
    ).toThrow()
  })

  it("枚举：sensitivity 必须为 standard/sensitive/restricted", () => {
    expect(() =>
      MemoryCaptureInputSchema.parse({ ...captureInput, sensitivity: "public" })
    ).toThrow()
  })

  it("内容超长（>8000）被拒绝", () => {
    expect(() =>
      MemoryCaptureInputSchema.parse({ ...captureInput, content: "x".repeat(8001) })
    ).toThrow()
  })

  it("captured 状态缺 memoryId/revision 被 superRefine 拒绝", () => {
    expect(() =>
      MemoryCaptureResultSchema.parse({
        ...captureResult,
        memoryId: undefined,
        revision: undefined,
      })
    ).toThrow()
  })

  it("rejected 状态缺 reason 被 superRefine 拒绝", () => {
    expect(() =>
      MemoryCaptureResultSchema.parse({
        contractVersion: MEMORY_CAPTURE_VERSION,
        status: "rejected",
      })
    ).toThrow()
  })

  it("MEMORY_CAPTURE_VERSION 常量为 1.0.0", () => {
    expect(MEMORY_CAPTURE_VERSION).toBe("1.0.0")
  })
})

const searchInput = {
  workspaceId: "ws_default",
  query: "记忆检索测试",
}

const searchResult = {
  contractVersion: MEMORY_SEARCH_VERSION,
  mode: "local-fallback",
  hits: [],
  degradedTo: ["hermes.kernel.memory"],
}

describe("MemorySearch Schema（M11 Phase 1 记忆检索契约）", () => {
  it("合法 payload 通过，tiers 默认集不含 org（§4 规则4）", () => {
    const parsed = MemorySearchInputSchema.parse(searchInput)
    expect(parsed.tiers).toEqual(["session", "agent", "project"])
    expect(parsed.tiers).not.toContain("org")
    expect(parsed.topK).toBe(8)
    expect(parsed.minConfidence).toBe(0.5)
  })

  it("mode 枚举单源复用 SupermemoryModeSchema", () => {
    expect(() =>
      MemorySearchResultSchema.parse({ ...searchResult, mode: "offline" })
    ).toThrow()
    expect(MemorySearchResultSchema.safeParse(searchResult).success).toBe(true)
  })

  it("hit 的 capturedAt 必须是 ISO8601", () => {
    expect(() =>
      MemorySearchResultSchema.parse({
        ...searchResult,
        hits: [
          {
            memoryId: "mem_001",
            tier: "project",
            score: 0.9,
            snippet: "样本片段",
            revision: 1,
            capturedAt: "not-a-date",
            tags: [],
          },
        ],
      })
    ).toThrow()
  })

  it("MEMORY_SEARCH_VERSION 常量为 1.0.0", () => {
    expect(MEMORY_SEARCH_VERSION).toBe("1.0.0")
  })
})

const distillJob = {
  jobId: "job_distill_001",
  workspaceId: "ws_default",
  trigger: "cron",
  window: {
    from: "2026-09-01T00:00:00.000Z",
    to: "2026-09-02T00:00:00.000Z",
  },
  tierScope: ["session", "project"],
}

const distillFinding = {
  findingId: "finding_001",
  kind: "insight",
  statement: "用户偏好中文回复",
  evidenceMemoryIds: ["mem_001"],
  confidence: 0.9,
}

describe("MemoryDistill Schema（M11 Phase 1 梦境提炼契约）", () => {
  it("合法 job 与 finding 通过", () => {
    expect(MemoryDistillJobSchema.parse(distillJob).trigger).toBe("cron")
    expect(MemoryDistillFindingSchema.parse(distillFinding).kind).toBe("insight")
  })

  it("skill-candidate 缺 skillProposal 被 superRefine 拒绝", () => {
    expect(() =>
      MemoryDistillFindingSchema.parse({
        ...distillFinding,
        kind: "skill-candidate",
      })
    ).toThrow()
  })

  it("skill-candidate 携带 SkillForgeInput 通过（跨契约单源引用）", () => {
    const parsed = MemoryDistillFindingSchema.parse({
      ...distillFinding,
      kind: "skill-candidate",
      skillProposal: {
        workspaceId: "ws_default",
        signals: ["distill-candidate"],
        evidence: { sessionIds: [], occurrences: 5 },
        proposedContent: "name: skill_demo\nsteps:\n  - ...\n",
        rationale: "提炼发现的重复流程",
        proposedBy: "system",
      },
    })
    expect(parsed.skillProposal?.signals[0]).toBe("distill-candidate")
  })

  it("evidenceMemoryIds 至少 1 条", () => {
    expect(() =>
      MemoryDistillFindingSchema.parse({
        ...distillFinding,
        evidenceMemoryIds: [],
      })
    ).toThrow()
  })

  it("MEMORY_DISTILL_VERSION 常量为 0.1.0", () => {
    expect(MEMORY_DISTILL_VERSION).toBe("0.1.0")
  })
})

const forgeInput = {
  workspaceId: "ws_default",
  signals: ["high-frequency-failure"],
  evidence: { sessionIds: ["sess_001"], occurrences: 5, failureRate: 0.6 },
  proposedContent: "name: skill_email_followup_v2\nsteps:\n  - ...\n",
  rationale: "高频失败 5 次触发锻造",
  proposedBy: "agent",
}

const forgeResult = {
  contractVersion: SKILL_FORGE_VERSION,
  draftId: "draft_forge_001",
  reviewPath: "uirr-five-layer",
  status: "submitted",
}

describe("SkillForge Schema（M11 Phase 1 技能锻造过程契约）", () => {
  it("合法 input 通过", () => {
    const parsed = SkillForgeInputSchema.parse(forgeInput)
    expect(parsed.signals[0]).toBe("high-frequency-failure")
  })

  it("signals 至少 1 个", () => {
    expect(() =>
      SkillForgeInputSchema.parse({ ...forgeInput, signals: [] })
    ).toThrow()
  })

  it("approvalCheckpointId 必须以 acp- 开头（§6.6 审批模式）", () => {
    expect(() =>
      SkillForgeResultSchema.parse({
        ...forgeResult,
        approvalCheckpointId: "ckp_001",
      })
    ).toThrow()
    expect(
      SkillForgeResultSchema.parse({
        ...forgeResult,
        approvalCheckpointId: "acp-001",
      }).approvalCheckpointId
    ).toBe("acp-001")
  })

  it("SKILL_FORGE_VERSION 常量为 0.1.0", () => {
    expect(SKILL_FORGE_VERSION).toBe("0.1.0")
  })
})

const snapshot = {
  snapshotId: "snap_cron_001",
  scheduleId: "sched_distill_daily",
  workspaceId: "ws_default",
  taskId: "task_distill_001",
  state: "running",
  cronExpression: "0 3 * * *",
  nextRunAt: "2026-09-04T03:00:00.000Z",
  contextPayload: { windowFrom: "2026-09-01T00:00:00.000Z" },
  capturedAt: "2026-09-03T08:00:00.000Z",
}

describe("CronContinuity Schema（M11 Phase 1 定时任务连续性契约）", () => {
  it("合法 snapshot 通过", () => {
    const parsed = CronContinuitySnapshotSchema.parse(snapshot)
    expect(parsed.state).toBe("running")
  })

  it("state 枚举必须为状态机六态之一", () => {
    expect(() =>
      CronContinuitySnapshotSchema.parse({ ...snapshot, state: "zombie" })
    ).toThrow()
  })

  it("checkpointId 必须以 acp- 开头", () => {
    expect(() =>
      CronContinuitySnapshotSchema.parse({ ...snapshot, checkpointId: "ckp_001" })
    ).toThrow()
  })

  it("capturedAt 必须是 ISO8601", () => {
    expect(() =>
      CronContinuitySnapshotSchema.parse({ ...snapshot, capturedAt: "not-a-date" })
    ).toThrow()
  })

  it("合法 handoff 记录通过", () => {
    const parsed = CronHandoffRecordSchema.parse({
      snapshotId: "snap_cron_001",
      fromInstanceId: "inst_a",
      toInstanceId: "inst_b",
      handoffAt: "2026-09-03T08:30:00.000Z",
      reason: "restart",
    })
    expect(parsed.reason).toBe("restart")
  })

  it("CRON_CONTINUITY_VERSION 常量为 0.1.0", () => {
    expect(CRON_CONTINUITY_VERSION).toBe("0.1.0")
  })
})

describe("M11 Phase 1 版本定面与单源接线", () => {
  it("SUPERMEMORY_VERSION 已定面 0.1.0（去 -draft 后缀）", () => {
    expect(SUPERMEMORY_VERSION).toBe("0.1.0")
  })

  it("SupermemoryModeSchema 三态单源", () => {
    expect(SupermemoryModeSchema.parse("unavailable")).toBe("unavailable")
    expect(() => SupermemoryModeSchema.parse("offline")).toThrow()
  })

  it("index.ts 导出接线：五契约与单源枚举可达", async () => {
    const index = await import("../index")
    expect(index.MEMORY_CAPTURE_VERSION).toBe("1.0.0")
    expect(index.MEMORY_SEARCH_VERSION).toBe("1.0.0")
    expect(index.MEMORY_DISTILL_VERSION).toBe("0.1.0")
    expect(index.SKILL_FORGE_VERSION).toBe("0.1.0")
    expect(index.CRON_CONTINUITY_VERSION).toBe("0.1.0")
    expect(index.SupermemoryModeSchema).toBeDefined()
    expect(index.MemoryCaptureResultSchema).toBeDefined()
    expect(index.MemorySearchResultSchema).toBeDefined()
    expect(index.MemoryDistillFindingSchema).toBeDefined()
    expect(index.SkillForgeInputSchema).toBeDefined()
    expect(index.CronContinuitySnapshotSchema).toBeDefined()
  })
})
