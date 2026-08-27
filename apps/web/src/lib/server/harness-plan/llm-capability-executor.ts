/**
 * CAPABILITY 节点 LLM 语义执行（N4 产出；N5-1 升级为 token 级计费）
 *
 * resolve → load skill → load prompt → 调 LLM → 产出真实能力执行观测。
 * cost 从 token 级单价表计算（computeTokenCost），usage 缺失时 estimated=true 兜底（不伪造）。
 */
import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import yaml from "yaml"
import type { HarnessNodeResultV1 } from "@orrix/agent-os/event-contracts"
import { resolveEntryRef } from "./capability-executor"
import { computeTokenCost, type TokenUsage } from "./token-cost"

/** repo 根目录（从本文件位置向上 6 层）。 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..")

export interface LlmCallResult {
  text: string
  /** token 用量（provider 返回时提供，缺失则 estimated）。 */
  usage?: TokenUsage | null
  provider?: string
  model?: string
}

export interface LlmExecuteDeps {
  /** LLM 调用（DI）：返回文本 + token 用量 + provider/model。真实实现 = llm-provider 的 usage-aware 调用。 */
  llmCall: (opts: { systemPrompt: string; userPrompt: string }) => Promise<LlmCallResult>
}

export interface LlmExecuteResult {
  nodeResult: HarnessNodeResultV1
  /** 真实观测（供 RuntimeStatus 回填）。 */
  observation: {
    success: boolean
    durationMs: number
    costUsd: number
    costEstimated: boolean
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
  let output = ""
  let usage: TokenUsage | null = null
  let provider = "deepseek"
  let model = "DeepSeek-V4-Flash-Vision-Exp"
  let success = true
  let failureReason: string | null = null

  try {
    const skill = loadSkill(entryRef)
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
    const callResult = await deps.llmCall({ systemPrompt, userPrompt: userInput })
    output = callResult.text
    usage = callResult.usage ?? null
    provider = callResult.provider ?? provider
    model = callResult.model ?? model
  } catch (e) {
    success = false
    output = ""
    failureReason = e instanceof Error ? e.message : "LLM_EXECUTION_FAILED"
  }

  const durationMs = Date.now() - started
  const costResult = computeTokenCost(provider, model, usage)

  const nodeResult: HarnessNodeResultV1 = {
    nodeId,
    status: success ? "success" : "failed",
    output: success ? { text: output, length: output.length } : {},
    evidenceRefs: success ? [`skill:${skillId}`] : [],
    metrics: { durationMs, costUsd: costResult.costUsd },
    failureReason,
  }

  return {
    nodeResult,
    observation: {
      success,
      durationMs,
      costUsd: costResult.costUsd,
      costEstimated: costResult.estimated,
      outputLength: output.length,
    },
  }
}
