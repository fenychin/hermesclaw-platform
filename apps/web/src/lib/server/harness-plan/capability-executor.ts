/**
 * 真实 CAPABILITY 节点执行器（N3 follow-up：补真实执行路径，替换 golden path 的 DI stub）
 *
 * 语义：ORRIX Capability 的 runtime.kind = orrix-core-skill，entryRef 指向 Pack 内的
 * YAML skill 定义文件。本执行器解析 entryRef → 读 YAML → 产出结构化 HarnessNodeResultV1
 * （真实 skill 元数据 + outputContract + 观测指标）。
 *
 * 说明：
 *   - 本执行器做「resolve + load」级真实执行（真实文件 I/O + YAML 解析 + skill 解析），
 *     不做 LLM 调用（LLM 语义执行是后续接线项）；costUsd=0、durationMs=真实读盘耗时。
 *   - 这是编排层模块（可文件 I/O），非纯函数；与 compiler/validate/converge 的纯函数边界区分。
 */
import { readFileSync } from "node:fs"
import { resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import yaml from "yaml"
import type { HarnessNodeResultV1 } from "@orrix/agent-os/event-contracts"

/** repo 根目录（从本文件位置向上 6 层：harness-plan → server → lib → src → web → apps → 根）。 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..")

/** entryRef → packId + skillId（entryRef 形如 industry-packs/<packId>/skills/<skillId>.yaml）。 */
export function resolveEntryRef(entryRef: string): { packId: string; skillId: string } {
  const normalized = entryRef.replace(/^\.?\//, "")
  const parts = normalized.split("/")
  // 期望：industry-packs / <packId> / skills / <skillId>.yaml
  const skillsIdx = parts.indexOf("skills")
  if (skillsIdx === -1) {
    return { packId: "", skillId: normalized.replace(/\.(yaml|yml)$/, "") }
  }
  const packId = parts[skillsIdx - 1] ?? ""
  const fileName = parts[parts.length - 1]
  const skillId = fileName.replace(/\.(yaml|yml)$/, "")
  return { packId, skillId }
}

export interface SkillExecutionResult {
  skillId: string
  skillName: string
  skillVersion: string
  outputContract: string[]
  entryRef: string
  durationMs: number
}

/** 读取 entryRef 指向的 skill YAML，产出真实执行结果。 */
export function executeCapabilitySkill(
  entryRef: string,
  nodeId: string,
  root = REPO_ROOT,
): HarnessNodeResultV1 {
  const started = Date.now()
  const { packId, skillId } = resolveEntryRef(entryRef)

  if (!packId || !skillId) {
    return {
      nodeId,
      status: "failed",
      output: {},
      evidenceRefs: [],
      metrics: { durationMs: Date.now() - started },
      failureReason: `ENTRY_REF_INVALID: ${entryRef}`,
    }
  }

  let raw: Record<string, unknown>
  try {
    raw = yaml.parse(readFileSync(resolve(root, entryRef), "utf-8")) as Record<string, unknown>
  } catch (e) {
    return {
      nodeId,
      status: "failed",
      output: {},
      evidenceRefs: [],
      metrics: { durationMs: Date.now() - started },
      failureReason: `SKILL_LOAD_FAILED: ${e instanceof Error ? e.message : String(e)}`,
    }
  }

  if (!raw || typeof raw !== "object") {
    return {
      nodeId,
      status: "failed",
      output: {},
      evidenceRefs: [],
      metrics: { durationMs: Date.now() - started },
      failureReason: "SKILL_YAML_INVALID",
    }
  }

  const skillIdActual = (raw.id as string) ?? skillId
  const skillName = (raw.displayName as string) ?? (raw.name as string) ?? skillId
  const skillVersion = (raw.version as string) ?? "1.0.0"
  const outputContract = Array.isArray(raw.outputContract) ? (raw.outputContract as string[]) : []

  const durationMs = Date.now() - started
  return {
    nodeId,
    status: "success",
    output: {
      skillId: skillIdActual,
      skillName,
      skillVersion,
      outputContract,
      entryRef,
    },
    evidenceRefs: [`skill:${skillIdActual}@${skillVersion}`],
    metrics: { durationMs },
    failureReason: null,
  }
}
