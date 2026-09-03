/**
 * SkillForgeService —— 技能锻造服务（M11 Phase 2 B3）
 *
 * 实现 SKILL_FORGE 契约（packages/agent-os/src/event-contracts/skill-forge.ts v0.1.0）：
 * 隐私预检（设计 §4 规则5）+ UIRR 去重预检（CLAUDE.md §16.2）通过后，
 * 经 MemoryService.recordSkillDraftTrigger（L5 复用）写入 LearnedSkillDraft 表，
 * 接入存量 SkillDraft 审批链（approve/reject API + ApprovalCheckpoint §6.5）。
 *
 * rejected-precheck 语义（契约红线）：仅用于隐私预检不过与 UIRR 重复预检不过；
 * 预检拒绝不产生任何 LearnedSkillDraft / ApprovalCheckpoint 落库记录。
 *
 * UIRR 五层复用判定（CLAUDE.md §16.2 / AGENTS.md §12 强制产出物）：
 * - L1 Industry Pack 扩展：不适用（非行业包 manifest 能力）
 * - L2 Harness 治理对象：命中 —— LearnedSkillDraft + ApprovalCheckpoint 审批链全量复用
 * - L3 OpenClaw 上游：不适用（冻结版无 skill forge 面）
 * - L4 Hermes Agent 上游：不适用（hermes-agent v0.21.0 无运行时 forge API，#018 验证结论）
 * - L5 既有 adapter：命中 —— MemoryService.recordSkillDraftTrigger 直接复用
 * 结论：L2/L5 命中即停止 → 本服务只做「预检 + 接线」，不自研审批/存储机制。
 *
 * @module apps/web
 */
import crypto from "crypto"
import {
  SKILL_FORGE_VERSION,
  SkillForgeInputSchema,
  SkillForgeResultSchema,
  type SkillForgeInput,
  type SkillForgeResult,
} from "@orrix/agent-os/event-contracts"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { MemoryService } from "@/lib/server/memory-service"

/**
 * 隐私预检正则（§4 规则5）：proposedContent 禁止携带 restricted 凭据形态。
 * 与 context-security/restricted-blocklist.ts 的 RESTRICTED_FIELD_PATTERNS（字段名
 * 模式）互补：此处针对自由文本中的「凭据赋值 / 连接串 / 私钥块」形态做保守匹配。
 */
const RESTRICTED_CONTENT_PATTERNS: readonly RegExp[] = [
  /(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret|session[_-]?token|webhook[_-]?secret)\s*[:=]\s*\S+/i,
  /\b(?:sk|pk)-[A-Za-z0-9]{20,}/,
  /(?:mongodb(?:\+srv)?|postgres(?:ql)?|redis|amqp|mysql):\/\/[^\s/@:]+:[^\s@]+@/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
]

/** LearnedSkillDraft.sourceSkillId 的新建技能约定值（prisma/schema.prisma 字段注释） */
export const FORGE_NEW_SKILL_ID = "__new__"

/** 预检拒绝时不落库，契约 draftId 必填 → 用 forge-rejected 前缀追踪 ID 承载 */
const FORGE_REJECTED_TRACE_PREFIX = "forge-rejected"

