/**
 * CronContinuityService —— Cron 连续性快照服务（M11 Phase 2 B4）
 *
 * 实现 CRON_CONTINUITY 契约（packages/agent-os/src/event-contracts/cron-continuity.ts
 * v0.1.0）：快照捕获（契约 parse + 隐私 precheck）→ 状态机流转 → 交接落库 →
 * 接管续链（新快照 lastReceiptId 指向前驱，历史快照保持 handed-off 终态）。
 *
 * Cron 曾是事实错误重灾区（设计 §2.5）：实例重启/超时后任务状态依赖隐式内存态
 * 传递，导致漏跑/重跑。B4 将快照与交接显式落库（CronContinuitySnapshot /
 * CronHandoffRecord 双表），交接即跨实例数据出口，隐私 precheck 为强制关卡。
 *
 * 隐私边界（设计 §4，B4 precheck 校验项）：
 * - 规则2：user-explicit 记忆不可被自动裁剪/改写/晋升 —— B4 对应：快照载荷禁止
 *   内容级承载记忆原文（CONTENT_BEARING_KEY_DENYLIST 命中即抛错），仅允许证据
 *   引用形态 { sessionIds, occurrences }（与 B3 蒸馏 evidence 同形）；
 * - 规则5：restricted 内容禁入快照产物 —— contextPayload / continuityNotes 深度
 *   扫描，字符串叶命中凭据形态即整叶 [REDACTED] 消毒（fail-closed；复用
 *   SkillForgeService.isRestrictedContent，RESTRICTED_CONTENT_PATTERNS 单源共用）。
 *
 * 状态机（v0.1.0 定稿）：六态严格转换表；handed-off / completed 为终态，
 * 接管 = 以新快照 + lastReceiptId 续链（禁止隐式内存态传递）；同态流转幂等。
 *
 * 职责边界（对齐 B3 分层）：服务层不写审计日志 —— actor/traceId 由 cron 路由
 * 注入并贯穿日志，审计聚合由路由层承担（memory-distill route 先例）。
 *
 * UIRR 五层复用判定（CLAUDE.md §16.2 / AGENTS.md §12 强制产出物）：
 * - L1 Industry Pack 扩展：不适用
 * - L2 Harness 治理对象：命中 —— UserSchedule/ScheduleExecution 存量承载 +
 *   Memory 隐私先例（sensitivity tags 约定 + 凭据形态正则共用）
 * - L3 OpenClaw 上游：不适用（冻结版无连续性面）
 * - L4 Hermes Agent 上游：不适用（hermes-agent v0.21.0 无 cron 连续性 API，
 *   #018 上游验证结论③）
 * - L5 既有 adapter：命中 —— memory-distill cron 服务先例 + SkillForgeService
 *   isRestrictedContent 直接复用
 * 结论：L2/L5 命中即停止 → 显式快照表 + precheck 消毒，零新隐私机制。
 *
 * @module apps/web
 */
