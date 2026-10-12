/**
 * Chat 认知会话服务（C1+C4 — v3.44.09-dev）
 *
 * 职责：
 *   C1. /api/chat 入口创建/绑定 HermesCognitiveSession —— Chat 不再是无状态
 *   C4. 同步创建 WorkflowSession 绑定 HermesCognitiveSession + WorkflowRun
 *
 * UIRR 决策表（§12.7 强制）：
 *   L1 Industry Pack    ❌ 不提供会话管理
 *   L2 Harness 治理对象 ✅ HermesCognitiveSession 已是治理对象（§3.6 三表拆分）
 *   L3 OpenClaw 上游    ❌ 不提供认知循环
 *   L4 Hermes Agent 上游 ⚠️ hermes mcp serve 暴露 conversations 但不暴露 session 管理
 *   L5 既有 adapter     ✅ HermesCognitiveSession + WorkflowSession Prisma model 已存在
 *   结论：完全复用 L5，不自研
 *
 * 设计约束：
 *   - 不真 spawn hermes mcp serve（chat 路径是短生命周期请求，不启动子进程）
 *   - 仅在 DB 记录 HermesCognitiveSession（status=active）+ WorkflowSession
 *   - 幂等：同 taskId + workflowRunId 重复调用时返回已有 session
 *
 * @module apps/web
 */

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
// K-9 修复（用户批 K9-A）：删除不存在的 Actor 类型 import（audit.ts 中 actor 是 string）
import crypto from "crypto"

// ==============================
// 类型
// ==============================

export interface BindCognitiveSessionInput {
  workspaceId: string
  taskId: string
  workflowRunId: string
  industryId?: string | null
  agentId?: string | null
  userId?: string | null
  actor: string // K-9 修复（用户批 K9-A）：audit.ts 中 actor 字段是 string
  /** 用户首条消息摘要（用于 goal 字段） */
  userMessageExcerpt?: string
}

export interface BindCognitiveSessionResult {
  cognitiveSessionId: string
  workflowSessionId: string
  /** 是否首次创建（false 表示幂等返回已有 session） */
  created: boolean
}

// ==============================
// 核心服务
// ==============================

/**
 * C1+C4：为 /api/chat 入口绑定认知会话 + 工作流会话
 *
 * 幂等逻辑：同 workspaceId + workflowRunId 已有 WorkflowSession → 返回已有 session
 */
export async function bindCognitiveSession(
  input: BindCognitiveSessionInput,
): Promise<BindCognitiveSessionResult> {
  const {
    workspaceId,
    taskId,
    workflowRunId,
    industryId,
    agentId,
    userId,
    actor,
    userMessageExcerpt,
  } = input

  // 幂等检查：同 workflowRunId 是否已有 WorkflowSession
  const existing = await prisma.workflowSession.findUnique({
    where: { workflowRunId },
    include: { cognitiveSession: true },
  })

  if (existing && existing.cognitiveSession) {
    return {
      cognitiveSessionId: existing.cognitiveSession.cognitiveSessionId,
      workflowSessionId: existing.workflowSessionId,
      created: false,
    }
  }

  // 1. 创建 HermesCognitiveSession（C1）
  const cognitiveSessionId = `cog-${crypto.randomUUID()}`
  const now = new Date()

  const cognitiveSession = await prisma.hermesCognitiveSession.create({
    data: {
      cognitiveSessionId,
      workspaceId,
      mode: "human-in-loop",
      goal: userMessageExcerpt
        ? userMessageExcerpt.substring(0, 200)
        : "Chat 对话认知会话",
      inputContext: {
        taskId,
        workflowRunId,
        industryId,
        triggeredBy: "chat",
      },
      status: "active",
      startedAt: now,
      agentId: agentId ?? null,
      userId: userId ?? null,
      createdBy: typeof actor === "string" ? actor : "system",
      contextSnapshot: {
        taskId,
        workflowRunId,
        boundAt: now.toISOString(),
      },
    },
  })

  // 2. 创建 WorkflowSession 绑定 HermesCognitiveSession + WorkflowRun（C4）
  const workflowSessionId = `wfs-${crypto.randomUUID()}`
  await prisma.workflowSession.create({
    data: {
      workflowSessionId,
      workspaceId,
      workflowRunId,
      cognitiveSessionId: cognitiveSession.cognitiveSessionId,
      taskId,
      industryId: industryId ?? null,
      agentId: agentId ?? null,
      status: "running",
      startedAt: now,
    },
  })

  // 3. 写审计日志
  await writeAuditLog({
    actor,
    action: "chat.cognitive_session.bound",
    targetType: "hermes_cognitive_session",
    targetId: cognitiveSession.cognitiveSessionId,
    detail: `Chat 认知会话已绑定: cognitiveSessionId=${cognitiveSessionId}, workflowSessionId=${workflowSessionId}, taskId=${taskId}, workflowRunId=${workflowRunId}`,
    riskLevel: "low",
    workspaceId,
    workflowRunId,
    contextSnapshot: {
      cognitiveSessionId,
      workflowSessionId,
      taskId,
      workflowRunId,
    },
  }).catch((err) => {
    logger.warn("[chat-cognitive-service] 审计日志写入失败（不阻断主链路）", {
      cognitiveSessionId,
      workflowRunId,
      error: err instanceof Error ? err.message : String(err),
    })
  })

  logger.info("[chat-cognitive-service] 认知会话已绑定", {
    cognitiveSessionId,
    workflowSessionId,
    taskId,
    workflowRunId,
    workspaceId,
  })

  return {
    cognitiveSessionId: cognitiveSession.cognitiveSessionId,
    workflowSessionId,
    created: true,
  }
}

/**
 * 标记认知会话完成（在 chat onComplete 回调中调用）
 */
export async function completeCognitiveSession(
  cognitiveSessionId: string,
  workflowRunId: string,
  workspaceId: string,
  mergedOutput?: string,
): Promise<void> {
  const now = new Date()

  try {
    // 更新 HermesCognitiveSession
    await prisma.hermesCognitiveSession.update({
      where: { cognitiveSessionId },
      data: {
        status: "completed",
        endedAt: now,
        mergedOutput: mergedOutput
          ? { contentLength: mergedOutput.length, excerpt: mergedOutput.substring(0, 500) }
          : undefined,
      },
    })

    // 更新 WorkflowSession
    await prisma.workflowSession.update({
      where: { workflowRunId },
      data: {
        status: "completed",
        completedAt: now,
      },
    })
  } catch (err) {
    logger.warn("[chat-cognitive-service] 标记认知会话完成失败（不阻断响应）", {
      cognitiveSessionId,
      workflowRunId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}