/** 预检 3 的重复草稿判定窗口（与审批点 7 天有效期对齐） */
const DUPLICATE_DRAFT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export class SkillForgeService {
  /**
   * 解析 SKILL.md frontmatter 中的 name 字段（UIRR L5 去重键）。
   * 无 frontmatter 或无 name 时返回 null（调用方跳过名称去重）。
   */
  static extractSkillName(proposedContent: string): string | null {
    const frontmatter = proposedContent.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!frontmatter) return null
    const nameLine = frontmatter[1].match(/^name:\s*(.+?)\s*$/m)
    if (!nameLine) return null
    const name = nameLine[1].replace(/^["']|["']$/g, "").trim()
    return name.length > 0 ? name : null
  }

  /** 隐私预检（§4 规则5）：文本命中 restricted 凭据形态即拒绝 */
  static isRestrictedContent(text: string): boolean {
    return RESTRICTED_CONTENT_PATTERNS.some((pattern) => pattern.test(text))
  }

  /** 构造 rejected-precheck 结果（经契约 parse 保证形状合规） */
  private static buildRejectedResult(reason: string): SkillForgeResult {
    return SkillForgeResultSchema.parse({
      contractVersion: SKILL_FORGE_VERSION,
      draftId: `${FORGE_REJECTED_TRACE_PREFIX}-${crypto.randomUUID()}`,
      reviewPath: "uirr-five-layer",
      status: "rejected-precheck",
      reason: reason.slice(0, 500),
    })
  }

  /**
   * 锻造主流程：契约校验 → 隐私预检 → UIRR 去重预检 → recordSkillDraftTrigger 接线。
   *
   * @returns SkillForgeResult —— submitted（含 sld- draftId 与 acp- 审批点）或 rejected-precheck
   * @throws ZodError（输入违反 SkillForgeInputSchema 时 —— 契约先校验原则）
   */
  static async processForgeInput(
    input: SkillForgeInput,
    actor = "system:skill-forge",
  ): Promise<SkillForgeResult> {
    const parsed = SkillForgeInputSchema.parse(input)

    // ── 预检 1：隐私边界（§4 规则5 restricted 禁入 proposedContent）──────────
    if (SkillForgeService.isRestrictedContent(parsed.proposedContent)) {
      logger.warn("[SkillForgeService] 隐私预检拒绝：proposedContent 命中 restricted 凭据形态", {
        workspaceId: parsed.workspaceId,
        signals: parsed.signals,
      })
      return SkillForgeService.buildRejectedResult(
        "privacy: proposedContent 命中 restricted 凭据赋值形态（设计 §4 规则5，禁入锻造产物）",
      )
    }

    // ── 预检 2：UIRR L5 —— Skill 资产库同名去重（Skill @@unique([workspaceId, name])）──
    const skillName = SkillForgeService.extractSkillName(parsed.proposedContent)
    if (skillName) {
      const existingSkill = await prisma.skill.findFirst({
        where: { workspaceId: parsed.workspaceId, name: skillName },
        select: { id: true },
      })
      if (existingSkill) {
        return SkillForgeService.buildRejectedResult(
          `uirr-duplicate:L5 Skill 资产库已存在同名技能「${skillName}」（@@unique[workspaceId,name]）`,
        )
      }
    }

    // ── 预检 3：UIRR L2 —— 同 workspace 待审重复草稿去重（防审批队列刷屏）────
    // 审批窗口（7 天）内的 pending_review 草稿：同名（frontmatter name）优先比对，
    // 无 name 时以 rationale 全等兜底（跨批次失败计数变化不会误判为不同提案）
    const pendingDrafts = await prisma.learnedSkillDraft.findMany({
      where: {
        workspaceId: parsed.workspaceId,
        status: "pending_review",
        createdAt: { gte: new Date(Date.now() - DUPLICATE_DRAFT_WINDOW_MS) },
      },
      select: { skillDraftId: true, draftContent: true, rationale: true },
      take: 100,
    })
    const duplicateDraft = pendingDrafts.find((draft) => {
      if (skillName) {
        return SkillForgeService.extractSkillName(draft.draftContent) === skillName
      }
      return draft.rationale === parsed.rationale
    })
    if (duplicateDraft) {
      return SkillForgeService.buildRejectedResult(
        `uirr-duplicate:L2 已存在同名/同理由待审草稿 ${duplicateDraft.skillDraftId}，拒绝重复提交`,
      )
    }

    // ── 预检通过 → L5 接线：recordSkillDraftTrigger（自动创建 acp- 审批点）────
    // acp- ID 由本服务预生成并显式传入，保证 SkillForgeResult.approvalCheckpointId
    // 与 ApprovalCheckpoint.checkpointId / LearnedSkillDraft.approvalCheckpointId 三方一致
    const approvalCheckpointId = `acp-${crypto.randomUUID()}`
    const draftId = await MemoryService.recordSkillDraftTrigger({
      workspaceId: parsed.workspaceId,
      sourceSkillId: parsed.sourceSkillId ?? FORGE_NEW_SKILL_ID,
      trigger: `skill-forge:${parsed.signals.join("+")}`.slice(0, 120),
      proposedContent: parsed.proposedContent,
      rationale: parsed.rationale,
      proposedBy: parsed.proposedBy,
      actor,
      approvalCheckpointId,
    })

    return SkillForgeResultSchema.parse({
      contractVersion: SKILL_FORGE_VERSION,
      draftId,
      reviewPath: "uirr-five-layer",
      status: "submitted",
      approvalCheckpointId,
    })
  }
}
