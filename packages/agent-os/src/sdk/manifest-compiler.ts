/**
 * Manifest Compiler — 行业包资产编译器
 *
 * P1-7 修复（AGENTS.md §2.3 / §1.2 / §2.1）：
 * 原本内联在 Hermes 域 API 路由 (apps/web/src/app/api/industry-packs/route.ts)
 * 中的 compilePackManifest 函数，承担了 Industry Pack 资产编译职责，违反三域原则。
 * 现迁移至 Industry Pack SDK 层，Hermes 域仅通过包导出调用。
 *
 * 职责：加载 Skills/Connectors/Workflows/Agents 四类资产，编译为
 * IndustryPackManifest 供 industry-pack-loader 写库使用。
 */

import fs from "fs"
import path from "path"
import yaml from "yaml"
import type {
  IndustryPackManifest,
  PackCapabilityEntry,
} from "../event-contracts"
import {
  loadIndustryManifest,
  loadIndustryWorkflowDag,
} from "./loader"

// ─── 内部辅助函数 ──────────────────────────────────────────────

function resolvePacksDir(): string {
  const candidates = [
    path.join(process.cwd(), "industry-packs"),
    path.resolve(process.cwd(), "..", "industry-packs"),
    path.resolve(process.cwd(), "..", "..", "industry-packs"),
  ]

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return candidates[candidates.length - 1]
}

function readAssetFile(basePathWithoutExt: string): any {
  const exts = [
    ".yaml",
    ".yml",
    ".json",
    ".skill.yaml",
    ".workflow.yaml",
    ".dashboard.yaml",
    ".eval.yaml",
    ".connector.yaml",
  ]
  for (const ext of exts) {
    const filePath = basePathWithoutExt + ext
    if (fs.existsSync(filePath)) {
      const rawText = fs.readFileSync(filePath, "utf-8")
      if (ext === ".json") {
        return JSON.parse(rawText)
      } else {
        return yaml.parse(rawText)
      }
    }
  }
  return null
}

// ─── 核心编译函数 ──────────────────────────────────────────────

/**
 * 编译行业包 Manifest：加载具体技能、连接器、工作流和智能体定义
 *
 * @param packId 行业包标识
 * @returns 完整的 IndustryPackManifest（含 capabilities 与 agents）
 */
