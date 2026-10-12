/**
 * UIRR 决策表物理守卫 —— PR 级交叉校验。
 *
 * 落地 AGENTS.md §12.7 / §12.8 / CLAUDE.md §16.7 / §16.9：
 * - R1：PR 改动敏感目录时，PR body 必须包含 UIRR 决策表标题
 * - R2：改动已知自研文件时，docs/upstream-decisions.md 必须同时被修改
 * - R3：新增自研候选文件时，docs/upstream-decisions.md 必须同时被修改
 * - R4：packages 主 index.ts 导出的每个值符号，必须有 @hermesclaw/ import 调用方（死代码守卫）
 * - R5：同名 export function 不能在 packages 与 apps/web 同时定义（并行实现守卫，含豁免清单）
 *
 * 用法：
 *   - CI（PR 场景）：UIRR_PR_BODY="$PR_BODY" pnpm uirr:check
 *   - 本地（staged）：pnpm uirr:check --staged
 *   - 本地（对比 main）：pnpm uirr:check
 *
 * 退出码：0 通过 / 1 失败
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { resolve, join, relative } from 'node:path'

const REPO_ROOT = resolve(__dirname, '..')
const DECISIONS_FILE = join(REPO_ROOT, 'docs', 'upstream-decisions.md')

// ─── 配置 ────────────────────────────────────────────────────────────

/** 敏感目录：改动这些目录触发 R1（PR body 必须含 UIRR 决策表） */
const SENSITIVE_PATTERNS = [
  /^packages\/[^/]+\/src\//,
  /^apps\/web\/src\/lib\/server\//,
  /^apps\/web\/src\/lib\/server\/adapters\//,
]

/** 自研候选文件特征：apps/web/src/lib/server/ 下的新 .ts 文件 */
const SELF_RESEARCH_CANDIDATE_PATTERN = /^apps\/web\/src\/lib\/server\/[^/]+\.ts$/

/** 测试文件排除 */
const TEST_FILE_PATTERN = /\.(test|spec)\.(ts|tsx)$|__tests__\//

// ─── R4/R5 配置（W2 补强，详见 upstream-decisions.md #012）─────────

/** R5 豁免清单：packages 与 apps/web 同名但允许的函数（W3 统一前临时豁免）*/
const R5_EXEMPTIONS = new Set<string>([
  'runDag',               // 合法双轨：kernel deps-array vs apps/web graph+hooks
  'startCanary',          // 合法双轨：kernel 返回 DecisionResult vs apps/web 返回 HarnessCanary
  'runHarnessEvaluation', // 合法双轨：kernel 纯评估原语 vs apps/web 编排层
  'rollbackHarnessProposal', // W2 新发现：kernel handler vs apps/web harness-rollback，待 W3 调查
  'getCriticalActionTypes', // W2 新发现：industry-pack-sdk registry vs apps/web check-automation-gate，待 W3 调查
  // v3.44.11-dev B/C 档硬化新增豁免（详见 upstream-decisions.md #014）：
  'shouldVersion',        // B/C 硬化：kernel 纯函数 vs apps/web memory-service 原始定义，待 W3 统一
  'deleteMemory',         // B/C 硬化：kernel CRUD 原语 vs apps/web memory-mutations HTTP 层包装，待 W3 统一
  // v3.44.11-dev R5 全量扫描新发现的预存在双轨（详见 upstream-decisions.md #014）：
  'listAgents',           // 预存在：kernel handler vs apps/web workspace.ts API 层，待 W3 调查
  'getBrainStats',        // 预存在：kernel handler vs apps/web brain.ts 统计聚合，待 W3 调查
  'cancelWorkflowRun',    // 预存在：kernel handler vs apps/web runtime-engine.ts 取消逻辑，待 W3 调查
  'createGatewayClient',  // 预存在：kernel gateway 工厂 vs apps/web gateway-client.ts 本地实现，待 W3 调查
])

/** R4 豁免清单：packages 导出但允许无 import 的符号（如 browser 端导出、SDK 公共 API）*/
const R4_EXEMPTIONS = new Set<string>([
  // 暂无豁免
])

/** 扫描时排除的目录名 */
const SCAN_EXCLUDE_DIRS = new Set(['node_modules', 'dist', '.next', '__tests__', '.turbo', 'coverage'])

