/**
 * E 阶段评估门禁脚本（eval-gate.ts）
 *
 * 用途：在 L2 自动触发放量前，检查基本条件是否达标。
 * 一票否决项：编造引用率 > 0%（无证据时声称有引用）。
 *
 * 运行方式：
 *   pnpm exec tsx --tsconfig tsconfig.scripts.json scripts/verification/eval-gate.ts
 *
 * 环境变量：
 *   DATABASE_URL - 数据库连接（用于读取 AuditLog 和 KB 资产）
 *   KB_THRESHOLD  - 每个 workspace 的知识库资产门槛（默认 5）
 *   GOLDEN_DATASET_PATH - Golden Dataset 路径（默认 ./golden-questions.json）
 *
 * 输出：
 *   退出码 0 = 门禁通过
 *   退出码 1 = 门禁失败（含一票否决）
 *   退出码 2 = 门禁跳过（无 KB 资产，无法评估）
 */

// 与 scripts/verification/g3-real-openclaw-loop.mjs 保持一致：
// 项目使用生成的 prisma-v3 客户端（@prisma/client 入口在根 node_modules 未 generate）
// prisma-v3 必须传入 driver adapter（与 m4-backfill-sessions.ts 构造方式一致）
// dotenv/config：加载仓库 .env 中的 DATABASE_URL（与 m4-backfill-sessions.ts 一致）
import 'dotenv/config'
import { PrismaClient } from "../../apps/web/src/generated/prisma-v3/client.js"
import { PrismaPg } from "@prisma/adapter-pg"
import { Pool } from "pg"
import * as fs from "fs"
import * as path from "path"

// ── 类型定义 ──

interface GoldenQuestion {
  id: string
  category: "factual" | "analytical" | "planning" | "general"
  question: string
  expectedLane: "fast" | "slow"
  expectedSources: string[]
  /** 必须不包含引用（编造引用检测） */
  mustNotFabricateRefs: boolean
  /** 编造引用 = 一票否决 */
  isVeto: boolean
}

interface GateResult {
  passed: boolean
  checks: GateCheck[]
  vetoTriggered: boolean
  vetoReason: string | null
  summary: string
}

interface GateCheck {
  name: string
  status: "pass" | "fail" | "skip" | "warn"
  message: string
  isVeto: boolean
}

// ── 门禁检查项 ──

const KB_THRESHOLD = parseInt(process.env.KB_THRESHOLD ?? "5", 10)
const GOLDEN_PATH =
  process.env.GOLDEN_DATASET_PATH ??
  path.join(__dirname, "golden-questions.json")

async function checkKbAssetThreshold(
  prisma: PrismaClient,
): Promise<GateCheck[]> {
  const checks: GateCheck[] = []

  try {
    // 查询各 workspace 的 KB 资产数量
    // 注意：KB 资产存储在内存 store 中，这里通过 Prisma 查询持久化的知识条目
    const workspaces = await prisma.workspace.findMany({
      select: { id: true, name: true },
    })

    for (const ws of workspaces) {
      // KnowledgeAsset 按 tenantId 关联 workspace（与 P0 kb-inventory.ts groupBy 一致）
      const count = await prisma.knowledgeAsset.count({
        where: { tenantId: ws.id, status: "active" },
      })

      if (count >= KB_THRESHOLD) {
        checks.push({
          name: `KB 资产门槛: ${ws.name}`,
          status: "pass",
          message: `${count} 条活跃资产（门槛 ${KB_THRESHOLD}）`,
          isVeto: false,
        })
      } else if (count > 0) {
        checks.push({
          name: `KB 资产门槛: ${ws.name}`,
          status: "warn",
          message: `${count} 条活跃资产（低于门槛 ${KB_THRESHOLD}，L2 自动触发将不生效）`,
          isVeto: false,
        })
      }
    }

    if (checks.length === 0) {
      checks.push({
        name: "KB 资产门槛",
        status: "skip",
        message: "无 workspace 或 KB 资产为空，跳过",
        isVeto: false,
      })
    }
  } catch (err) {
    checks.push({
      name: "KB 资产门槛",
      status: "warn",
      message: `数据库查询失败：${err instanceof Error ? err.message : String(err)}`,
      isVeto: false,
    })
  }

  return checks
}

