/**
 * Case 超时扫描（N4 收口）
 *
 * cron tick 复用通道：发现 WAITING_* 且 deadlineAt < now 的 Case，产 timeout Signal
 * （幂等去重）。**超时 ≠ 失败**：本扫描只「发现到期 + 产 Signal」，不裁决归宿——
 * 归宿由 Core 的 advanceCase（AT_RISK / ESCALATE_HUMAN / FAILED）决策。
 *
 * 查询走 (status, deadlineAt) 复合索引，DB 级过滤，不全表扫描。
 */
import { prisma } from "@/lib/prisma"
import { writeSignal } from "./case-repository"
import { timerIdempotencyKey } from "./idempotency"

export interface CaseTimeoutScanResult {
  scanned: number
  signaled: number
}

/** 扫描超时 Case 并产 timeout Signal（幂等）。 */
export async function scanCaseTimeouts(now: Date = new Date()): Promise<CaseTimeoutScanResult> {
  const overdue = await prisma.orrixCase.findMany({
    where: {
      status: { in: ["WAITING_EXTERNAL", "WAITING_APPROVAL"] },
      deadlineAt: { lt: now },
    },
    select: { caseId: true, deadlineAt: true },
    orderBy: { deadlineAt: "asc" },
  })

  let signaled = 0
  for (const c of overdue) {
    if (!c.deadlineAt) continue
    const key = timerIdempotencyKey(c.caseId, c.deadlineAt.toISOString())
    const written = await writeSignal({
      signalId: `sig-timeout-${c.caseId}`,
      caseId: c.caseId,
      type: "timeout",
      idempotencyKey: key,
      payload: { deadlineAt: c.deadlineAt.toISOString() },
    })
    if (written !== null) signaled += 1
  }

  return { scanned: overdue.length, signaled }
}
