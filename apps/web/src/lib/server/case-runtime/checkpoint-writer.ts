/**
 * Case Epoch 边界快照（N4-2）
 *
 * 每个 Epoch 结束写 Checkpoint：版本冻结块（capability/pack/prompt/schema 版本）
 * + 上下文快照。`(caseId, epochNo)` 唯一（Prisma @@unique），可回放。
 */
import { createHash } from "node:crypto"

export interface VersionFreeze {
  capabilityVersions: Record<string, string>
  packVersions: Record<string, string>
  promptVersions: Record<string, string>
  schemaVersions: Record<string, string>
}

export interface CaseCheckpoint {
  checkpointId: string
  caseId: string
  epochNo: number
  frozenVersions: VersionFreeze
  contextSnapshot: Record<string, unknown>
}

/** 稳定序列化（递归排序键），保证同内容同 checkpointId。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`
}

/** 构建 Epoch 边界 Checkpoint（纯函数，内容寻址 checkpointId）。 */
export function buildCheckpoint(input: {
  caseId: string
  epochNo: number
  frozenVersions: VersionFreeze
  contextSnapshot: Record<string, unknown>
}): CaseCheckpoint {
  const content = {
    caseId: input.caseId,
    epochNo: input.epochNo,
    frozenVersions: input.frozenVersions,
    contextSnapshot: input.contextSnapshot,
  }
  const checkpointId = `ckpt-${createHash("sha256").update(stableStringify(content)).digest("hex").slice(0, 16)}`
  return { checkpointId, ...content }
}
