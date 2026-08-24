/**
 * RT-501/502/503 行业无关性检查（CI 治理）
 *
 * 背景：底座 4 包（hermes-kernel / industry-pack-sdk / openclaw-adapter /
 * event-contracts）必须行业无关，为 AI Agent OS 底座剥离扫清障碍
 * （docs/phase-1-5-coupling-fix-plan.md、docs/pack-runtime-context-design.md §6.6）。
 *
 * 本脚本执行三类红线检查：
 *   - RT-501 关键词扫描：底座包源码中的行业耦合关键词（foreign-trade / trade.* / inquiry）
 *     · 非豁免文件命中 → CI 失败（禁止新增行业耦合）
 *     · 豁免文件命中 → 仅统计展示（C 类存量债挂账 Phase 5，见豁免清单）
 *     · 豁免清单中的路径不存在 → CI 失败（防止死豁免掩盖回归）
 *   - RT-502 Registry 签名检查：pack-runtime-context.ts 的 Registry 方法签名
 *     不得含行业特定参数名（industry、trade、inquiry、foreign 词根）
 *   - RT-503 effect 枚举检查：PackRuntimeEffectTypeSchema 的枚举值必须为
 *     通用操作（register- 前缀 kebab-case，不含行业特定值）
 *
 * 口径与 docs/phase-1-5-coupling-fix-plan.md §9.1 一致：
 *   只扫 *.ts，排除 __tests__ 目录；行业语义允许存在于应用层（apps/*）与行业包（industry-packs/*）。
 *
 * 用法：
 *   node scripts/industry-agnostic-check.mjs
 */
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { resolve, dirname, join, relative, sep } from "node:path"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const EXEMPTIONS_FILE = resolve(ROOT, "scripts/industry-agnostic-exemptions.txt")

/** 底座伞包（RT-501 检查范围，行业无关性红线约束的包；Phase 5 后收敛为单一 @orrix/agent-os） */
const SCAN_DIRS = [
  "packages/agent-os/src",
]

/** 行业耦合关键词（外贸行业语义） */
const PATTERN = /foreign-trade|trade\.|inquiry/

/** 规范化为仓库相对正斜杠路径 */
function toRepoPath(absPath) {
  return relative(ROOT, absPath).split(sep).join("/")
}

/** 递归收集 .ts 文件，跳过 __tests__ 目录 */
function collectTsFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir)) {
    if (entry === "__tests__") continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...collectTsFiles(full))
    } else if (entry.endsWith(".ts")) {
      out.push(full)
    }
  }
  return out
}

// ── 1. 读取豁免清单（不存在 → 视为空清单，即 Phase 5 终态） ──
const exemptions = new Set()
if (existsSync(EXEMPTIONS_FILE)) {
  for (const line of readFileSync(EXEMPTIONS_FILE, "utf8").split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith("#")) continue
    exemptions.add(t)
  }
} else {
  console.log("ℹ️ 未发现豁免清单（scripts/industry-agnostic-exemptions.txt），按零豁免执行")
}

// ── 2. 校验豁免路径真实存在（防止死豁免：迁移后文件已删但豁免行残留） ──
const deadExemptions = [...exemptions].filter((p) => !existsSync(join(ROOT, p)))

// ── 3. 扫描底座包 ──
const violations = []
let exemptHits = 0
let scannedFiles = 0

for (const dir of SCAN_DIRS) {
  const absDir = join(ROOT, dir)
  if (!existsSync(absDir)) continue
  for (const file of collectTsFiles(absDir)) {
    scannedFiles++
    const repoPath = toRepoPath(file)
    const lines = readFileSync(file, "utf8").split(/\r?\n/)
    lines.forEach((line, i) => {
      if (!PATTERN.test(line)) return
      if (exemptions.has(repoPath)) {
        exemptHits++
      } else {
        violations.push({ file: repoPath, line: i + 1, content: line.trim() })
      }
    })
  }
}

// ── 4. 输出结果 ──
if (deadExemptions.length > 0) {
  console.error("❌ 豁免清单存在无效路径（对应迁移已完成或文件被移动，请删除对应豁免行）：")
  for (const p of deadExemptions) console.error(`  ${p}`)
  process.exit(1)
}

