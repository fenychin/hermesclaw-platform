/**
 * POST /api/agents/interpret-intent — 智能体意图解析（B2 修复）
 *
 * 三域归属：Hermes 控制核 — 意图理解
 *
 * 输入：{ userIntent, currentName?, industryPackId? }
 * 输出：{ agentDraft, interpretation, upgradeHints }
 *
 * 实现：复用孤岛版 intent-service.parseWizardIntent（LLM + Fallback Rule Engine）
 *
 * 审计点：proposal.generation.fallback（fallback 时由 intent-service 内部写入）
 */
import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { parseWizardIntent } from "@/lib/server/intent-service"
import { logger } from "@/lib/logger"
import crypto from "crypto"

interface RequestBody {
  userIntent?: string
  currentName?: string
  industryPackId?: string
}

export const POST = withRBAC<{ params: Promise<Record<string, string>> }>(
  async (request: Request, ctx: WorkspaceContext) => {
    try {
      let body: RequestBody = {}
      try {
        body = await request.json()
      } catch {
        return ApiResponse.error("请求体 JSON 解析失败", 400)
      }

      const userIntent = body.userIntent
      if (!userIntent || typeof userIntent !== "string" || userIntent.trim().length === 0) {
        return ApiResponse.error("userIntent 不能为空", 400)
      }

      // P6-3：行业上下文按「请求显式指定 → workspace 激活包 → default」推导，
      // 消除 UI 端硬编码 industryPackId 的必要性
      const industryId = body.industryPackId || ctx.industryId || "default"
      const taskId = `interpret-${crypto.randomUUID()}`

      // 复用孤岛版 intent-service.parseWizardIntent
      const parsed = await parseWizardIntent({
        goal: userIntent,
        selectedSkillIds: [],
        humanGates: [],
        workspaceId: ctx.workspaceId,
        industryId,
        taskId,
        agentId: "pending",
        workflowRunId: `run-interpret-${Date.now()}`,
      })

      // 适配落地版 Wizard 期望的响应结构
      const suggestedName = body.currentName || userIntent.slice(0, 20)
      const matchedSkillNames = parsed.matchedSkills.map((s) => s.displayName || s.skillId)

      const agentDraft = {
        suggestedName,
        role: deriveRoleFromActionType(parsed.actionType),
        conversationStarters: deriveConversationStarters(parsed.actionType, userIntent, matchedSkillNames),
      }

      const interpretation = {
        coreNeed: userIntent.slice(0, 100),
        actionType: parsed.actionType,
        riskLevel: parsed.riskLevel,
        confidence: parsed.confidence,
      }

      const upgradeHints = deriveUpgradeHints(parsed.riskLevel, matchedSkillNames.length)

      return ApiResponse.ok({ agentDraft, interpretation, upgradeHints })
    } catch (error) {
      logger.error("POST /api/agents/interpret-intent: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.error(
        error instanceof Error ? error.message : "意图解析失败",
        500,
      )
    }
  },
  "MEMBER",
)

function deriveRoleFromActionType(actionType: string): string {
  if (actionType.includes("quote") || actionType.includes("inquiry")) return "外贸业务员"
  if (actionType.includes("customer") || actionType.includes("follow")) return "客户经理"
  if (actionType.includes("market") || actionType.includes("intel")) return "市场情报员"
  if (actionType.includes("email")) return "邮件运营专员"
  return "AI 数字员工"
}

function deriveConversationStarters(
  actionType: string,
  userIntent: string,
  skills: string[],
): string[] {
  const starters: string[] = []
  if (skills.length > 0) {
    starters.push(`基于「${skills[0]}」技能，处理：${userIntent.slice(0, 60)}`)
  }
  if (actionType.includes("quote")) {
    starters.push("请提供询盘产品规格与目标市场，我将生成报价方案")
  }
  if (actionType.includes("customer")) {
    starters.push("今日需要跟进的客户清单与上次沟通摘要？")
  }
  starters.push("请说明此次任务的具体目标与边界")
  return starters.slice(0, 3)
}

function deriveUpgradeHints(riskLevel: string, skillCount: number): string[] {
  const hints: string[] = []
  if (riskLevel === "high") {
    hints.push("当前任务风险等级较高，建议设置 L3 审批门禁")
  }
  if (skillCount === 0) {
    hints.push("未匹配到行业技能，建议先安装对应 Industry Pack")
  }
  return hints
}
