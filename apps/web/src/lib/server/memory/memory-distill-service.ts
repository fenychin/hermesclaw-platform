/**
 * MemoryDistillService —— 梦境提炼服务（M11 Phase 2 B3）
 *
 * 实现 MEMORY_DISTILL 契约（packages/agent-os/src/event-contracts/memory-distill.ts
 * v0.1.0）：扫描提炼窗口内的活跃记忆，经启发式分析产出四类 finding
 * （insight / pattern / contradiction / skill-candidate），其中 skill-candidate
 * 必带 SkillForgeInput 并联动 SkillForgeService 进入锻造流程（B3 流水线）。
 *
 * 提炼策略（B3 定稿）：启发式先行，不依赖 LLM（cron 环境不硬依赖 DEEPSEEK_API_KEY；
 * tokensConsumed 恒为 0）。LLM 增强路径留待后续批次，当前以 degradedTo
 * 记录 "memory-distill:heuristic-only" 表明增强面未启用。
 *
 * 隐私边界（设计 §4）：
 * - 规则2：source = user-explicit 的记忆不可被 distillation 自动裁剪、改写或晋升
 *   （type 晋升跳过），但可作为 finding 证据被引用（引用 ≠ 裁剪）；
 *   其内容也绝不进入 skillProposal.proposedContent（骨架文本不含任何记忆原文）。
 * - 规则5：restricted 记忆（tags 约定标记或内容命中凭据形态）直接排除出分析池，
 *   以 degradedTo 留痕 —— 从源头保证蒸馏产物零 restricted 内容。
 *
 * restricted 承载机制（B3 定稿，零 schema 迁移）：Memory 表无 sensitivity 列，
 * 经 tags JSON 数组约定 "sensitivity:restricted" / "sensitivity:sensitive" 承载，
 * 辅以内容凭据形态正则兜底（RESTRICTED_CONTENT_PATTERNS，与 Forge 共用）。
 *
 * UIRR 五层复用判定（CLAUDE.md §16.2 / AGENTS.md §12 强制产出物）：
 * - L1 Industry Pack 扩展：不适用
 * - L2 Harness 治理对象：命中 —— Memory 沉淀链路（compressMemories/mergeDuplicateMemories
 *   同域先例）+ LearnedSkillDraft 审批链（经 SkillForgeService 接线）
 * - L3 OpenClaw 上游：不适用（冻结版无提炼面）
 * - L4 Hermes Agent 上游：不适用（hermes-agent v0.21.0 文件式 MemoryStore 无周期
 *   提炼 API，#018 上游验证结论③）
 * - L5 既有 adapter：命中 —— memory-consolidation cron 先例 + MemoryService /
 *   SkillForgeService 直接复用
 * 结论：L2/L5 命中即停止 → 启发式提炼 + 契约校验产出，零新存储机制。
 *
 * tier 承载说明（B3 定稿）：Memory 表承载 agent/project/org 三级记忆；session 级
 * 在表内无承载，tierScope 仅含 "session" 时返回零 finding 并以 degradedTo 留痕。
 *
 * @module apps/web
 */
import crypto from "crypto"
import {
  MEMORY_DISTILL_VERSION,
  MemoryDistillJobSchema,
  MemoryDistillResultSchema,
  type MemoryDistillFinding,
  type MemoryDistillJob,
  type MemoryDistillResult,
  type SkillForgeInput,
  type SkillForgeResult,
} from "@orrix/agent-os/event-contracts"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { SkillForgeService } from "./skill-forge-service"

/** 单 workspace 提炼扫描的记忆上限（防大工作区风暴） */
const SCAN_LIMIT = 200

/** 单次提炼的 short→mid 晋升上限（防晋升风暴；超出记入 degradedTo） */
const PROMOTE_LIMIT = 20

/** pattern 判定的最小证据数（同主题记忆 ≥ 3 条才算稳定模式） */
const PATTERN_MIN_EVIDENCE = 3

/** insight 判定的最小短期记忆数 */
const INSIGHT_MIN_SHORTS = 5

/** skill-candidate 判定的最小失败信号记忆数 */
const SKILL_CANDIDATE_MIN_FAILURES = 2

/** 失败信号关键词（content 小写匹配，启发式） */
const FAILURE_KEYWORDS = [
  "失败",
  "报错",
  "错误",
  "error",
  "fail",
  "重试",
  "超时",
  "timeout",
  "fallback",
] as const