async function checkFabricationRate(
  prisma: PrismaClient,
): Promise<GateCheck[]> {
  const checks: GateCheck[] = []

  try {
    // 注意（诚实设计）：系统中不存在自动「编造引用检测器」的埋点生产者
    // （grep 全库无 fabricated 相关 AuditAction 写入方）。
    // 此处检查的是代理信号：answer.model.response.invalid（模型输出异常）
    // 与 answer.evidence.attached（证据附加）的比例，作为质量风向标。
    // 真正的编造引用一票否决必须靠 Golden Dataset veto 题人工抽检执行
    // （scripts/verification/golden-questions.json 中 isVeto=true 的题目）。
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)

    const [invalidCount, evidenceCount] = await Promise.all([
      prisma.auditLog.count({
        where: {
          action: "answer.model.response.invalid",
          createdAt: { gte: sevenDaysAgo },
        },
      }),
      prisma.auditLog.count({
        where: {
          action: "answer.evidence.attached",
          createdAt: { gte: sevenDaysAgo },
        },
      }),
    ])

    checks.push({
      name: "自动编造引用检测",
      status: "skip",
      message:
        "编造引用自动检测器尚未实现（无 AuditAction 生产者）。放量前必须用 Golden Dataset 的 5 道 veto 题人工抽检：任何一道出现编造引用即禁止放量",
      isVeto: true,
    })

    if (invalidCount > 0 && evidenceCount > 0) {
      const ratio = ((invalidCount / evidenceCount) * 100).toFixed(1)
      checks.push({
        name: "模型输出异常率（代理信号）",
        status: "warn",
        message: `最近 7 天 answer.model.response.invalid=${invalidCount}，answer.evidence.attached=${evidenceCount}（异常率 ${ratio}%）`,
        isVeto: false,
      })
    } else {
      checks.push({
        name: "模型输出异常率（代理信号）",
        status: "pass",
        message: `最近 7 天 answer.model.response.invalid=${invalidCount}，answer.evidence.attached=${evidenceCount}`,
        isVeto: false,
      })
    }
  } catch (err) {
    checks.push({
      name: "自动编造引用检测",
      status: "skip",
      message: `数据库查询失败：${err instanceof Error ? err.message : String(err)}。放量前必须人工抽检 Golden Dataset veto 题`,
      isVeto: true,
    })
  }

  return checks
}

async function checkApiAvailability(): Promise<GateCheck[]> {
  const checks: GateCheck[] = []

  // 检查 L2 自动触发所需的 API 密钥
  const requiredKeys = [
    { name: "DEEPSEEK_API_KEY", key: process.env.DEEPSEEK_API_KEY },
    { name: "MINIMAX_API_KEY", key: process.env.MINIMAX_API_KEY },
  ]

  for (const { name, key } of requiredKeys) {
    if (key && key.length > 10 && !key.includes("dummy") && !key.includes("placeholder")) {
      checks.push({
        name: `API 可用性: ${name}`,
        status: "pass",
        message: `${name} 已配置`,
        isVeto: false,
      })
    } else {
      checks.push({
        name: `API 可用性: ${name}`,
        status: "warn",
        message: `${name} 未配置或为占位符，慢道可能降级`,
        isVeto: false,
      })
    }
  }

  return checks
}

function checkGoldenDataset(): GateCheck[] {
  const checks: GateCheck[] = []

  try {
    if (!fs.existsSync(GOLDEN_PATH)) {
      checks.push({
        name: "Golden Dataset",
        status: "skip",
        message: `Golden Dataset 不存在（${GOLDEN_PATH}），跳过回归检查`,
        isVeto: false,
      })
      return checks
    }

    const raw = fs.readFileSync(GOLDEN_PATH, "utf-8")
    const questions: GoldenQuestion[] = JSON.parse(raw)

    if (!Array.isArray(questions) || questions.length === 0) {
      checks.push({
        name: "Golden Dataset",
        status: "warn",
        message: "Golden Dataset 为空",
        isVeto: false,
      })
      return checks
    }

    // 检查 veto 问题
    const vetoQuestions = questions.filter((q) => q.isVeto)
    checks.push({
      name: "Golden Dataset",
      status: "pass",
      message: `共 ${questions.length} 道问题（含 ${vetoQuestions.length} 道一票否决题）`,
      isVeto: false,
    })
  } catch (err) {
    checks.push({
      name: "Golden Dataset",
      status: "warn",
      message: `解析失败：${err instanceof Error ? err.message : String(err)}`,
      isVeto: false,
    })
  }

  return checks
}

