/**
 * GET /api/cron/memory-consolidation
 *
 * P0-1 修复:激活 MemoryService.compressMemories 与 mergeDuplicateMemories
 * 的生产调用点。之前两个方法是死代码,长期记忆永远为 0,无法实现"越用越懂用户"。
 *
 * 调度:每天 02:00 UTC(北京 10:00)低峰执行(参 vercel.json + docker/crontab)
 * 鉴权:Authorization: Bearer $CRON_SECRET(与 /api/cron/canary-eval 一致)
 *
 * 流程:
 * 1. 遍历所有存在 mid/long 记忆的 workspace
 * 2. 对每个 (workspace, projectId) 调用 compressMemories(mid → long 升格)
 * 3. 对每个 workspace 调用 mergeDuplicateMemories(long 去重融合)
 * 4. 全程写 AuditLog,单 workspace 失败不阻断其他
 *
 * 治理对齐:
 * - AuditLog 一致记录 traceId(贯穿压缩与合并两个阶段)
 * - 失败隔离:try/catch 包裹单 workspace,继续下一个
 * - 聚合响应限制 ≤ 50 条 workspace 记录,避免响应膨胀
 * - 与 AGENTS.md §5.1 进化闭环 = 执行 → 反馈 → 评估 → 提案 → 审批 对齐:
 *   本端点属于"评估"阶段,将散落 mid 知识沉淀为 long 知识供后续召回
 *
 * @module apps/web
 */
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog } from "@/lib/server/audit"
import { MemoryService } from "@/lib/server/memory-service"
import crypto from "crypto"

export const dynamic = "force-dynamic"
export const maxDuration = 300 // 与 vercel.json cron 配置一致

const ACTOR = "system:cron-memory-consolidation"
const MAX_WORKSPACES_IN_RESPONSE = 50 // 项目约束:聚合数据上限