/** 测试文件排除模式（R4/R5 扫描用）*/
const SCAN_EXCLUDE_FILES = /\.(test|spec)\.(ts|tsx)$/

/** R4 检查的核心两翼包（W0 已清理，应 0 违规）*/
const R4_CORE_PACKAGES = ['packages/hermes-kernel', 'packages/openclaw-adapter']

/** R5 扫描的所有 packages 目录 */
const R5_PACKAGE_DIRS = ['packages/hermes-kernel', 'packages/openclaw-adapter', 'packages/event-contracts', 'packages/hermes-runtime-pool', 'packages/industry-pack-sdk', 'packages/shared-types']

/** apps/web 代码目录 */
const APPS_WEB_DIR = 'apps/web/src'

// ─── 工具函数 ────────────────────────────────────────────────────────

function log(level: 'info' | 'warn' | 'error', msg: string): void {
  const prefix = level === 'error' ? '❌' : level === 'warn' ? '⚠️' : '✅'
  console.log(`${prefix} ${msg}`)
}

/** 执行 git 命令并返回输出 */
function git(args: string[]): string {
  const result = execSync(`git ${args.join(' ')}`, {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  return result.trim()
}

/** 获取改动文件列表 */
function getChangedFiles(mode: 'staged' | 'base'): string[] {
  try {
    if (mode === 'staged') {
      return git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
        .split('\n')
        .filter(Boolean)
    }
    // base 模式：对比 origin/main
    const base = process.env.UIRR_DIFF_BASE || 'origin/main'
    return git(['diff', `${base}...HEAD`, '--name-only', '--diff-filter=ACMR'])
      .split('\n')
      .filter(Boolean)
  } catch {
    // 本地无 origin/main 时回退到 staged
    if (mode === 'base') {
      return getChangedFiles('staged')
    }
    return []
  }
}

/** 解析 docs/upstream-decisions.md 索引表，提取已知自研文件路径 */
function parseKnownSelfResearchFiles(): Set<string> {
  if (!existsSync(DECISIONS_FILE)) {
    return new Set()
  }
  const content = readFileSync(DECISIONS_FILE, 'utf-8')
  const files = new Set<string>()

  // 匹配索引表行：| # | 日期 | 标题 | 自研文件 | ...
  const tableRowRegex = /^\|\s*\d+\s*\|.*?\|.*?\|(.*?)\|/gm
  let match: RegExpExecArray | null
  while ((match = tableRowRegex.exec(content)) !== null) {
    const fileField = match[1].trim()
    // 跳过空值和描述性文本
    if (!fileField || fileField === '—' || fileField === 'TBD') continue

    // 提取 .ts/.tsx 文件路径（含花括号展开模式，逗号在花括号内合法）
    const filePathRegex = /([-\w/.{},]+\.(?:ts|tsx))/g
    let fileMatch: RegExpExecArray | null
    while ((fileMatch = filePathRegex.exec(fileField)) !== null) {
      const filePath = fileMatch[1]

      // 处理 {a,b,c} 花括号展开
      const braceMatch = filePath.match(/^(.*)\{([^}]+)\}(.*)$/)
      if (braceMatch) {
        const [, prefix, options, suffix] = braceMatch
        const optionList = options.split(',').map((s) => s.trim())
        for (const opt of optionList) {
          const expanded = `${prefix}${opt}${suffix}`
          if (expanded.startsWith('apps/') || expanded.startsWith('packages/')) {
            files.add(expanded)
          }
        }
        continue
      }

      // 普通路径
      if (filePath.startsWith('apps/') || filePath.startsWith('packages/')) {
        files.add(filePath)
      } else if (!filePath.startsWith('/') && !filePath.includes(':')) {
        // 纯文件名（如 split-markdown-into-blocks.ts），按文件名匹配
        files.add(filePath)
      }
    }
  }
  return files
}

/** 判断文件是否在敏感目录 */
function isSensitiveFile(filePath: string): boolean {
  return SENSITIVE_PATTERNS.some((p) => p.test(filePath))
}

/** 判断是否为测试文件 */
function isTestFile(filePath: string): boolean {
  return TEST_FILE_PATTERN.test(filePath)
}

// ─── 校验规则 ────────────────────────────────────────────────────────

interface Violation {
  rule: string
  file: string
  message: string
  fix: string
}

/**
 * R1：PR 改动敏感目录时，PR body 必须包含 UIRR 决策表标题。
 * 仅在 PR 场景（UIRR_PR_BODY 环境变量存在）执行。
 */
function checkR1(changedFiles: string[], prBody: string | undefined): Violation[] {
  if (prBody === undefined) {
    // 非 PR 场景（本地 / 直接 push），跳过 R1
    return []
  }

  const sensitiveChanges = changedFiles.filter(
    (f) => isSensitiveFile(f) && !isTestFile(f),
  )

  if (sensitiveChanges.length === 0) {
    return []
  }

  // 校验 PR body 包含 UIRR 决策表
  const hasUIRRTable = /##\s*UIRR\s*决策表/.test(prBody)
  const hasL1Row = /L1\s*Industry\s*Pack|1\.\s*Industry\s*Pack/i.test(prBody)
  const hasSelfResearchRow = /L6\s*自研|6\.\s*自研实现|自研实现/.test(prBody)

  if (!hasUIRRTable || !hasL1Row || !hasSelfResearchRow) {
    return [{
      rule: 'R1',
      file: `${sensitiveChanges.length} 个敏感文件`,
      message: `PR 改动了 ${sensitiveChanges.length} 个敏感文件，但 PR body 缺少完整的 UIRR 决策表`,
      fix: `在 PR 描述中添加 UIRR 决策表（含 L1-L6 六行），参考 AGENTS.md §12.3 模板。改动文件示例：${sensitiveChanges.slice(0, 3).join(', ')}`,
    }]
  }
  return []
}

/**
 * R2：改动已知自研文件时，docs/upstream-decisions.md 必须同时被修改。
 */
function checkR2(changedFiles: string[], knownFiles: Set<string>): Violation[] {
  const violations: Violation[] = []
  const decisionsChanged = changedFiles.includes('docs/upstream-decisions.md')

  for (const file of changedFiles) {
    if (isTestFile(file)) continue

    // 检查是否是已知自研文件（支持文件名匹配）
    const isKnown = Array.from(knownFiles).some((known) => {
      // 精确路径匹配
      if (file === known) return true
      // 文件名匹配（处理索引表中仅列文件名的情况）
      const fileBasename = file.split('/').pop() || ''
      const knownBasename = known.split('/').pop() || ''
      return fileBasename === knownBasename && knownBasename.endsWith('.ts')
    })

    if (isKnown && !decisionsChanged) {
      violations.push({
        rule: 'R2',
        file,
        message: `改动了已知自研文件 ${file}，但 docs/upstream-decisions.md 未在本次 PR 中修改`,
        fix: `在 docs/upstream-decisions.md 追加决策记录（或确认本次改动属于既有决策的延续，在 PR body 中说明决策编号）`,
      })
    }
  }
  return violations
}

/**
 * R3：新增自研候选文件时，docs/upstream-decisions.md 必须同时被修改。
 */
function checkR3(changedFiles: string[], knownFiles: Set<string>, diffMode: 'staged' | 'base'): Violation[] {
  const violations: Violation[] = []
  const decisionsChanged = changedFiles.includes('docs/upstream-decisions.md')

  // 获取新增文件列表（A 状态），与 changedFiles 使用相同的 diff 模式
  let addedFiles: string[]
  try {
    if (diffMode === 'staged') {
      addedFiles = git(['diff', '--cached', '--name-only', '--diff-filter=A'])
        .split('\n')
        .filter(Boolean)
    } else {
      const base = process.env.UIRR_DIFF_BASE || 'origin/main'
      addedFiles = git(['diff', `${base}...HEAD`, '--name-only', '--diff-filter=A'])
        .split('\n')
        .filter(Boolean)
    }
  } catch {
    addedFiles = []
  }

  for (const file of addedFiles) {
    if (isTestFile(file)) continue
    if (!SELF_RESEARCH_CANDIDATE_PATTERN.test(file)) continue

    // 检查是否已在已知自研文件列表中
    const fileBasename = file.split('/').pop() || ''
    const isAlreadyKnown = Array.from(knownFiles).some(
      (k) => k.split('/').pop() === fileBasename,
    )
    if (isAlreadyKnown) continue // R2 已覆盖

    if (!decisionsChanged) {
      violations.push({
        rule: 'R3',
        file,
        message: `新增自研候选文件 ${file}，但 docs/upstream-decisions.md 未在本次 PR 中修改`,
        fix: `在 docs/upstream-decisions.md 索引表追加新决策记录，或证明该文件复用了上游接口（在 PR body UIRR 决策表中说明）`,
      })
    }
  }
  return violations
}

// ─── R4/R5 辅助函数（W2 补强）────────────────────────────────────────

/** 递归列出目录下所有 .ts 文件（排除测试/构建产物/node_modules） */
function listTsFiles(dir: string): string[] {
  const results: string[] = []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return results
  }
  for (const entry of entries) {
    if (SCAN_EXCLUDE_DIRS.has(entry)) continue
    const fullPath = join(dir, entry)
    let stat
    try {
      stat = statSync(fullPath)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      results.push(...listTsFiles(fullPath))
    } else if (entry.endsWith('.ts') && !SCAN_EXCLUDE_FILES.test(entry)) {
      results.push(fullPath)
    }
  }
  return results
}