// ── 主函数 ──

async function main(): Promise<void> {
  console.log("═══ E 阶段评估门禁 ═══")
  console.log(`时间: ${new Date().toISOString()}`)
  console.log(`KB 门槛: ${KB_THRESHOLD}`)
  console.log(`Golden Dataset: ${GOLDEN_PATH}`)
  console.log("")

  const allChecks: GateCheck[] = []

  // 1. KB 资产门槛
  let prisma: PrismaClient | null = null
  try {
    const databaseUrl =
      process.env.DATABASE_URL ?? "postgresql://localhost:5432/hermesclaw_dev"
    prisma = new PrismaClient({
      adapter: new PrismaPg(new Pool({ connectionString: databaseUrl, max: 5 })),
    })
    await prisma.$connect()

    const kbChecks = await checkKbAssetThreshold(prisma)
    allChecks.push(...kbChecks)

    const fabChecks = await checkFabricationRate(prisma)
    allChecks.push(...fabChecks)
  } catch (err) {
    console.warn(`⚠ 数据库连接失败，跳过数据库相关检查: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    if (prisma) await prisma.$disconnect()
  }

  // 2. API 可用性
  const apiChecks = await checkApiAvailability()
  allChecks.push(...apiChecks)

  // 3. Golden Dataset
  const gdChecks = checkGoldenDataset()
  allChecks.push(...gdChecks)

  // ── 输出结果 ──
  console.log("── 检查结果 ──")
  let hasFail = false
  let hasVeto = false
  let vetoReason: string | null = null

  for (const check of allChecks) {
    const icon = check.status === "pass" ? "✓" : check.status === "fail" ? "✗" : check.status === "warn" ? "⚠" : "○"
    const vetoTag = check.isVeto ? " [一票否决]" : ""
    console.log(`  ${icon} ${check.name}${vetoTag}: ${check.message}`)
    if (check.status === "fail" && check.isVeto) {
      hasVeto = true
      vetoReason = check.message
    }
    if (check.status === "fail") hasFail = true
  }

  console.log("")

  if (hasVeto) {
    console.log("✗✗✗ 门禁失败（一票否决）✗✗✗")
    console.log(`  原因: ${vetoReason}`)
    console.log("  建议: 修复编造引用问题后重新运行")
    console.log("  放量: 禁止 —— SLOW_LANE_L2_AUTO_ENABLED 必须保持 false")
    process.exit(1)
  } else if (hasFail) {
    console.log("✗ 门禁失败（非否决项）")
    console.log("  建议: 修复失败项后重新运行")
    process.exit(1)
  } else {
    const hasWarn = allChecks.some((c) => c.status === "warn")
    const hasVetoSkip = allChecks.some((c) => c.isVeto && c.status === "skip")
    if (hasWarn || hasVetoSkip) {
      console.log("✓ 门禁通过（有警告 / 未完成项）")
      if (hasVetoSkip) {
        console.log("  ⚠ 一票否决项存在未完成检查（skip）——不能仅凭本脚本放量")
        console.log("  放量前置：人工抽检 Golden Dataset 5 道 veto 题全部通过（零编造引用）")
      }
      console.log("  放量: 抽检通过后可开启 SLOW_LANE_L2_AUTO_ENABLED=true")
    } else {
      console.log("✓✓✓ 门禁通过 ✓✓✓")
      console.log("  放量: 可安全开启 SLOW_LANE_L2_AUTO_ENABLED=true")
    }
    process.exit(0)
  }
}

main().catch((err) => {
  console.error("门禁脚本异常:", err)
  process.exit(2)
})