export function compilePackManifest(packId: string): IndustryPackManifest {
  const sdkManifest = loadIndustryManifest(packId)
  const packsDir = resolvePacksDir()

  const capabilities: PackCapabilityEntry[] = []

  // 1. 加载 Skills
  const skillIds = sdkManifest.directory?.skills || []
  for (const skillId of skillIds) {
    const skillPath = path.join(packsDir, packId, "skills", skillId)
    const parsed = readAssetFile(skillPath)
    if (parsed) {
      const rawId = parsed.id || skillId
      // 自动读取同名的 .SKILL.md 内容
      let skillMdContent: string | undefined = undefined
      const mdPath = path.join(packsDir, packId, "skills", `${skillId}.SKILL.md`)
      if (fs.existsSync(mdPath)) {
        skillMdContent = fs.readFileSync(mdPath, "utf-8")
      }
      capabilities.push({
        id: rawId.startsWith("skill-") ? rawId : `skill-${rawId}`,
        type: "skill",
        displayName: parsed.displayName || parsed.name || skillId,
        description: parsed.description || "",
        version: parsed.version || "1.0.0",
        inputSchema: parsed.inputSchema || {},
        outputSchema: parsed.outputSchema || parsed.outputContract || {},
        tags: parsed.harnessTags || parsed.tags || [],
        changelog: parsed.changelog || "init",
        skillMdContent,
      })
    }
  }

  // 2. 加载 Connectors
  const mappingPath = path.join(packsDir, packId, "connectors", "mapping")
  const mappingRaw = readAssetFile(mappingPath)
  const mappings: any[] = Array.isArray(mappingRaw)
    ? mappingRaw
    : mappingRaw?.connectors && Array.isArray(mappingRaw.connectors)
      ? mappingRaw.connectors
      : [] // 兼容 mapping.yaml 顶层 `connectors:` 键包装
  for (const conn of mappings) {
    capabilities.push({
      id: conn.id,
      type: "connector",
      displayName: conn.name || conn.id,
      description: conn.description || "",
      version: conn.version || "1.0.0",
      inputSchema: {},
      outputSchema: {},
      tags: [conn.category || "general"],
      changelog: "init",
      configTemplate: conn,
    })
  }

  // 3. 加载 Workflows
  const wfIds = sdkManifest.directory?.workflows || []
  for (const wfId of wfIds) {
    const dag = loadIndustryWorkflowDag(packId, wfId)
    if (dag) {
      capabilities.push({
        id: wfId,
        type: "workflow",
        displayName: dag.name || wfId,
        description: dag.description || "",
        version: "1.0.0",
        inputSchema: {},
        outputSchema: {},
        tags: [],
        changelog: "init",
        workflowDefinition: {
          nodes: dag.nodes || [],
          edges: dag.edges || [],
        },
      })
    } else {
      const workflowPath = path.join(packsDir, packId, "workflows", wfId)
      const parsed = readAssetFile(workflowPath)
      if (parsed) {
        capabilities.push({
          id: parsed.id || wfId,
          type: "workflow",
          displayName: parsed.name || wfId,
          description: parsed.description || "",
          version: parsed.version || "1.0.0",
          inputSchema: {},
          outputSchema: {},
          tags: [],
          changelog: "init",
          workflowDefinition: {
            nodes: parsed.nodes || [],
            edges: parsed.edges || [],
          },
        })
      }
    }
  }

  // 4. 加载 Agents
  const agentIds = sdkManifest.directory?.agents || []
  const loadedAgents: any[] = []
  for (const agentId of agentIds) {
    const agentPath = path.join(packsDir, packId, "agents", agentId)
    const parsed = readAssetFile(agentPath)
    if (parsed) {
      loadedAgents.push({
        id: parsed.id || agentId,
        name: parsed.name || agentId,
        role: parsed.role || "",
        description: parsed.description || "",
        status: parsed.status || "active",
        source: parsed.source || "pack",
        category: parsed.category || [],
        bindSkills: parsed.bindSkills || parsed.skills || [],
        bindConnectors: parsed.bindConnectors || [],
        memoryPermission: parsed.memoryPermission || "read-write",
        harnessVersion: parsed.harnessVersion || "1.0.0",
        automationLevel: parsed.automationLevel || "L2",
        canDo: parsed.canDo || [],
        cannotDo: parsed.cannotDo || [],
        statsJson: parsed.statsJson || parsed.stats || {},
        lastActive: parsed.lastActive || new Date().toISOString(),
        industryId: parsed.industryId || packId,
        templateId: parsed.templateId || agentId,
        // 岗位编排分类（2026-10-29 编排重构）：四域 marketing/sales/support/ops
        // 或 general（行业增强通用岗位），loader 以 `岗位:` 标签落库，缺省不透传
        ...(parsed.position
          ? { position: parsed.position }
          : {}),
      })
    }
  }

  // 计算兼容性的最低 core 版本（B2 双读：优先 compatibleOsVersion.min）
  const compatRange = sdkManifest.compatibleOsVersion ?? sdkManifest.compatibleHermesApi
  const minVersion =
    typeof compatRange === "object" && compatRange !== null
      ? (compatRange as { min?: string }).min || "1.0.0"
      : "1.0.0"

  return {
    manifestVersion: "1.0",
    packId: sdkManifest.packId,
    packName: sdkManifest.name,
    packVersion: sdkManifest.version,
    description: sdkManifest.description || "",
    author: sdkManifest.author || "system",
    license: "MIT",
    tags: [sdkManifest.industry],
    targetIndustry: sdkManifest.industry,
    capabilities,
    dependencies: (sdkManifest.dependencies || []).map((d) => ({
      packId: typeof d === "string" ? d : (d as any).packId,
      version: ">=1.0.0",
      required: true,
    })),
    minHarnessCoreVersion: minVersion,
    changelog: "Initial version",
    agents: loadedAgents,
    // Phase 6 P6-4：src/ 运行时模块契约透传（installPack 安装期校验文件存在性）
    runtimeModules: sdkManifest.runtimeModules ?? [],
    // B3.1：pack-runtime 操作白名单 + 包强 schema 表声明透传（安装器/运行时使用）
    operations: sdkManifest.operations ?? [],
    schemaDeclarations: sdkManifest.schemaDeclarations ?? [],
    compatibleOsVersion: sdkManifest.compatibleOsVersion ?? null,
  } as any
}
