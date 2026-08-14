/**
 * Case 运行时 DB 层（N4 真实接线）
 *
 * 用 prisma 持久化 Case / Epoch / Checkpoint / Signal。状态迁移由 advanceCase 校验后，
 * 经本层写入 DB；Signal 去重靠 idempotencyKey 唯一约束 + 显式查重。
 */
import { prisma } from "@/lib/prisma"

export type CaseStatusStr = string

export interface CreateCaseInput {
  caseId: string
  workspaceId: string
  type: string
  idempotencyKey: string
  createdBy: string
}

/** 创建 Case（幂等：caseId 或 idempotencyKey 已存在则返回既有）。 */
export async function createCase(input: CreateCaseInput) {
  const existing = await prisma.orrixCase.findFirst({
    where: { OR: [{ caseId: input.caseId }, { idempotencyKey: input.idempotencyKey }] },
  })
  if (existing) return existing

  return prisma.orrixCase.create({
    data: {
      caseId: input.caseId,
      workspaceId: input.workspaceId,
      type: input.type,
      status: "DRAFT",
      idempotencyKey: input.idempotencyKey,
      currentEpoch: 0,
      createdBy: input.createdBy,
    },
  })
}

export async function getCase(caseId: string) {
  return prisma.orrixCase.findUnique({ where: { caseId } })
}

/** 更新 Case 状态 + currentEpoch（迁移前先写 Checkpoint，由调用方保证）。 */
export async function updateCaseStatus(caseId: string, status: CaseStatusStr, currentEpoch?: number) {
  return prisma.orrixCase.update({
    where: { caseId },
    data: { status, ...(currentEpoch !== undefined ? { currentEpoch } : {}) },
  })
}

/** 写 Signal（幂等：idempotencyKey 唯一冲突 → 返回 null 表示重复）。 */
export async function writeSignal(input: {
  signalId: string
  caseId: string
  type: string
  idempotencyKey: string
  payload: Record<string, unknown>
}) {
  const existing = await prisma.orrixCaseSignal.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  })
  if (existing) return null

  return prisma.orrixCaseSignal.create({
    data: {
      signalId: input.signalId,
      caseId: input.caseId,
      type: input.type,
      idempotencyKey: input.idempotencyKey,
      payload: input.payload as never,
    },
  })
}

/** 写 Checkpoint（(caseId, epochNo) 唯一）。 */
export async function writeCheckpoint(input: {
  checkpointId: string
  caseId: string
  epochNo: number
  frozenVersions: Record<string, unknown>
  contextSnapshot: Record<string, unknown>
}) {
  return prisma.orrixCaseCheckpoint.create({
    data: {
      checkpointId: input.checkpointId,
      caseId: input.caseId,
      epochNo: input.epochNo,
      frozenVersions: input.frozenVersions as never,
      contextSnapshot: input.contextSnapshot as never,
    },
  })
}

/** 写 Epoch 记录。 */
export async function writeEpoch(input: {
  epochId: string
  caseId: string
  epochNo: number
  planId: string
  status: string
}) {
  return prisma.orrixCaseEpoch.create({
    data: {
      epochId: input.epochId,
      caseId: input.caseId,
      epochNo: input.epochNo,
      planId: input.planId,
      status: input.status,
    },
  })
}
