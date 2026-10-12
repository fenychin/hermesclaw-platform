/**
 * Selector 排序 + 选择模式判定（N2-2）
 *
 * 纯函数：输入已评分候选，输出确定性降序排序 + Top-1 / Top-2 cross-check /
 * minimal-DAG 模式判定。零 DB / 零 I/O / 零副作用。
 */
import type { CapabilityContractV1, CapabilityImplementationV1 } from "@orrix/agent-os/event-contracts"
import type { ScoredCandidate } from "./scorer"

export type SelectMode = "top-1" | "top-2-cross-check" | "minimal-dag"

export interface Selection {
  implementationId: string
  mode: SelectMode
  reason: string
}

export interface RankOptions {
  /** Top-1 与 Top-2 分差阈值（≤ 阈值且高风险 → 触发 cross-check）。 */
  top2GapThreshold: number
}

/** 高风险判据：需互证/审批/不可逆动作。 */
export function isHighRisk(contract: CapabilityContractV1): boolean {
  const g = contract.governance
  return (
    g.riskCeiling === "L3" ||
    g.riskCeiling === "L4" ||
    g.approvalRequired ||
    g.sideEffect === "external-write" ||
    g.sideEffect === "irreversible"
  )
}

/** 确定性降序排序：score 降序，同分按 implementationId 升序（无随机）。 */
export function sortCandidates(scored: ScoredCandidate[]): ScoredCandidate[] {
  return [...scored].sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score
    return a.implementationId < b.implementationId ? -1 : 1
  })
}

/**
 * 模式判定（优先级 R3 > R2 > R1，见设计备忘 §5）：
 *   R3 minimal-dag：选中实现是 workflow 或含降级链 → N3 编译，N2 只标记
 *   R2 top-2-cross-check：高风险 且 ≥2 eligible 且前两名分差 ≤ 阈值 → 双路径互证
 *   R1 top-1：默认单选
 */
export function rankAndSelect(
  scored: ScoredCandidate[],
  opts: RankOptions,
  contract: CapabilityContractV1,
  implById: Map<string, CapabilityImplementationV1>,
): { ranked: ScoredCandidate[]; selection: Selection | null } {
  const ranked = sortCandidates(scored)
  if (ranked.length === 0) return { ranked, selection: null }

  const top = ranked[0]
  const topImpl = implById.get(top.implementationId)

  // R3：minimal-dag
  const needsDag =
    topImpl != null &&
    (topImpl.runtime.kind === "orrix-core-workflow" || topImpl.fallback.targets.length > 0)
  if (needsDag) {
    return {
      ranked,
      selection: {
        implementationId: top.implementationId,
        mode: "minimal-dag",
        reason: "选中实现为工作流或含降级链，需最小 DAG 编排",
      },
    }
  }

  // R2：top-2-cross-check
  const gap = ranked.length >= 2 ? ranked[0].score - ranked[1].score : Infinity
  if (isHighRisk(contract) && ranked.length >= 2 && gap <= opts.top2GapThreshold) {
    return {
      ranked,
      selection: {
        implementationId: top.implementationId,
        mode: "top-2-cross-check",
        reason: "高风险能力前两名分差过小，需双路径互证",
      },
    }
  }

  // R1：top-1
  return {
    ranked,
    selection: {
      implementationId: top.implementationId,
      mode: "top-1",
      reason: "已选择最优实现（确定性评分排序）",
    },
  }
}
