/**
 * Evidence Pack Builder — SearchEvidencePack 生成器
 *
 * 三域原则第二域：OpenClaw Execution Runtime。
 * 将多步回执聚合为统一证据包。
 */

import type { SearchEvidencePack } from "@hermesclaw/event-contracts"
import { SEARCH_CONTRACT_VERSION } from "@hermesclaw/event-contracts"
import type { BuildEvidencePackParams, EvidencePackBuilder } from "./types"

export function createEvidencePackBuilder(): EvidencePackBuilder {
  return {
    buildPack(params) {
      const sourceUrls: string[] = []
      const screenshots: Record<string, string> = {}
      const htmlSnapshots: Record<string, string> = {}
      const seenUrls = new Set<string>()

      for (const receipt of params.receipts) {
        for (const url of receipt.sourceUrls) {
          if (seenUrls.has(url)) continue
          seenUrls.add(url)
          sourceUrls.push(url)
          if (receipt.screenshot) screenshots[url] = receipt.screenshot
          if (receipt.htmlSnapshot) htmlSnapshots[url] = receipt.htmlSnapshot
        }
      }

      const evidencePack: SearchEvidencePack = {
        evidencePackId: `evp-${crypto.randomUUID()}`,
        taskId: params.task.taskId,
        workflowRunId: params.task.workflowRunId,
        sourceUrls,
        screenshots,
        htmlSnapshots,
        resultSnippets: params.resultSnippets,
        generatedAt: new Date().toISOString(),
        version: SEARCH_CONTRACT_VERSION,
      }
      return evidencePack
    },
  }
}