export async function GET(request: Request) {
  // ── 鉴权 ──────────────────────────────────────────────────────
  const authHeader = request.headers.get("authorization")
  const cronSecret = process.env.CRON_SECRET || "dev_secret"
  if (authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } },
      { status: 401 },
    )
  }

  const traceId = `cron-mem-consolid-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`
  const startedAt = Date.now()
  logger.info("[cron-memory-consolidation] 开始执行", { traceId })

  const summary = {
    traceId,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null as string | null,
    durationMs: 0,
    workspacesScanned: 0,
    workspacesInResponse: 0,
    compressAttempts: 0,
    compressSuccesses: 0,
    mergeAttempts: 0,
    mergeSuccesses: 0,
    errors: [] as Array<{ workspaceId: string; phase: "compress" | "merge"; projectId?: string; error: string }>,
    workspaceResults: [] as Array<{
      workspaceId: string
      compressedProjects: number
      merged: boolean
    }>,
  }

  try {
    // ── 1. 找出所有有 mid/long 活跃记忆的 workspace ────────────
    // distinct workspaceId 一次性查询,避免逐 workspace 查询
    const [midWorkspaces, longWorkspaces] = await Promise.all([
      prisma.memory.findMany({
        where: { type: "mid", status: "active", frozen: false },
        select: { workspaceId: true, projectId: true },
        distinct: ["workspaceId", "projectId"],
      }),
      prisma.memory.findMany({
        where: { type: "long", status: "active", frozen: false },
        select: { workspaceId: true },
        distinct: ["workspaceId"],
      }),
    ])

    const workspaceSet = new Set<string>([
      ...midWorkspaces.map((m) => m.workspaceId),
      ...longWorkspaces.map((m) => m.workspaceId),
    ])
    summary.workspacesScanned = workspaceSet.size

    // ── 2. 按 workspace 逐个处理(失败隔离) ────────────────────
    for (const workspaceId of workspaceSet) {
      const wsResult = {
        workspaceId,
        compressedProjects: 0,
        merged: false,
      }

      // 2a. 压缩升格:对该 workspace 下每个有 mid 记忆的 projectId
      const midProjects = midWorkspaces.filter((m) => m.workspaceId === workspaceId)
      for (const { projectId } of midProjects) {
        summary.compressAttempts += 1
        try {
          const result = await MemoryService.compressMemories(
            workspaceId,
            projectId ?? "",
            ACTOR,
          )
          if (result) {
            summary.compressSuccesses += 1
            wsResult.compressedProjects += 1
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          summary.errors.push({ workspaceId, phase: "compress", projectId: projectId ?? "", error: msg })
          logger.warn("[cron-memory-consolidation] compress 失败,继续下一个", {
            traceId,
            workspaceId,
            projectId,
            error: msg,
          })
        }
      }

      // 2b. 去重融合:对该 workspace 调用一次 mergeDuplicateMemories
      // 仅当该 workspace 有 long 记忆时才尝试
      if (longWorkspaces.some((m) => m.workspaceId === workspaceId)) {
        summary.mergeAttempts += 1
        try {
          const result = await MemoryService.mergeDuplicateMemories(workspaceId, ACTOR)
          if (result) {
            summary.mergeSuccesses += 1
            wsResult.merged = true
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          summary.errors.push({ workspaceId, phase: "merge", error: msg })
          logger.warn("[cron-memory-consolidation] merge 失败,继续下一个", {
            traceId,
            workspaceId,
            error: msg,
          })
        }
      }

      summary.workspaceResults.push(wsResult)
    }

    // ── 3. 写 AuditLog(成功/失败均写) ────────────────────────
    summary.workspaceResults = summary.workspaceResults.slice(0, MAX_WORKSPACES_IN_RESPONSE)
    summary.workspacesInResponse = summary.workspaceResults.length
    summary.durationMs = Date.now() - startedAt
    summary.finishedAt = new Date().toISOString()

    const auditAction =
      summary.errors.length === 0
        ? "maintenance.memory-consolidation.completed"
        : "maintenance.memory-consolidation.partial"
    const auditRiskLevel = summary.errors.length === 0 ? "low" : "medium"

    await writeAuditLog({
      actor: ACTOR,
      action: auditAction,
      targetType: "memory",
      targetId: traceId,
      detail: `记忆体自我进化 cron 完成:扫描 ${summary.workspacesScanned} 个 workspace,` +
        `压缩升格 ${summary.compressSuccesses}/${summary.compressAttempts} 次,` +
        `去重融合 ${summary.mergeSuccesses}/${summary.mergeAttempts} 次,` +
        `错误 ${summary.errors.length} 个,耗时 ${summary.durationMs}ms`,
      riskLevel: auditRiskLevel,
      workspaceId: "system",
      contextSnapshot: {
        traceId,
        ...summary,
        // 错误详情限制 ≤ 50 条,避免 AuditLog 膨胀
        errors: summary.errors.slice(0, 50),
      },
    }).catch((err: unknown) => {
      logger.error("[cron-memory-consolidation] AuditLog 写入失败", {
        traceId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    logger.info("[cron-memory-consolidation] 执行完成", {
      traceId,
      durationMs: summary.durationMs,
      workspacesScanned: summary.workspacesScanned,
      compressSuccesses: summary.compressSuccesses,
      mergeSuccesses: summary.mergeSuccesses,
      errorCount: summary.errors.length,
    })

    return NextResponse.json({ success: true, data: summary })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    logger.error("[cron-memory-consolidation] 整体失败", { traceId, error: msg })

    await writeAuditLog({
      actor: ACTOR,
      action: "maintenance.memory-consolidation.failed",
      targetType: "memory",
      targetId: traceId,
      detail: `记忆体自我进化 cron 失败: ${msg}`,
      riskLevel: "high",
      workspaceId: "system",
      contextSnapshot: { traceId, error: msg, partialSummary: summary },
    }).catch(() => {})

    // cron 失败返回 200,避免 Vercel/Docker 反复重试(参 canary-eval 模式)
    return NextResponse.json(
      { success: false, error: { code: "CRON_MEMORY_CONSOLIDATION_FAILED", message: msg, traceId } },
      { status: 200 },
    )
  }
}