/** restricted 的 tags 约定标记（Memory 表无 sensitivity 列，经 tags JSON 承载） */
const RESTRICTED_TAG = "sensitivity:restricted"

const SENSITIVITY_TAG_PREFIX = "sensitivity:"

/** user-explicit 来源标识（§4 规则2 保护对象） */
export const USER_EXPLICIT_SOURCE = "user-explicit"

/** degradedTo 留痕上限（防响应/审计膨胀） */
const DEGRADED_TO_LIMIT = 100

/** finding statement 的契约上限（z.string().max(500)），防御性截断 */
const STATEMENT_MAX = 500

/** 提炼证据记忆行（Memory 表最小投影） */
interface MemoryRow {
  id: string
  workspaceId: string
  type: string
  content: string
  summary: string
  confidence: number
  source: string
  tags: string
  version: number
}

/** 蒸馏运行上下文（actor/traceId 由 cron 路由注入，贯穿审计） */
export interface DistillRunContext {
  actor: string
  traceId: string
}

/** Forge 联动结果（不进契约 finding，由调用方 audit 承载） */
export interface DistillForgeOutcome {
  findingId: string
  forgeResult: SkillForgeResult
}

/** 蒸馏运行完整输出：契约 Result + Forge 联动产物 */
export interface DistillRunOutput {
  result: MemoryDistillResult
  forgeOutcomes: DistillForgeOutcome[]
}

export class MemoryDistillService {
  /** 解析 Memory.tags（JSON 数字符串）；非 JSON 或非数组时返回空数组 */
  static parseMemoryTags(tagsJson: string): string[] {
    try {
      const parsed: unknown = JSON.parse(tagsJson)
      if (!Array.isArray(parsed)) return []
      return parsed.filter((t): t is string => typeof t === "string")
    } catch {
      return []
    }
  }

  /** 提取记忆的主题标签：第一个非 sensitivity 约定前缀的标签 */
  static primaryTopic(memory: MemoryRow): string | null {
    const tag = MemoryDistillService.parseMemoryTags(memory.tags).find(
      (t) => t.trim() !== "" && !t.startsWith(SENSITIVITY_TAG_PREFIX),
    )
    return tag ?? null
  }

  /**
   * 判定记忆是否 restricted（§4 规则5）：
   * tags 含 "sensitivity:restricted" 约定标记，或内容命中凭据赋值形态（兜底）。
   */
  static isRestrictedMemory(memory: Pick<MemoryRow, "tags" | "content">): boolean {
    if (MemoryDistillService.parseMemoryTags(memory.tags).includes(RESTRICTED_TAG)) {
      return true
    }
    return SkillForgeService.isRestrictedContent(memory.content)
  }