import crypto from "crypto"
import {
  CronContinuitySnapshotSchema,
  CronHandoffRecordSchema,
  type CronContinuitySnapshot,
  type CronHandoffRecord,
} from "@orrix/agent-os/event-contracts"
import { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { SkillForgeService } from "./skill-forge-service"

/** 契约六态别名（避免与 Prisma 生成的 CronContinuityState 枚举类型混淆） */
type ContinuityState = CronContinuitySnapshot["state"]

/** 快照 ID 前缀（ccs-，cron continuity snapshot；对齐 B3 mjd- 前缀惯例） */
const SNAPSHOT_ID_PREFIX = "ccs-"

/** 规则5 消毒占位符（整叶替换，fail-closed） */
const REDACTED_PLACEHOLDER = "[REDACTED]"

/** 载荷遍历深度上限（防御循环引用/超深嵌套） */
const MAX_PAYLOAD_DEPTH = 8

/** 规则2：内容级承载 key 拒绝清单（交接 = 跨实例数据出口，仅允许证据引用） */
const CONTENT_BEARING_KEY_DENYLIST: ReadonlySet<string> = new Set([
  "memoryContent",
  "memoryContents",
  "userExplicitContent",
  "userExplicitContents",
])

/** 连续性状态机合法转换表（handed-off/completed 为终态；接管以新快照续链） */
const LEGAL_TRANSITIONS: Record<ContinuityState, readonly ContinuityState[]> = {
  scheduled: ["running", "paused", "failed", "handed-off"],
  running: ["completed", "failed", "paused", "handed-off"],
  paused: ["running", "scheduled", "handed-off"],
  completed: [],
  failed: ["running", "handed-off"],
  "handed-off": [],
}

/** 开放态（非终态）集合：cron 对账与接管判定使用 */
export const OPEN_SNAPSHOT_STATES: readonly ContinuityState[] = [
  "scheduled",
  "running",
  "paused",
]

/** 载荷/备注中的记忆证据引用合法形态（规则2；与 B3 蒸馏 evidence 同形） */
export interface SnapshotEvidenceReference {
  sessionIds: string[]
  occurrences: number
}

/** 快照捕获输入（运行时形态；契约字段由服务组装并经 zod parse） */
export interface CaptureSnapshotInput {
  workspaceId: string
  scheduleId: string
  taskId: string
  state?: ContinuityState
  cronExpression?: string
  nextRunAt?: Date
  checkpointId?: string
  contextPayload?: Record<string, unknown>
  lastReceiptId?: string
  continuityNotes?: string
}

/** 接管输入：强制以 fromSnapshotId 续链（lastReceiptId 不可自定义） */
export interface TakeOverInput extends Omit<CaptureSnapshotInput, "lastReceiptId"> {
  fromSnapshotId: string
}

/** 交接记录输入（契约 CronHandoffRecord 运行时形态） */
export interface RecordHandoffInput {
  snapshotId: string
  fromInstanceId: string
  toInstanceId: string
  reason: CronHandoffRecord["reason"]
  handoffAt?: Date
}

/** 运行上下文（actor/traceId 由 cron 路由注入，贯穿日志） */
export interface ContinuityRunContext {
  actor: string
  traceId: string
}

/** 隐私 precheck 报告（规则5 消毒留痕；规则2 违规直接抛 CronContinuityPrivacyError） */
export interface PrivacyPrecheckReport {
  redactedCount: number
  redactedPaths: string[]
}

/** 快照捕获输出 */
export interface CapturedSnapshot {
  snapshotId: string
  state: ContinuityState
  contractSnapshot: CronContinuitySnapshot
  precheck: PrivacyPrecheckReport
}

/** 状态流转输出 */
export interface TransitionOutcome {
  snapshotId: string
  fromState: ContinuityState
  toState: ContinuityState
}

/** 交接输出 */
export interface HandoffOutcome {
  snapshotId: string
  fromInstanceId: string
  toInstanceId: string
  reason: CronHandoffRecord["reason"]
  handoffAt: string
  snapshotState: ContinuityState
}

/** 规则2 隐私违规：内容级承载 key 命中（fail-closed，拒绝捕获） */
export class CronContinuityPrivacyError extends Error {
  constructor(
    message: string,
    readonly violations: string[],
  ) {
    super(message)
    this.name = "CronContinuityPrivacyError"
  }
}

export class CronContinuityService {
  // ══ 隐私 precheck（设计 §4 规则2/规则5 的 B4 校验项）════════════════════

  /**
   * 规则5：深度扫描载荷，字符串叶命中凭据形态 → 整叶 [REDACTED]（fail-closed）。
   * 规则2：CONTENT_BEARING_KEY_DENYLIST 命中即抛 CronContinuityPrivacyError
   * （记忆原文仅允许以证据引用进入快照 —— 交接是跨实例数据出口）。
   */
  static sanitizeContextPayload(payload: Record<string, unknown>): {
    sanitized: Record<string, unknown>
    report: PrivacyPrecheckReport
  } {
    const report: PrivacyPrecheckReport = { redactedCount: 0, redactedPaths: [] }
    // 顶层入参必为对象 → walkSanitize 必走对象分支返回 Record（其余分支仅针对嵌套值）
    const sanitized = CronContinuityService.walkSanitize(
      payload,
      "$",
      0,
      report,
    ) as Record<string, unknown>
    return { sanitized, report }
  }

  private static walkSanitize(
    value: unknown,
    path: string,
    depth: number,
    report: PrivacyPrecheckReport,
  ): unknown {
    if (depth > MAX_PAYLOAD_DEPTH) return null
    if (typeof value === "string") {
      if (SkillForgeService.isRestrictedContent(value)) {
        report.redactedCount += 1
        report.redactedPaths.push(path)
        return REDACTED_PLACEHOLDER
      }
      return value
    }
    if (Array.isArray(value)) {
      return value.map((item, index) =>
        CronContinuityService.walkSanitize(item, `${path}[${index}]`, depth + 1, report),
      )
    }
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {}
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (CONTENT_BEARING_KEY_DENYLIST.has(key)) {
          throw new CronContinuityPrivacyError(
            `privacy rule2: 快照载荷禁止内容级承载记忆原文（key="${key}"），仅允许证据引用 { sessionIds, occurrences }（设计 §4 规则2）`,
            [`${path}.${key}`],
          )
        }
        out[key] = CronContinuityService.walkSanitize(child, `${path}.${key}`, depth + 1, report)
      }
      return out
    }
    return value
  }

  /** 规则5 对 continuityNotes 的同源消毒 */
  static sanitizeContinuityNotes(notes?: string): { notes?: string; redacted: boolean } {
    if (notes === undefined) return { redacted: false }
    if (SkillForgeService.isRestrictedContent(notes)) {
      return { notes: REDACTED_PLACEHOLDER, redacted: true }
    }
    return { notes, redacted: false }
  }

  // ══ 快照捕获 ════════════════════════════════════════════════════════════

  /**
   * 捕获快照：隐私 precheck → 契约 parse → 落库。
   * snapshotId 由服务生成（ccs- 前缀）；capturedAt 取当前时点。
   *
   * @throws CronContinuityPrivacyError（规则2 违规 —— 内容级承载记忆原文）
   * @throws ZodError（组装结果违反契约 —— 防御性保留，正常组装不会触发）
   */
  static async captureSnapshot(
    input: CaptureSnapshotInput,
    ctx: ContinuityRunContext,
  ): Promise<CapturedSnapshot> {
    const { sanitized, report } = CronContinuityService.sanitizeContextPayload(
      input.contextPayload ?? {},
    )
    const notesResult = CronContinuityService.sanitizeContinuityNotes(input.continuityNotes)
    if (notesResult.redacted) {
      report.redactedCount += 1
      report.redactedPaths.push("$.continuityNotes")
    }

    const snapshotId = `${SNAPSHOT_ID_PREFIX}${crypto.randomUUID()}`
    const capturedAt = new Date()
    const contractSnapshot = CronContinuitySnapshotSchema.parse({
      snapshotId,
      scheduleId: input.scheduleId,
      workspaceId: input.workspaceId,
      taskId: input.taskId,
      state: input.state ?? "scheduled",
      cronExpression: input.cronExpression,
      nextRunAt: input.nextRunAt?.toISOString(),
      checkpointId: input.checkpointId,
      contextPayload: sanitized,
      lastReceiptId: input.lastReceiptId,
      continuityNotes: notesResult.notes,
      capturedAt: capturedAt.toISOString(),
    })

    await prisma.cronContinuitySnapshot.create({
      data: {
        snapshotId: contractSnapshot.snapshotId,
        workspaceId: contractSnapshot.workspaceId,
        scheduleId: contractSnapshot.scheduleId,
        taskId: contractSnapshot.taskId,
        state: contractSnapshot.state,
        cronExpression: contractSnapshot.cronExpression,
        nextRunAt: contractSnapshot.nextRunAt ? new Date(contractSnapshot.nextRunAt) : null,
        checkpointId: contractSnapshot.checkpointId,
        contextPayload: contractSnapshot.contextPayload as unknown as Prisma.InputJsonValue,
        lastReceiptId: contractSnapshot.lastReceiptId,
        continuityNotes: contractSnapshot.continuityNotes,
        capturedAt,
      },
    })

    logger.info("[CronContinuityService] 快照已捕获", {
      traceId: ctx.traceId,
      actor: ctx.actor,
      snapshotId,
      scheduleId: contractSnapshot.scheduleId,
      state: contractSnapshot.state,
      lastReceiptId: contractSnapshot.lastReceiptId ?? null,
      redactedCount: report.redactedCount,
    })
    return { snapshotId, state: contractSnapshot.state, contractSnapshot, precheck: report }
  }

  // ══ 状态机流转 ══════════════════════════════════════════════════════════

  /**
   * 状态流转：六态严格转换表校验；同态流转幂等（无操作直接返回）。
   *
   * @throws Error（快照不存在 / 非法转换）
   */
  static async transitionState(
    snapshotId: string,
    toState: ContinuityState,
    ctx: ContinuityRunContext,
  ): Promise<TransitionOutcome> {
    const row = await prisma.cronContinuitySnapshot.findUnique({
      where: { snapshotId },
      select: { snapshotId: true, state: true },
    })
    if (!row) {
      throw new Error(`快照不存在：${snapshotId}`)
    }
    const fromState = row.state as ContinuityState
    if (fromState === toState) {
      return { snapshotId, fromState, toState }
    }
    const allowed = LEGAL_TRANSITIONS[fromState] ?? []
    if (!allowed.includes(toState)) {
      throw new Error(`非法状态流转：${fromState} → ${toState}（契约六态状态机拒绝）`)
    }
    await prisma.cronContinuitySnapshot.update({
      where: { snapshotId },
      data: { state: toState },
    })
    logger.info("[CronContinuityService] 状态流转", {
      traceId: ctx.traceId,
      actor: ctx.actor,
      snapshotId,
      fromState,
      toState,
    })
    return { snapshotId, fromState, toState }
  }

  // ══ 交接与接管 ══════════════════════════════════════════════════════════

  /**
   * 记录交接：契约 parse → 当前态可交接性校验 → 事务（快照置 handed-off 终态 +
   * 交接记录落库）。reason 经契约 enum 校验（restart/timeout/migration/manual）。
   *
   * @throws Error（快照不存在 / 终态不可交接）
   * @throws ZodError（输入违反 CronHandoffRecordSchema）
   */
  static async recordHandoff(
    input: RecordHandoffInput,
    ctx: ContinuityRunContext,
  ): Promise<HandoffOutcome> {
    const parsed = CronHandoffRecordSchema.parse({
      snapshotId: input.snapshotId,
      fromInstanceId: input.fromInstanceId,
      toInstanceId: input.toInstanceId,
      handoffAt: (input.handoffAt ?? new Date()).toISOString(),
      reason: input.reason,
    })

    const row = await prisma.cronContinuitySnapshot.findUnique({
      where: { snapshotId: parsed.snapshotId },
      select: { snapshotId: true, state: true },
    })
    if (!row) {
      throw new Error(`被交接快照不存在：${parsed.snapshotId}`)
    }
    const fromState = row.state as ContinuityState
    if (!(LEGAL_TRANSITIONS[fromState] ?? []).includes("handed-off")) {
      throw new Error(`快照不可交接（state=${fromState}）：completed/handed-off 为终态`)
    }

    await prisma.$transaction([
      prisma.cronContinuitySnapshot.update({
        where: { snapshotId: parsed.snapshotId },
        data: { state: "handed-off" },
      }),
      prisma.cronHandoffRecord.create({
        data: {
          snapshotId: parsed.snapshotId,
          fromInstanceId: parsed.fromInstanceId,
          toInstanceId: parsed.toInstanceId,
          handoffAt: new Date(parsed.handoffAt),
          reason: parsed.reason,
        },
      }),
    ])

    logger.info("[CronContinuityService] 交接已落库", {
      traceId: ctx.traceId,
      actor: ctx.actor,
      snapshotId: parsed.snapshotId,
      reason: parsed.reason,
      fromInstanceId: parsed.fromInstanceId,
      toInstanceId: parsed.toInstanceId,
    })
    return {
      snapshotId: parsed.snapshotId,
      fromInstanceId: parsed.fromInstanceId,
      toInstanceId: parsed.toInstanceId,
      reason: parsed.reason,
      handoffAt: parsed.handoffAt,
      snapshotState: "handed-off",
    }
  }

  /**
   * 接管：以新快照续链。前驱快照必须已是 handed-off 终态（先 recordHandoff），
   * 新快照 lastReceiptId 强制指向前驱（交接链完整可追溯），continuityNotes
   * 缺省时自动留痕接管来源。
   *
   * @throws Error（前驱不存在 / 前驱未交接）
   */
  static async takeOver(
    input: TakeOverInput,
    ctx: ContinuityRunContext,
  ): Promise<CapturedSnapshot> {
    const prev = await prisma.cronContinuitySnapshot.findUnique({
      where: { snapshotId: input.fromSnapshotId },
      select: { snapshotId: true, state: true },
    })
    if (!prev) {
      throw new Error(`前驱快照不存在：${input.fromSnapshotId}`)
    }
    if (prev.state !== "handed-off") {
      throw new Error(
        `前驱快照未交接（state=${prev.state}）：接管前必须先 recordHandoff 置 handed-off 终态`,
      )
    }
    return CronContinuityService.captureSnapshot(
      {
        ...input,
        lastReceiptId: input.fromSnapshotId,
        continuityNotes: input.continuityNotes ?? `接管自 ${input.fromSnapshotId}`,
      },
      ctx,
    )
  }

  // ══ 查询面（cron 对账 / 接管判定数据源）═════════════════════════════════

  /** workspace 开放态快照（scheduled/running/paused） */
  static async listOpenSnapshots(workspaceId: string) {
    return prisma.cronContinuitySnapshot.findMany({
      where: { workspaceId, state: { in: [...OPEN_SNAPSHOT_STATES] } },
      orderBy: { capturedAt: "desc" },
    })
  }

  /** schedule 维度最新快照（交接链头查询） */
  static async getLatestSnapshot(workspaceId: string, scheduleId: string) {
    return prisma.cronContinuitySnapshot.findFirst({
      where: { workspaceId, scheduleId },
      orderBy: { capturedAt: "desc" },
    })
  }
}