/** 解析文件中的所有值导出符号名（排除 type/interface export） */
function parseValueExports(filePath: string): string[] {
  const content = readFileSync(filePath, 'utf-8')
  const symbols: string[] = []

  // 1. export function foo / export async function foo
  const funcRegex = /export\s+(?:async\s+)?function\s+(\w+)/g
  let match: RegExpExecArray | null
  while ((match = funcRegex.exec(content)) !== null) {
    symbols.push(match[1])
  }

  // 2. export const/let/var foo =
  const constRegex = /export\s+(?:const|let|var)\s+(\w+)/g
  while ((match = constRegex.exec(content)) !== null) {
    symbols.push(match[1])
  }

  // 3. export { a, b, c } (re-export，排除 export type { ... })
  // 匹配 export { ... } 但不匹配 export type { ... }
  const braceRegex = /^export\s+(?!type\b|interface\b)\{([^}]+)\}(?:\s*from\s+['"][^'"]+['"])?/gm
  while ((match = braceRegex.exec(content)) !== null) {
    const names = match[1].split(',').map((s) => s.trim()).filter(Boolean)
    for (const name of names) {
      // "foo as bar" → 导出名是 bar
      const aliasMatch = name.match(/^(?:type\s+)?(\w+)(?:\s+as\s+(\w+))?$/)
      if (aliasMatch) {
        // 跳过 "type foo" 语法（export { type foo }）
        if (name.startsWith('type ')) continue
        symbols.push(aliasMatch[2] || aliasMatch[1])
      }
    }
  }

  return symbols
}