// ── 5. RT-502：Registry 接口签名检查（pack-runtime-context.ts） ──
// 设计文档 §6.6：Registry 接口方法签名不得含行业特定参数。
// 提取 interface 方法签名与对象字面量方法实现的参数名，逐一校验行业词根。
const INDUSTRY_PARAM = /\b\w*(industry|trade|inquiry|foreign)\w*\b/i
const runtimeContextFile = join(ROOT, "packages/agent-os/src/kernel/pack-runtime-context.ts")
const signatureViolations = []

if (existsSync(runtimeContextFile)) {
  const src = readFileSync(runtimeContextFile, "utf8")
  // 匹配方法签名：`methodName(params):` （interface 定义）或 `methodName(params) {`（实现）
  const methodRe = /(\w+)\s*\(([^)]*)\)\s*[:{]/g
  let m
  while ((m = methodRe.exec(src)) !== null) {
    const methodName = m[1]
    const params = m[2]
    if (!params.trim()) continue
    for (const rawParam of params.split(",")) {
      // 取冒号前的参数标识符（忽略类型注解与默认值）
      const paramName = rawParam.split(":")[0].trim().replace(/^\.\.\./, "")
      if (paramName && INDUSTRY_PARAM.test(paramName)) {
        signatureViolations.push(
          `packages/agent-os/src/kernel/pack-runtime-context.ts 方法 ${methodName}(...) 参数 "${paramName}" 含行业特定语义`,
        )
      }
    }
  }
} else {
  signatureViolations.push("RT-502 检查目标缺失：packages/agent-os/src/kernel/pack-runtime-context.ts 不存在")
}

// ── 6. RT-503：effect 类型枚举检查（pack-runtime-effect.ts） ──
// 设计文档 §6.6：effect 类型枚举必须为通用操作（register- 前缀 kebab-case），不含行业特定值。
const GENERIC_EFFECT_RE = /^register-[a-z][a-z-]*$/
const effectContractFile = join(ROOT, "packages/agent-os/src/event-contracts/pack-runtime-effect.ts")
const enumViolations = []

if (existsSync(effectContractFile)) {
  const src = readFileSync(effectContractFile, "utf8")
  const enumMatch = src.match(/PackRuntimeEffectTypeSchema\s*=\s*z\.enum\(\[([\s\S]*?)\]\)/)
  if (!enumMatch) {
    enumViolations.push("RT-503 检查失败：未找到 PackRuntimeEffectTypeSchema = z.enum([...]) 声明")
  } else {
    const values = [...enumMatch[1].matchAll(/["']([^"']+)["']/g)].map((v) => v[1])
    if (values.length === 0) {
      enumViolations.push("RT-503 检查失败：PackRuntimeEffectTypeSchema 枚举值为空")
    }
    for (const value of values) {
      if (!GENERIC_EFFECT_RE.test(value) || INDUSTRY_PARAM.test(value)) {
        enumViolations.push(
          `RT-503：effect 枚举值 "${value}" 不是通用操作（须为 register- 前缀 kebab-case 且不含行业语义）`,
        )
      }
    }
  }
} else {
  enumViolations.push("RT-503 检查目标缺失：packages/agent-os/src/event-contracts/pack-runtime-effect.ts 不存在")
}

if (violations.length > 0 || signatureViolations.length > 0 || enumViolations.length > 0) {
  if (violations.length > 0) {
    console.error(`❌ RT-501 行业无关性检查失败：${violations.length} 处行业耦合命中（非豁免文件）`)
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line}  ${v.content}`)
    }
    console.error("")
    console.error("底座包禁止硬编码行业语义。行业逻辑应下沉到行业包（industry-packs/）或上移到应用层（apps/）。")
    console.error("若确属 Phase 5 存量迁移项，须经架构评审后加入豁免清单（严禁静默扩列）。")
  }
  for (const v of signatureViolations) console.error(`❌ RT-502 ${v}`)
  for (const v of enumViolations) console.error(`❌ ${v}`)
  process.exit(1)
}

console.log(`✅ RT-501 行业无关性检查通过（扫描 ${scannedFiles} 个 .ts 文件，非豁免命中 0）`)
console.log("✅ RT-502 Registry 签名检查通过（pack-runtime-context.ts 方法签名无行业特定参数）")
console.log("✅ RT-503 effect 枚举检查通过（PackRuntimeEffectTypeSchema 枚举值均为通用操作）")
if (exemptHits > 0) {
  console.log(`ℹ️ C 类存量债：${exemptHits} 处命中位于豁免清单内（挂账 Phase 5，基线监控见豁免清单）`)
}
