/**
 * SEARCH-P2-01 装载验证脚本
 *
 * 验证：manifest / 3 skill / 1 workflow / 2 schema 都能被 SDK 正确解析
 *
 * 三域边界（AGENTS.md §10.3 / CLAUDE.md §3.2）：
 * - 仅通过 @hermesclaw/industry-pack-sdk 公开 API 装载行业包资产
 * - 严禁 import "@hermesclaw/<pkg>/src/..." 或相对路径钻进 packages 内部
 * - schema 位于 knowledge/extraction/，不属于 SDK 装载目录，使用 Node 内置 fs 读取
 */
import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  loadIndustryManifest,
  loadIndustrySkills,
  loadIndustryWorkflow,
} from "@hermesclaw/industry-pack-sdk"

// 不依赖 process.cwd()：从脚本文件位置反推 monorepo 根。
//   apps/web/scripts/verify-search-p2-01.ts  →  ../../../industry-packs/
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, "..", "..", "..")
const PACK = "foreign-trade"

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`[FAIL] ${msg}`)
    process.exit(1)
  } else {
    console.log(`[OK]   ${msg}`)
  }
}

// 1. Manifest（走 SDK 公开 API）
const manifest = loadIndustryManifest(PACK)
assert(manifest.packId === PACK, "manifest.packId === foreign-trade")
assert(manifest.version === "1.2.0", "manifest.version === 1.2.0")
assert(
  manifest.directory?.skills?.includes("website-discovery"),
  "manifest 含 website-discovery skill",
)
assert(
  manifest.directory?.skills?.includes("company-intelligence"),
  "manifest 含 company-intelligence skill",
)
assert(
  manifest.directory?.skills?.includes("social-footprint"),
  "manifest 含 social-footprint skill",
)
assert(
  manifest.directory?.workflows?.includes("company-research"),
  "manifest 含 company-research workflow",
)
const hasMigRule = manifest.migrationRules?.some(
  (r) => r.fromVersion === "1.1.0" && r.toVersion === "1.2.0",
)
assert(hasMigRule, "manifest 含 1.1.0 → 1.2.0 迁移规则")

// 2. Skills（走 SDK 公开 API）
const skills = loadIndustrySkills(PACK)
const skillIds = skills.map((s) => s.id)
assert(skillIds.includes("website-discovery"), "skill: website-discovery loaded")
assert(skillIds.includes("company-intelligence"), "skill: company-intelligence loaded")
assert(skillIds.includes("social-footprint"), "skill: social-footprint loaded")

// 3. Workflow（走 SDK 公开 API）
const wf = loadIndustryWorkflow(PACK, "company-research")
assert(wf.meta.id === "company-research", "workflow meta.id 一致")
assert(wf.dag !== null, "workflow dag 存在")
assert(
  wf.dag!.nodes.length === 7,
  `dag nodes 数量 = 7, 实际 ${wf.dag!.nodes.length}`,
)
assert(
  wf.dag!.edges.length === 7,
  `dag edges 数量 = 7, 实际 ${wf.dag!.edges.length}`,
)

const nodeIds = wf.dag!.nodes.map((n) => n.id)
const expectedNodes = ["start", "discover", "fetch", "extract-company", "extract-social", "summary", "save"]
for (const n of expectedNodes) {
  assert(nodeIds.includes(n), `dag 含节点: ${n}`)
}

const saveNode = wf.dag!.nodes.find((n) => n.id === "save")
assert(saveNode?.kind === "data-write", "save 节点 kind = data-write")

const discoverNode = wf.dag!.nodes.find((n) => n.id === "discover")
assert(discoverNode?.kind === "skill", "discover 节点 kind = skill")
assert(
  discoverNode?.config?.skillId === "website-discovery",
  "discover.config.skillId === website-discovery",
)

const fetchNode = wf.dag!.nodes.find((n) => n.id === "fetch")
assert(fetchNode?.kind === "task", "fetch 节点 kind = task")
assert(
  fetchNode?.config?.handler === "openclaw.search.dispatch",
  "fetch.handler === openclaw.search.dispatch (走 SEARCH-P1-03 派发端点)",
)

const fetchEdges = wf.dag!.edges.filter((e) => e.from === "fetch")
assert(
  fetchEdges.length === 2 &&
    fetchEdges.some((e) => e.to === "extract-company") &&
    fetchEdges.some((e) => e.to === "extract-social"),
  "fetch 节点并行扇出到 extract-company 和 extract-social",
)

const saveEdges = wf.dag!.edges.filter((e) => e.to === "save")
assert(
  saveEdges.length === 1 && saveEdges[0]?.from === "summary",
  "save 是唯一终点，summary 是唯一前驱",
)

// 4. Schemas（结构性格检）
// 注意：这两个 schema 位于 knowledge/extraction/，不在 SDK 装载目录（schemas/）内，
// 故使用 Node 内置 fs 读取；仅限本脚本做断言校验使用，不作为 SDK API 暴露面。
const schemaDir = join(REPO_ROOT, "industry-packs/foreign-trade/knowledge/extraction")

function checkSchema(path: string, expectedTitle: string, requiredProps: string[]) {
  const raw = JSON.parse(readFileSync(path, "utf-8"))
  assert(
    typeof raw.$schema === "string" && raw.$schema.includes("json-schema"),
    `${path}: 顶层 $schema 标记为 JSON Schema`,
  )
  assert(raw.title === expectedTitle, `${path}: title === ${expectedTitle}`)
  assert(
    Array.isArray(raw.required) && raw.required.length > 0,
    `${path}: required 数组非空`,
  )
  assert(
    raw.type === "object",
    `${path}: type === object`,
  )
  for (const prop of requiredProps) {
    assert(
      prop in raw.properties,
      `${path}: properties 包含 ${prop}`,
    )
  }
  assert(
    raw.required.length >= 5,
    `${path}: required 字段数 >= 5（当前 ${raw.required.length}）`,
  )
}

checkSchema(
  join(schemaDir, "company-schema.json"),
  "CompanyProfile",
  ["companyName", "officialWebsite", "products", "regions", "contacts", "socials", "latestSignals", "confidence", "sources", "extractedAt", "schemaVersion"],
)

checkSchema(
  join(schemaDir, "social-schema.json"),
  "SocialFootprint",
  ["companyName", "platforms", "socialSignals", "overallSentiment", "confidence", "sources", "extractedAt", "schemaVersion"],
)

console.log("\n✅ 全部装载验证通过")