/** 解析文件中的所有 export function/async function 名称（R5 用） */
function parseExportedFunctions(filePath: string): string[] {
  const content = readFileSync(filePath, 'utf-8')
  const symbols: string[] = []
  const funcRegex = /export\s+(?:async\s+)?function\s+(\w+)/g
  let match: RegExpExecArray | null
  while ((match = funcRegex.exec(content)) !== null) {
    symbols.push(match[1])
  }
  return symbols
}

/** 收集目录中所有文件的 @hermesclaw/ import 符号名 */
function collectHermesclawImports(dirs: string[]): Set<string> {
  const imported = new Set<string>()
  for (const dir of dirs) {
    const absDir = join(REPO_ROOT, dir)
    const files = listTsFiles(absDir)
    for (const file of files) {
      const content = readFileSync(file, 'utf-8')

      // import { a, b as c } from '@hermesclaw/...'  (排除 import type)
      const braceImportRegex = /import\s+(?!type\b)\{([^}]+)\}\s*from\s*['"]@hermesclaw\/[^'"]+['"]/g
      let match: RegExpExecArray | null
      while ((match = braceImportRegex.exec(content)) !== null) {
        const names = match[1].split(',').map((s) => s.trim())
        for (const name of names) {
          // "type foo" → 跳过（import { type foo }）
          if (name.startsWith('type ')) continue
          // "foo as bar" → 导入名是 foo
          const aliasMatch = name.match(/^(\w+)/)
          if (aliasMatch) imported.add(aliasMatch[1])
        }
      }

      // default import: import foo from '@hermesclaw/...'
      const defaultRegex = /import\s+(\w+)\s+from\s*['"]@hermesclaw\/[^'"]+['"]/g
      while ((match = defaultRegex.exec(content)) !== null) {
        imported.add(match[1])
      }

      // namespace import: import * as foo from '@hermesclaw/...'
      const nsRegex = /import\s+\*\s+as\s+(\w+)\s+from\s*['"]@hermesclaw\/[^'"]+['"]/g
      while ((match = nsRegex.exec(content)) !== null) {
        imported.add(match[1])
      }
    }
  }
  return imported
}

