/**
 * CAPABILITY 节点 LLM 语义执行（N4 follow-up：接 LLM 执行，替代 resolve+load 的 file I/O 观测）
 *
 * 与 capability-executor.ts（resolve+load，文件 I/O）不同：本模块做「resolve → load skill
 * → load prompt → 调 LLM → 产出真实能力执行观测（cost/latency/success）」。
 *
 * LLM 调用通过 DI 注入（llmCall），单元测试用 mock，真实执行用 llm-provider.callLlmText。
 * 输出 HarnessNodeResultV1 的 metrics 携带真实 durationMs / costUsd，供 RuntimeStatus 回填。
 */
import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import yaml from "yaml"
import type { HarnessNodeResultV1 } from "@hermesclaw/event-contracts"
import { resolveEntryRef } from "./capability-executor"

/** repo 根目录（从本文件位置向上 6 层）。 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..")

export interface LlmExecuteDeps {
  /** LLM 调用（DI）：返回文本输出。真实实现 = llm-provider.callLlmText。 */
  llmCall: (opts: { systemPrompt: string; userPrompt: string }) => Promise<string>
  /** 成本估算（DI）：输出长度 → costUsd。真实实现按 provider 计费。 */
  estimateCost?: (outputLength: number) => number
}

export interface LlmExecuteResult {
  nodeResult: HarnessNodeResultV1
  /** 真实观测（供 RuntimeStatus 回填）。 */
  observation: {
    success: boolean
    durationMs: number
    costUsd: number
    outputLength: number
  }
}

/** 读取 skill YAML，返回 systemPromptRef（缺省用 description 兜底）。 */
function loadSkill(entryRef: string): { promptRef: string | null; description: string } {
  const raw = yaml.parse(readFileSync(resolve(REPO_ROOT, entryRef), "utf-8")) as Record<string, unknown>
  return {
    promptRef: typeof raw.systemPromptRef === "string" ? raw.systemPromptRef : null,
    description: typeof raw.description === "string" ? raw.description : "",
  }
}

/** 真实 LLM 执行一个 CAPABILITY 节点。 */
export async function executeCapabilityWithLlm(
  entryRef: string,
  nodeId: string,
  userInput: string,
  deps: LlmExecuteDeps,
): Promise<LlmExecuteResult> {
  const { packId, skillId } = resolveEntryRef(entryRef)
  const started = Date.now()

  let systemPrompt: string
  let output: string
  let success = true
  let failureReason: string | null = null

  try {
    const skill = loadSkill(entryRef)
    // 优先 systemPromptRef 对应的 prompt；缺省用 skill description 兜底
    if (skill.promptRef) {
      try {
        const promptPath = resolve(REPO_ROOT, "industry-packs", packId, "prompts", `${skill.promptRef}.md`)
        systemPrompt = readFileSync(promptPath, "utf-8")
      } catch {
        systemPrompt = skill.description || `执行能力 ${skillId}`
      }
    } else {
      systemPrompt = skill.description || `执行能力 ${skillId}`
    }
    output = await deps.llmCall({ systemPrompt, userPrompt: userInput })
  } catch (e) {
    success = false
    output = ""
    failureReason = e instanceof Error ? e.message : "LLM_EXECUTION_FAILED"
  }

  const durationMs = Date.now() - started
  const costUsd = deps.estimateCost ? deps.estimateCost(output.length) : 0

  const nodeResult: HarnessNodeResultV1 = {
    nodeId,
    status: success ? "success" : "failed",
    output: success ? { text: output, length: output.length } : {},
    evidenceRefs: success ? [`skill:${skillId}`] : [],
    metrics: { durationMs, costUsd },
    failureReason,
  }

  return {
    nodeResult,
    observation: { success, durationMs, costUsd, outputLength: output.length },
  }
}
