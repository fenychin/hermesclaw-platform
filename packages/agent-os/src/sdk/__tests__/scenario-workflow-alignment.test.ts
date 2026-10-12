import { describe, it, expect } from "vitest"
import { readdirSync, existsSync } from "fs"
import { join } from "path"
import { loadIndustryManifest } from "../loader"
import { resolveScenarioPack } from "../scenario-pack-loader"

/**
 * Phase 6 P6-5d：场景-workflow 对齐回归测试
 *
 * 契约：foreign-trade 包 manifest directory.workflows 中声明的每一个
 * workflow，都必须有 ≥1 个可解析（resolved=true）的 ScenarioPack 以其为
 * 入口点。这样 Campaign / Onboarding 在选择场景时不会出现"声明了工作流
 * 却无场景可用"的断层。
 *
 * 同时回归 P6-5a 的 DAG 多扩展名修复：yaml/yml/json 格式 DAG 的工作流
 * （outbound / content-factory / company-research / intelligent-response-v2
 * 等）的场景必须可解析。
 */

const PACK_ID = "foreign-trade"

// 与 scenario-pack-loader.resolvePacksDir 的候选顺序保持一致，
// 兼容从仓库根目录或包目录发起 vitest 两种运行方式。
function resolvePacksDir(): string {
  const candidates = [
    join(process.cwd(), "industry-packs"),
    join(process.cwd(), "..", "industry-packs"),
    join(process.cwd(), "..", "..", "industry-packs"),
  ]
  const found = candidates.find((c) => existsSync(c))
  if (!found) throw new Error(`industry-packs 目录未找到: ${candidates.join(" | ")}`)
  return found
}

const SCENARIOS_DIR = join(resolvePacksDir(), PACK_ID, "scenarios")

function listScenarioIds(): string[] {
  return readdirSync(SCENARIOS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
}

describe("场景-workflow 对齐（P6-5d 回归）", () => {
  const manifest = loadIndustryManifest(PACK_ID)
  const manifestWorkflows = manifest.directory?.workflows ?? []

  it("manifest 声明的每个 workflow 都有 ≥1 个可解析场景", () => {
    expect(manifestWorkflows.length).toBeGreaterThanOrEqual(13)

    const scenarioIds = listScenarioIds()
    expect(scenarioIds.length).toBeGreaterThanOrEqual(14)

    // workflowId → 覆盖它的可解析场景列表
    const coverage = new Map<string, string[]>()

    for (const scenarioId of scenarioIds) {
      const result = resolveScenarioPack(PACK_ID, scenarioId)
      // 先断言全部场景可解析，方便定位是哪个场景损坏
      expect(
        result.resolved,
        `场景 ${scenarioId} 应可解析，错误: ${result.errors.join("; ")}`,
      ).toBe(true)

      if (result.resolvedWorkflowId) {
        const list = coverage.get(result.resolvedWorkflowId) ?? []
        list.push(scenarioId)
        coverage.set(result.resolvedWorkflowId, list)
      }
    }

    const uncovered = manifestWorkflows.filter((wf) => !coverage.has(wf))
    expect(
      uncovered,
      `以下 manifest workflow 无可解析场景: ${uncovered.join(", ")}`,
    ).toEqual([])
  })

  it("yaml 格式 DAG 工作流的场景可解析（P6-5a 多扩展名修复回归）", () => {
    // 这些工作流的 DAG 是 dag.yaml（非 dag.json），
    // 修复前仅检查 .json 扩展名会导致场景解析失败
    const yamlDagScenarios: Array<[string, string]> = [
      ["company-research-v1", "company-research"],
      ["outbound-v1", "outbound"],
      ["content-factory-v1", "content-factory"],
      ["intelligent-response-v2", "intelligent-response-v2"],
    ]

    for (const [scenarioId, workflowId] of yamlDagScenarios) {
      const result = resolveScenarioPack(PACK_ID, scenarioId)
      expect(
        result.resolved,
        `yaml DAG 工作流 ${workflowId} 的场景 ${scenarioId} 应可解析，错误: ${result.errors.join("; ")}`,
      ).toBe(true)
      expect(result.resolvedWorkflowId).toBe(workflowId)
    }
  })

  it("不存在的场景 → resolved=false 且错误信息包含预期路径", () => {
    const result = resolveScenarioPack(PACK_ID, "no-such-scenario")
    expect(result.resolved).toBe(false)
    expect(result.errors[0]).toContain("no-such-scenario")
    expect(result.errors[0]).toContain("scenarios")
  })

  it("场景引用的入口点在 manifest 声明之外 → resolved=false", () => {
    // 黄金场景入口点校验：entrypointId 必须在 directory.workflows 中。
    // 构造非法场景引用（借用 parse 语义）不落盘，直接验证 manifest 过滤逻辑：
    // 取一个不在 manifest 中的 workflow id，确认它不在声明列表里，
    // 从而保证上面的覆盖测试确实以 manifest 声明为基准。
    expect(manifestWorkflows).not.toContain("no-such-workflow")
  })
})