// ─── R4/R5 校验规则 ──────────────────────────────────────────────────

/**
 * R4：死代码守卫（增量模式）。
 * packages 主 index.ts 中**新增**的值导出符号，必须在 apps/web 或其他 packages 中至少有 1 个 @hermesclaw/ import。
 * 新增导出无 import → 违规。
 * 现有死代码（历史遗留）不触发，后续在 W4 死代码清理中逐步处理。
 */
function checkR4(changedFiles: string[], diffMode: 'staged' | 'base'): Violation[] {
  const violations: Violation[] = []

  // 1. 获取改动的 index.ts 文件（仅核心两翼包）
  const changedIndexFiles = changedFiles.filter(
    (f) => R4_CORE_PACKAGES.some((pkg) => f.startsWith(pkg + '/src/index.ts')) ||
          /^packages\/[^/]+\/src\/index\.ts$/.test(f),
  )
  if (changedIndexFiles.length === 0) return violations

  // 2. 收集所有 import 符号
  const allImported = collectHermesclawImports([APPS_WEB_DIR, ...R5_PACKAGE_DIRS])

  // 3. 对每个改动的 index.ts，获取新增行中的 export 符号
  for (const indexFile of changedIndexFiles) {
    const addedLines = getAddedLines(indexFile, diffMode)
    const newExports = extractExportsFromLines(addedLines)

    for (const symbol of newExports) {
      if (R4_EXEMPTIONS.has(symbol)) continue
      if (!allImported.has(symbol)) {
        violations.push({
          rule: 'R4',
          file: `${indexFile} → ${symbol}`,
          message: `新增导出符号 "${symbol}" 无任何 @hermesclaw/ import 调用方（新增死代码）`,
          fix: `删除该 export，或在 apps/web/packages 中 import 使用它；若属公共 API 需保留，加入 R4_EXEMPTIONS 豁免清单`,
        })
      }
    }
  }
  return violations
}

/** 获取 git diff 中新增的行（+ 号行，排除 +++ 头） */
function getAddedLines(file: string, diffMode: 'staged' | 'base'): string[] {
  try {
    const cmd = diffMode === 'staged'
      ? ['diff', '--cached', '--', file]
      : ['diff', `${process.env.UIRR_DIFF_BASE || 'origin/main'}...HEAD`, '--', file]
    const diff = git(cmd)
    return diff
      .split('\n')
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
      .map((l) => l.substring(1))
  } catch {
    return []
  }
}

/** 从代码行中提取 export 符号名 */
function extractExportsFromLines(lines: string[]): string[] {
  const symbols: string[] = []
  for (const line of lines) {
    // export function foo / export async function foo
    let match = line.match(/export\s+(?:async\s+)?function\s+(\w+)/)
    if (match) { symbols.push(match[1]); continue }

    // export const/let/var foo =
    match = line.match(/export\s+(?:const|let|var)\s+(\w+)/)
    if (match) { symbols.push(match[1]); continue }

    // export { foo, bar } (单行，跨行 export { } 不检测)
    match = line.match(/^export\s+(?!type\b|interface\b)\{([^}]+)\}/)
    if (match) {
      const names = match[1].split(',').map((s) => s.trim()).filter(Boolean)
      for (const name of names) {
        if (name.startsWith('type ')) continue
        const aliasMatch = name.match(/^(\w+)(?:\s+as\s+(\w+))?$/)
        if (aliasMatch) symbols.push(aliasMatch[2] || aliasMatch[1])
      }
    }
  }
  return symbols
}

/**
 * R5：并行实现守卫。
 * 同名 export function 不能在 packages 与 apps/web 同时定义（除非在 R5_EXEMPTIONS 豁免清单中）。
 */
