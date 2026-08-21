/**
 * P0 度量基线 — 知识库（KB）资产盘点脚本
 *
 * 只读探测：统计各 workspace（tenantId）的知识资产量与状态分布，
 * 输出「active（已发布可检索）资产量」清单，并据此识别空库/低库 workspace。
 * 用于支撑接线分析 §11.3「质量上界管理」的 KB 门槛判定 —— 慢道价值 ∝ 私有事实覆盖率，
 * 空库/低库 workspace 走慢道是纯延迟成本，应在路由层短路回快道。
 *
 * 设计原则（对齐 scripts/perf/baseline.ts）：
 * 1. 零业务代码侵入：只读 prisma 查询，不修改任何业务文件。
 * 2. 可重复执行：输出 JSON 带时间戳，多次运行互不覆盖。
 * 3. 不伪造数字：无 DATABASE_URL 或查询失败时给出明确指引，不产出空报告。
 *
 * 使用：
 *   pnpm exec tsx --tsconfig tsconfig.scripts.json scripts/perf/kb-inventory.ts
 *   KB_THRESHOLD=10 pnpm exec tsx --tsconfig tsconfig.scripts.json scripts/perf/kb-inventory.ts
 *
 * 输出：
 *   标准输出（人类可读）
 *   docs/performance/kb-inventory-<ts>.json（机器可读）
 */
import { PrismaClient } from "@prisma/client"
import { mkdirSync, writeFileSync, existsSync } from "node:fs"
import { join, resolve } from "node:path"

const REPO_ROOT = resolve(__dirname, "..", "..")
const OUT_DIR = join(REPO_ROOT, "docs", "performance")
const THRESHOLD = Number(process.env.KB_THRESHOLD ?? "10")

const prisma = new PrismaClient()

interface TenantStat {
  total: number
  active: number
  byStatus: Record<string, number>
}

interface InventoryReport {
  generatedAt: string
  threshold: number
  tenants: Array<{
    tenantId: string
    total: number
    active: number
    byStatus: Record<string, number>
    flag: "ok" | "low" | "empty"
  }>
  lowOrEmptyWorkspaces: string[]
}

async function main() {
  // 按 tenantId + status 分组统计（只读）
  const groups = await prisma.knowledgeAsset.groupBy({
    by: ["tenantId", "status"],
    _count: { _all: true },
  })

  const byTenant = new Map<string, TenantStat>()
  for (const g of groups) {
    const t = byTenant.get(g.tenantId) ?? { total: 0, active: 0, byStatus: {} }
    t.byStatus[g.status] = g._count._all
    t.total += g._count._all
    if (g.status === "active") t.active = g._count._all
    byTenant.set(g.tenantId, t)
  }

  const tenants: InventoryReport["tenants"] = [...byTenant.entries()]
    .sort((a, b) => b[1].active - a[1].active)
    .map(([tenantId, v]) => ({
      tenantId,
      total: v.total,
      active: v.active,
      byStatus: v.byStatus,
      flag: v.active === 0 ? ("empty" as const) : v.active < THRESHOLD ? ("low" as const) : ("ok" as const),
    }))

  const report: InventoryReport = {
    generatedAt: new Date().toISOString(),
    threshold: THRESHOLD,
    tenants,
    lowOrEmptyWorkspaces: tenants.filter((t) => t.flag !== "ok").map((t) => t.tenantId),
  }

  // 人类可读输出
  console.log(`[kb-inventory] 知识库资产盘点（threshold: active < ${THRESHOLD}）`)
  console.log(`[kb-inventory] workspace 总数: ${tenants.length}`)
  console.log("")
  console.log("flag      tenantId                                      total  active  byStatus")
  console.log("--------  --------------------------------------------  -----  ------  --------")
  for (const t of tenants) {
    console.log(
      `${t.flag.padEnd(9)}  ${t.tenantId.padEnd(44)}  ${String(t.total).padStart(5)}  ${String(t.active).padStart(6)}  ${JSON.stringify(t.byStatus)}`,
    )
  }
  console.log("")
  console.log(`[kb-inventory] 空库/低库 workspace 共 ${report.lowOrEmptyWorkspaces.length} 个：`)
  for (const id of report.lowOrEmptyWorkspaces) console.log(`  - ${id}`)

  // 机器可读输出
  if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true })
  const ts = new Date().toISOString().replace(/[:.]/g, "-")
  const jsonPath = join(OUT_DIR, `kb-inventory-${ts}.json`)
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf-8")
  console.log(`\n[kb-inventory] 写入: ${jsonPath}`)
}

main()
  .catch((e) => {
    const msg = e instanceof Error ? e.message : String(e)
    console.error("[kb-inventory] 致命错误:", msg)
    console.error("[kb-inventory] 请确认 DATABASE_URL 已配置且指向包含 knowledge_assets 表的数据库。")
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())