  /**
   * 单 workspace 蒸馏主流程：契约 Job parse → 窗口扫描 → 隐私过滤 → 启发式
   * findings → Forge 联动 → short→mid 晋升 → 契约 Result parse 返回。
   *
   * @throws ZodError（job 违反 MemoryDistillJobSchema 时 —— 契约先校验原则）
   */
  static async runDistillForWorkspace(
    job: MemoryDistillJob,
    ctx: DistillRunContext,
  ): Promise<DistillRunOutput> {
    const parsedJob = MemoryDistillJobSchema.parse(job)

    const findings: MemoryDistillFinding[] = []
    const promotedMemoryIds: string[] = []
    const degradedTo: string[] = []
    const forgeOutcomes: DistillForgeOutcome[] = []
    let hadError = false

    const degrade = (entry: string) => {
      if (degradedTo.length < DEGRADED_TO_LIMIT) degradedTo.push(entry)
    }

    // ── 1. tier 承载检查：session 级在 Memory 表无承载 ─────────────────────
    const scanTiers = parsedJob.tierScope.filter((t) => t !== "session")
    if (scanTiers.length === 0) {
      degrade("memory-distill:session-tier-no-table-carrier")
      degrade("memory-distill:heuristic-only")
      return {
        result: MemoryDistillResultSchema.parse({
          contractVersion: MEMORY_DISTILL_VERSION,
          jobId: parsedJob.jobId,
          status: "completed",
          findings: [],
          promotedMemoryIds: [],
          tokensConsumed: 0,
          degradedTo,
        }),
        forgeOutcomes,
      }
    }
    if (parsedJob.tierScope.includes("session")) {
      degrade("memory-distill:session-tier-no-table-carrier")
    }
    degrade("memory-distill:heuristic-only")

    // ── 2. 扫描提炼窗口内的活跃记忆 ─────────────────────────────────────────
    const memories = (await prisma.memory.findMany({
      where: {
        workspaceId: parsedJob.workspaceId,
        status: "active",
        frozen: false,
        createdAt: {
          gte: new Date(parsedJob.window.from),
          lte: new Date(parsedJob.window.to),
        },
      },
      select: {
        id: true,
        workspaceId: true,
        type: true,
        content: true,
        summary: true,
        confidence: true,
        source: true,
        tags: true,
        version: true,
      },
      orderBy: { createdAt: "desc" },
      take: SCAN_LIMIT,
    })) as MemoryRow[]

    // ── 3. 隐私边界（§4 规则5）：restricted 记忆排除出分析池并留痕 ─────────
    const analyzable: MemoryRow[] = []
    for (const memory of memories) {
      if (MemoryDistillService.isRestrictedMemory(memory)) {
        degrade(`memory-distill:restricted-evidence-excluded:${memory.id}`)
        continue
      }
      analyzable.push(memory)
    }

    // 规则2：user-explicit 可作为证据被引用，但不参与自动晋升与 skill 候选固化
    const userExplicit = analyzable.filter((m) => m.source === USER_EXPLICIT_SOURCE)
    const distillable = analyzable.filter((m) => m.source !== USER_EXPLICIT_SOURCE)

    // ── 4. 启发式 A：pattern —— 同主题标签聚合（含 user-explicit 证据引用）──
    const topicGroups = new Map<string, MemoryRow[]>()
    for (const memory of analyzable) {
      const topic = MemoryDistillService.primaryTopic(memory)
      if (!topic) continue
      const group = topicGroups.get(topic)
      if (group) group.push(memory)
      else topicGroups.set(topic, [memory])
    }
    for (const [topic, group] of topicGroups) {
      if (group.length < PATTERN_MIN_EVIDENCE) continue
      findings.push({
        findingId: `fnd-${crypto.randomUUID()}`,
        kind: "pattern",
        statement: `工作区记忆中「${topic}」主题在提炼窗口内重复出现 ${group.length} 次，已形成稳定模式`.slice(
          0,
          STATEMENT_MAX,
        ),
        evidenceMemoryIds: group.slice(0, 50).map((m) => m.id),
        confidence: Math.min(0.9, 0.5 + group.length * 0.05),
      })
    }

    // ── 5. 启发式 B：skill-candidate —— 失败信号聚合（仅 distillable 池，────
    //     用户指令不得被系统自动固化为技能，须由用户主动走 user-instruction 信号）
    const failureMemories = distillable.filter((memory) => {
      const content = memory.content.toLowerCase()
      return FAILURE_KEYWORDS.some((keyword) => content.includes(keyword))
    })
    if (failureMemories.length >= SKILL_CANDIDATE_MIN_FAILURES) {
      const topicCount = new Map<string, number>()
      for (const memory of failureMemories) {
        const topic = MemoryDistillService.primaryTopic(memory) ?? "general"
        topicCount.set(topic, (topicCount.get(topic) ?? 0) + 1)
      }
      const topTopic =
        [...topicCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "general"
      const skillProposal: SkillForgeInput = {
        workspaceId: parsedJob.workspaceId,
        signals: ["high-frequency-failure", "distill-candidate"],
        evidence: { sessionIds: [], occurrences: failureMemories.length },
        proposedContent: MemoryDistillService.buildSkillMd(topTopic, failureMemories.length),
        rationale: `记忆蒸馏检测到「${topTopic}」场景高频失败信号，建议沉淀为技能草稿`,
        proposedBy: "system",
      }
      findings.push({
        findingId: `fnd-${crypto.randomUUID()}`,
        kind: "skill-candidate",
        statement: `「${topTopic}」流程失败信号聚合（${failureMemories.length} 条记忆），已生成技能候选草稿待审批`.slice(
          0,
          STATEMENT_MAX,
        ),
        evidenceMemoryIds: failureMemories.slice(0, 50).map((m) => m.id),
        confidence: 0.6,
        skillProposal,
      })
    }

    // ── 6. 启发式 C：insight —— 短期记忆沉淀提示 ───────────────────────────
    const shortMemories = distillable.filter((m) => m.type === "short")
    if (shortMemories.length >= INSIGHT_MIN_SHORTS) {
      findings.push({
        findingId: `fnd-${crypto.randomUUID()}`,
        kind: "insight",
        statement: `提炼窗口内积累 ${shortMemories.length} 条短期记忆，建议沉淀晋升为中长期记忆`.slice(
          0,
          STATEMENT_MAX,
        ),
        evidenceMemoryIds: shortMemories.slice(0, 50).map((m) => m.id),
        confidence: 0.5,
      })
    }
    // contradiction 启发式（互斥陈述检测）B3 不启用：误报率不可控，宁缺毋滥

    // ── 7. Forge 联动：skill-candidate → SkillForgeService（失败隔离）───────
    for (const finding of findings) {
      if (finding.kind !== "skill-candidate" || !finding.skillProposal) continue
      try {
        const forgeResult = await SkillForgeService.processForgeInput(
          finding.skillProposal,
          ctx.actor,
        )
        forgeOutcomes.push({ findingId: finding.findingId, forgeResult })
        if (forgeResult.status === "rejected-precheck") {
          degrade(`skill-forge:rejected-precheck:${forgeResult.draftId}`)
        }
      } catch (err) {
        hadError = true
        const msg = err instanceof Error ? err.message : String(err)
        degrade(`skill-forge:error:${msg.slice(0, 120)}`)
        logger.warn("[MemoryDistillService] Forge 联动失败，跳过该 finding", {
          traceId: ctx.traceId,
          workspaceId: parsedJob.workspaceId,
          findingId: finding.findingId,
          error: msg,
        })
      }
    }

    // ── 8. short→mid 晋升（pattern/insight 证据 ∩ distillable ∩ short）─────
    // 规则2：user-explicit 记忆不参与晋升；revision 记录 reason 便于 KCL 追溯
    const promoteCandidateIds = new Set<string>()
    for (const finding of findings) {
      if (finding.kind !== "pattern" && finding.kind !== "insight") continue
      for (const id of finding.evidenceMemoryIds) promoteCandidateIds.add(id)
    }
    let promotedCount = 0
    for (const memoryId of promoteCandidateIds) {
      if (promotedCount >= PROMOTE_LIMIT) {
        degrade("memory-distill:promote-limit-reached")
        break
      }
      const memory = distillable.find((m) => m.id === memoryId)
      if (!memory || memory.type !== "short") continue
      try {
        await prisma.$transaction([
          prisma.memory.update({
            where: { id: memory.id },
            data: { type: "mid", version: { increment: 1 } },
          }),
          prisma.memoryRevision.create({
            data: {
              workspaceId: memory.workspaceId,
              memoryId: memory.id,
              version: memory.version + 1,
              content: memory.content,
              summary: memory.summary,
              confidence: memory.confidence,
              editedBy: ctx.actor,
              reason: "m11-distill-promote: short→mid",
            },
          }),
        ])
        promotedMemoryIds.push(memory.id)
        promotedCount += 1
      } catch (err) {
        hadError = true
        const msg = err instanceof Error ? err.message : String(err)
        degrade(`memory-distill:promote-error:${memory.id}`)
        logger.warn("[MemoryDistillService] 晋升失败，跳过该记忆", {
          traceId: ctx.traceId,
          workspaceId: parsedJob.workspaceId,
          memoryId: memory.id,
          error: msg,
        })
      }
    }

    const result = MemoryDistillResultSchema.parse({
      contractVersion: MEMORY_DISTILL_VERSION,
      jobId: parsedJob.jobId,
      status: hadError ? "partial" : "completed",
      findings,
      promotedMemoryIds,
      tokensConsumed: 0,
      degradedTo,
    })
    return { result, forgeOutcomes }
  }

  /**
   * 生成 skill-candidate 的 SKILL.md 骨架（agentskills.io frontmatter）。
   * 红线：仅含聚合统计陈述，绝不复制任何记忆原文（§4 规则5/规则2 从源头兜底）。
   * 命名保留 CJK 以保证同主题跨批次 name 稳定（供 Forge 预检 3 同名去重命中）。
   */
  static buildSkillMd(topic: string, occurrences: number): string {
    const name = `distill-${topic.trim().toLowerCase().replace(/\s+/g, "-").slice(0, 30) || "general"}`
    return [
      "---",
      `name: ${name}`,
      `description: 自动蒸馏候选技能：处理「${topic}」场景的高频失败流程（M11 记忆蒸馏生成，待人工审批）`,
      "---",
      "",
      `# ${topic} 失败处理流程（候选）`,
      "",
      `本技能由记忆蒸馏自动生成：提炼窗口内检测到 ${occurrences} 条相关失败记忆。`,
      "审批通过前不参与任何执行；请在审批时补充标准操作步骤（SOP）后再启用。",
    ].join("\n")
  }
}
