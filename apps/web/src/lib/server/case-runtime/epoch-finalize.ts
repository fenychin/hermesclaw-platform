/**
 * Case Epoch 终态质量回填（N5 follow-up：补上「待写入方」之二）
 *
 * runEpoch 只产 EpochResult（不持久化），本文件负责在 Epoch 执行后：
 *   1. 把 OrrixCaseEpoch.status 推进到终态（COMPLETED / FAILED）
 *   2. 从 nodeResults 推导 0..1 质量，回填到 Checkpoint.contextSnapshot.quality
 *
 * 被 prisma-datasource.getHistoricalEpochs 读取，供 N5 贡献归因（消融/边际效用）使用。
 */
import { prisma } from "@/lib/prisma"
import type { HarnessNodeResultV1 } from "@orrix/agent-os/event-contracts"

/** 由 nodeResults 推导 Epoch 质量（0..1）与完成态。 */
export function deriveEpochQuality(nodeResults: HarnessNodeResultV1[]): {
  completed: boolean
  quality: number
  successCount: number
  decisiveCount: number
} {
  const decisive = nodeResults.filter((r) => r.status === "success" || r.status === "failed")
  const successCount = decisive.filter((r) => r.status === "success").length
  const quality = decisive.length === 0 ? 0 : successCount / decisive.length
  // skipped 视为非失败（该节点无需执行），blocked 视为失败
  const completed = nodeResults.length > 0 && nodeResults.every((r) => r.status !== "failed" && r.status !== "blocked")
  return { completed, quality, successCount, decisiveCount: decisive.length }
}

/**
 * 终态质量回填（幂等：同一 (caseId, epochNo) 重复调用覆盖更新）。
 * 无 Checkpoint 时不回填质量（归因维度自然降级为 insufficient_data，不凑数）。
 */
export async function finalizeEpoch(input: {
  caseId: string
  epochNo: number
  nodeResults: HarnessNodeResultV1[]
}): Promise<{ completed: boolean; quality: number }> {
  const derived = deriveEpochQuality(input.nodeResults)
  const status = derived.completed ? "COMPLETED" : "FAILED"

  await prisma.orrixCaseEpoch.updateMany({
    where: { caseId: input.caseId, epochNo: input.epochNo },
    data: { status },
  })

  const checkpoint = await prisma.orrixCaseCheckpoint.findFirst({
    where: { caseId: input.caseId, epochNo: input.epochNo },
  })
  if (checkpoint) {
    const snapshot = (checkpoint.contextSnapshot as Record<string, unknown>) ?? {}
    await prisma.orrixCaseCheckpoint.update({
      where: { checkpointId: checkpoint.checkpointId },
      data: {
        contextSnapshot: {
          ...snapshot,
          quality: derived.quality,
          completed: derived.completed,
        } as never,
      },
    })
  }

  return { completed: derived.completed, quality: derived.quality }
}