function checkR5(): Violation[] {
  const violations: Violation[] = []

  // 1. 收集 packages 中所有 export function（symbol → [files]）
  const packageFunctions = new Map<string, string[]>()
  for (const pkgDir of R5_PACKAGE_DIRS) {
    const srcDir = join(REPO_ROOT, pkgDir, 'src')
    const files = listTsFiles(srcDir)
    for (const file of files) {
      const funcs = parseExportedFunctions(file)
      for (const func of funcs) {
        const existing = packageFunctions.get(func) ?? []
        existing.push(relative(REPO_ROOT, file))
        packageFunctions.set(func, existing)
      }
    }
  }

  // 2. 收集 apps/web 中所有 export function
  const webFunctions = new Map<string, string[]>()
  const webFiles = listTsFiles(join(REPO_ROOT, APPS_WEB_DIR))
  for (const file of webFiles) {
    const funcs = parseExportedFunctions(file)
    for (const func of funcs) {
      const existing = webFunctions.get(func) ?? []
      existing.push(relative(REPO_ROOT, file))
      webFunctions.set(func, existing)
    }
  }

  // 3. 找同名（packages 有 + apps/web 也有）
  for (const [symbol, pkgFiles] of packageFunctions) {
    if (R5_EXEMPTIONS.has(symbol)) continue
    const webFiles = webFunctions.get(symbol)
    if (webFiles) {
      violations.push({
        rule: 'R5',
        file: symbol,
        message: `函数 "${symbol}" 在 packages（${pkgFiles.join(', ')}）和 apps/web（${webFiles.join(', ')}）同时定义（并行实现）`,
        fix: `统一到 kernel 或 apps/web 其中一处；若属合法双轨，在 R5_EXEMPTIONS 添加豁免并在 docs/upstream-decisions.md 记录决策`,
      })
    }
  }
  return violations
}

// ─── 主流程 ──────────────────────────────────────────────────────────

function main(): void {
  console.log('═══════════════════════════════════════════════════════════')
  console.log('  UIRR 物理守卫 — R1/R2/R3 diff 校验 + R4 增量 + R5 全量扫描')
  console.log('═══════════════════════════════════════════════════════════\n')

  const violations: Violation[] = []

  // ── 通用 git diff 准备（R1/R2/R3/R4 共用）──
  const diffMode = process.argv.includes('--staged') ? 'staged' : 'base'
  const changedFiles = getChangedFiles(diffMode)
  log('info', `检测到 ${changedFiles.length} 个改动文件（模式: ${diffMode}）`)

  const knownFiles = parseKnownSelfResearchFiles()
  log('info', `已解析 ${knownFiles.size} 个已知自研文件路径`)

  // ── R4 死代码守卫（增量：仅检查 index.ts 新增 export）──
  log('info', '扫描 R4 死代码守卫（增量模式）...')
  const r4Violations = checkR4(changedFiles, diffMode)
  violations.push(...r4Violations)
  log(r4Violations.length === 0 ? 'info' : 'error', `R4: ${r4Violations.length} 个死代码违规`)

  // ── R5 并行实现守卫（全量扫描，不依赖 git diff）──
  log('info', '扫描 R5 并行实现守卫（全量）...')
  const r5Violations = checkR5()
  violations.push(...r5Violations)
  log(r5Violations.length === 0 ? 'info' : 'error', `R5: ${r5Violations.length} 个并行实现违规`)

  // ── R1/R2/R3 diff 校验（依赖 git diff，无改动时跳过）──
  if (changedFiles.length > 0) {
    const prBody = process.env.UIRR_PR_BODY
    violations.push(
      ...checkR1(changedFiles, prBody),
      ...checkR2(changedFiles, knownFiles),
      ...checkR3(changedFiles, knownFiles, diffMode),
    )
  } else {
    log('info', '无改动文件，跳过 R1/R2/R3 diff 校验')
  }

  // ── 输出结果 ──
  console.log('')
  if (violations.length === 0) {
    log('info', 'UIRR 物理守卫校验通过，0 违规')
    process.exit(0)
  }

  log('error', `发现 ${violations.length} 个 UIRR 违规：\n`)
  for (const v of violations) {
    console.log(`  [${v.rule}] ${v.file}`)
    console.log(`    问题：${v.message}`)
    console.log(`    修复：${v.fix}\n`)
  }
  console.log('参考文档：')
  console.log('  - AGENTS.md §12 UIRR 制度')
  console.log('  - CLAUDE.md §16 UIRR 制度')
  console.log('  - docs/upstream-decisions.md 决策记录\n')
  process.exit(1)
}

main()
