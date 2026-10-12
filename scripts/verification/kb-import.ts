/**
 * KB 正式导入脚本：本地文档目录 → POST /api/knowledge/assets（走完整 ingest 管线）
 *
 * 为什么必须走 API 而非直接插 DB：
 *   1. ingest 管线才会 chunkText() 切块（derivatives 是检索的基本单元，无 chunks = 永不 grounded）
 *   2. API 直接写入运行中 Next.js 进程的内存 store + 异步落库，导入立即生效
 *      （独立脚本进程插 DB 不会刷新服务进程内存，需重启）
 *   3. 走 RBAC + AuditLog，导入行为可审计
 *
 * 用法：
 *   pnpm exec tsx --tsconfig tsconfig.scripts.json scripts/verification/kb-import.ts \
 *     --dir=<文档目录> [--base-url=http://localhost:3000] [--cookie=<session-cookie>] [--domain=general]
 *
 * 鉴权（二选一）：
 *   - 开发环境：dev server 以 DEV_BYPASS_AUTH=true 启动时，脚本带 x-workspace-id header 直通（OWNER）
 *   - 生产/正常登录态：从浏览器 DevTools 复制 Cookie 请求头，经 --cookie 传入
 *
 * 文件约定：
 *   - 支持 .md / .txt（递归不展开，只读顶层；文件名作为资产 title，如 "Q4营收目标.md"）
 *   - businessDomain 由 --domain 统一指定（默认 general）
 */
import * as fs from "node:fs"
import * as path from "node:path"

// ── 参数解析 ──

const args = process.argv.slice(2)
function getArg(key: string): string | undefined {
  for (const a of args) {
    if (a.startsWith(`--${key}=`)) return a.slice(key.length + 3)
  }
  return undefined
}

const DIR = getArg("dir")
const FILE = getArg("file")
const BASE_URL = getArg("base-url") ?? "http://localhost:3000"
const COOKIE = getArg("cookie") ?? process.env.KB_IMPORT_COOKIE ?? ""
const WORKSPACE_ID = getArg("workspace-id") ?? process.env.KB_IMPORT_WORKSPACE_ID ?? ""
const DOMAIN = getArg("domain") ?? "general"

if (!DIR && !FILE) {
  console.error("用法: kb-import.ts --dir=<文档目录> | --file=<单个文件> [--base-url=...] [--cookie=...] [--workspace-id=...] [--domain=...]")
  process.exit(1)
}

if (DIR && (!fs.existsSync(DIR) || !fs.statSync(DIR).isDirectory())) {
  console.error(`✗ 目录不存在: ${DIR}`)
  process.exit(1)
}

if (FILE && (!fs.existsSync(FILE) || !fs.statSync(FILE).isFile())) {
  console.error(`✗ 文件不存在: ${FILE}`)
  process.exit(1)
}

if (!COOKIE && !WORKSPACE_ID) {
  console.error("✗ 需要鉴权：--cookie=<浏览器复制的 Cookie> 或 --workspace-id=<id>（仅 DEV_BYPASS_AUTH=true 的 dev server）")
  process.exit(1)
}

// ── 主流程 ──

interface ImportResult {
  file: string
  ok: boolean
  assetId?: string
  status?: string
  error?: string
}

async function ingestOne(filePath: string): Promise<ImportResult> {
  const fileName = path.basename(filePath)
  const ext = path.extname(fileName).toLowerCase()
  if (ext !== ".md" && ext !== ".txt") {
    return { file: fileName, ok: false, error: "跳过（仅支持 .md/.txt）" }
  }

  const title = fileName.replace(/\.(md|txt)$/i, "")
  const content = fs.readFileSync(filePath, "utf-8")
  if (!content.trim()) {
    return { file: fileName, ok: false, error: "跳过（空文件）" }
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (COOKIE) headers["Cookie"] = COOKIE
  if (WORKSPACE_ID) headers["x-workspace-id"] = WORKSPACE_ID

  try {
    const res = await fetch(`${BASE_URL}/api/knowledge/assets`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        title,
        content,
        kind: "document",
        businessDomain: DOMAIN,
        mimeType: ext === ".md" ? "text/markdown" : "text/plain",
        sensitivity: "internal",
      }),
    })

    const body = (await res.json().catch(() => ({}))) as {
      success?: boolean
      data?: { assetId?: string; status?: string }
      error?: string
    }

    if (res.ok && body.success && body.data?.assetId) {
      return { file: fileName, ok: true, assetId: body.data.assetId, status: body.data.status }
    }
    return {
      file: fileName,
      ok: false,
      error: `HTTP ${res.status}: ${body.error ?? "未知错误"}`,
    }
  } catch (err) {
    return { file: fileName, ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

async function main() {
  const files = DIR
    ? fs
        .readdirSync(DIR)
        .map((f) => path.join(DIR, f))
        .filter((f) => fs.statSync(f).isFile())
        .sort()
    : [FILE as string]

  console.log("═══ KB 正式导入 ═══")
  console.log(`来源: ${DIR ?? FILE}`)
  console.log(`目标: ${BASE_URL}（鉴权: ${COOKIE ? "session cookie" : `dev bypass header → ${WORKSPACE_ID}`}）`)
  console.log(`文件: ${files.length} 个，businessDomain=${DOMAIN}`)
  console.log("")

  const results: ImportResult[] = []
  for (const f of files) {
    const r = await ingestOne(f)
    results.push(r)
    const icon = r.ok ? "✓" : "✗"
    const extra = r.ok ? ` → ${r.assetId} (${r.status})` : ` → ${r.error}`
    console.log(`  ${icon} ${r.file}${extra}`)
  }

  const okCount = results.filter((r) => r.ok).length
  console.log("")
  console.log(`完成: ${okCount}/${results.length} 成功`)

  if (okCount === 0 && results.length > 0) {
    console.log("提示: 若 401/403，检查 --cookie 是否有效或 dev server 是否以 DEV_BYPASS_AUTH=true 启动")
    process.exit(1)
  }
}

main().catch((err) => {
  console.error("导入脚本异常:", err)
  process.exit(1)
})