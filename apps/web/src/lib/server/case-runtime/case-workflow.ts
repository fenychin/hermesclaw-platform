/**
 * Case 工作流编排（N4 真实接线）：Signal 接收 → 幂等去重 → 分发 → advanceCase。
 * 从 route 层抽出，route 保持薄。
 */
import { getCase, updateCaseStatus, writeSignal } from "./case-repository"
import { handleSignal, type CaseSignal } from "./signal-handler"
import { advanceCase, type CaseStatus } from "./case-service"

export interface ReceiveCaseSignalResult {
  deduped: boolean
  transition: string | null
  status: CaseStatus
}

/** 接收并处理一个 Case Signal（幂等去重 + 状态推进）。 */
export async function receiveCaseSignal(caseId: string, signal: CaseSignal): Promise<ReceiveCaseSignalResult> {
  const caseRow = await getCase(caseId)
  if (!caseRow) {
    throw new CaseWorkflowError("CASE_NOT_FOUND", 404, "Case 不存在")
  }

  const written = await writeSignal(signal)
  if (written === null) {
    return { deduped: true, transition: null, status: caseRow.status as CaseStatus }
  }

  const dispatch = handleSignal(signal, new Set())
  let newStatus = caseRow.status as CaseStatus
  if (!dispatch.deduped && dispatch.transition) {
    newStatus = advanceCase(caseRow.status as CaseStatus, dispatch.transition)
    await updateCaseStatus(caseId, newStatus)
  }

  return { deduped: false, transition: dispatch.transition, status: newStatus }
}

export class CaseWorkflowError extends Error {
  constructor(public readonly code: string, public readonly httpStatus: number, message: string) {
    super(message)
    this.name = "CaseWorkflowError"
  }
}
