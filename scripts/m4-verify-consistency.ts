/**
 * M4 Session 一致性校验脚本
 *
 * ## 用途
 *
 * 回填完成后，比对新三表数据与旧 store 数据的记录数量和关键字段是否一致。
 * 输出校验报告，明确标注"完全一致 / 数量不一致 / 字段不一致"三类结果。
 *
 * ## 用法
 *
 * ```bash
 * # 全量校验
 * tsx scripts/m4-verify-consistency.ts [--workspaceId=xxx]
 *
 * # 仅校验特定表
 * tsx scripts/m4-verify-consistency.ts --table=cognitive
 * ```
 *
 * ## 校验维度
 *
 * - 记录数量比对：新表 recordCount == 旧表 recordCount
 * - 关键字段比对：对每条记录的新/旧字段做抽样比对
 * - 关联完整性：WorkflowSession 的 cognitiveSessionId 和 deliverySessionIds 关联是否有效
 */

import { PrismaClient } from "../apps/web/src/generated/prisma-v2"

// ============================================================
// 参数解析
// ============================================================

const args = process.argv.slice(2)

function getArg(key: string): string | undefined {
  for (const a of args) {
    if (a.startsWith(`--${key}=`)) return a.slice(key.length + 3)
  }
  return undefined
}

const WORKSPACE_ID = getArg("workspaceId")
const TABLE_FILTER = getArg("table") // "cognitive" | "delivery" | "workflow" | undefined (all)

// ============================================================
// 类型
// ============================================================

interface MatchResult {
  field: string
  match: boolean
  oldValue: string
  newValue: string
}

interface ConsistencyCheck {
  table: string
  category: "完全一致" | "数量不一致" | "字段不一致" | "关联断裂"
  details: string[]
  sampleMismatches: MatchResult[]
  recordCountOld: number
  recordCountNew: number
}

// ============================================================
// 主函数
// ============================================================

async function main() {
  console.log("╔════════════════════════════════════════════════════════╗")
  console.log("║  M4 Session 一致性校验脚本                             ║")
  console.log("║  docs/m0-session-migration-plan.md Phase 3            ║")
  console.log("╚════════════════════════════════════════════════════════╝")
  console.log()

  const prisma = new PrismaClient()
  const report: ConsistencyCheck[] = []

  try {
    const workspaceFilter = WORKSPACE_ID ? { workspaceId: WORKSPACE_ID } : {}

    // ============================================================
    // Check 1: HermesCognitiveSession ↔ OrchestrationSession
    // ============================================================
    if (!TABLE_FILTER || TABLE_FILTER === "cognitive") {
      console.log("━".repeat(60))
      console.log("校验 1/3: HermesCognitiveSession ↔ OrchestrationSession")
      console.log("━".repeat(60))

      const newCount = await prisma.hermesCognitiveSession.count({ where: workspaceFilter })
      const oldCount = await prisma.orchestrationSession.count({ where: workspaceFilter })

      console.log(`  新表 HermesCognitiveSession: ${newCount} 条`)
      console.log(`  旧表 OrchestrationSession:   ${oldCount} 条`)
      console.log(`  差值: ${newCount - oldCount}`)

      const check: ConsistencyCheck = {
        table: "HermesCognitiveSession",
        category: newCount === oldCount ? "完全一致" : "数量不一致",
        details: [],
        sampleMismatches: [],
        recordCountOld: oldCount,
        recordCountNew: newCount,
      }

      if (newCount !== oldCount) {
        check.details.push(`记录数量不一致：新表 ${newCount}，旧表 ${oldCount}，差值 ${newCount - oldCount}`)

        // 找出新表有但旧表没有的记录（按 sessionId 比对）
        if (newCount > oldCount) {
          check.details.push(`新表比旧表多 ${newCount - oldCount} 条（可能来自非 OrchestrationSession 来源的认知会话）`)
        } else {
          check.details.push(`旧表比新表多 ${oldCount - newCount} 条（存在尚未回填的 OrchestrationSession 记录）`)
        }
      }

      // 抽样关键字段比对
      if (oldCount > 0 && newCount > 0) {
        const samples = await prisma.orchestrationSession.findMany({
          where: workspaceFilter,
          take: 20,
          orderBy: { createdAt: "desc" },
        })

        let fieldMismatchCount = 0
        for (const old of samples) {
          const neu = await prisma.hermesCognitiveSession.findUnique({
            where: { cognitiveSessionId: old.sessionId },
          })
          if (!neu) {
            fieldMismatchCount++
            check.sampleMismatches.push({
              field: "EXISTENCE",
              match: false,
              oldValue: old.sessionId,
              newValue: "(不存在)",
            })
            continue
          }

          const fieldChecks: [string, string, string][] = [
            ["workspaceId", old.workspaceId, neu.workspaceId],
            ["goal", old.goal, neu.goal || ""],
            [
              "status",
              old.status,
              mapOrchStatusToCognitive(old.status, neu.status),
            ],
          ]

          for (const [field, ov, nv] of fieldChecks) {
            if (ov !== nv) {
              fieldMismatchCount++
              if (check.sampleMismatches.length < 20) {
                check.sampleMismatches.push({
                  field,
                  match: false,
                  oldValue: ov,
                  newValue: nv,
                })
              }
            }
          }
        }

        if (fieldMismatchCount > 0) {
          check.category = "字段不一致"
          check.details.push(`${fieldMismatchCount} 处字段不匹配（抽样 ${samples.length} 条）`)
        }
      }

      if (newCount === 0 && oldCount === 0) {
        check.details.push("两张表均为空，无需校验")
      }

      report.push(check)
      printCheckResult(check)
    }

    // ============================================================
    // Check 2: OpenClawDeliverySession ↔ LiveBrowserSession
    // ============================================================
    if (!TABLE_FILTER || TABLE_FILTER === "delivery") {
      console.log()
      console.log("━".repeat(60))
      console.log("校验 2/3: OpenClawDeliverySession ↔ LiveBrowserSession")
      console.log("━".repeat(60))

      const newCount = await prisma.openClawDeliverySession.count({ where: workspaceFilter })
      const oldCount = await prisma.liveBrowserSession.count({ where: workspaceFilter })

      console.log(`  新表 OpenClawDeliverySession: ${newCount} 条`)
      console.log(`  旧表 LiveBrowserSession:      ${oldCount} 条`)
      console.log(`  差值: ${newCount - oldCount}`)

      const check: ConsistencyCheck = {
        table: "OpenClawDeliverySession",
        category: newCount === oldCount ? "完全一致" : "数量不一致",
        details: [],
        sampleMismatches: [],
        recordCountOld: oldCount,
        recordCountNew: newCount,
      }

      if (newCount !== oldCount) {
        check.details.push(`记录数量不一致：新表 ${newCount}，旧表 ${oldCount}，差值 ${newCount - oldCount}`)
        if (newCount > oldCount) {
          check.details.push(`新表比旧表多 ${newCount - oldCount} 条（可能来自非浏览器渠道的投递会话，如 whatsapp/email 等未来渠道）`)
        } else {
          check.details.push(`旧表比新表多 ${oldCount - newCount} 条（存在尚未回填的 LiveBrowserSession 记录）`)
        }
      }

      // 抽样关键字段比对
      if (oldCount > 0 && newCount > 0) {
        const samples = await prisma.liveBrowserSession.findMany({
          where: workspaceFilter,
          take: 20,
          orderBy: { createdAt: "desc" },
        })

        let fieldMismatchCount = 0
        for (const old of samples) {
          const neu = await prisma.openClawDeliverySession.findUnique({
            where: { deliverySessionId: old.sessionId },
          })
          if (!neu) {
            fieldMismatchCount++
            check.sampleMismatches.push({
              field: "EXISTENCE",
              match: false,
              oldValue: old.sessionId,
              newValue: "(不存在)",
            })
            continue
          }

          const fieldChecks: [string, string, string][] = [
            ["workspaceId", old.workspaceId, neu.workspaceId],
            ["userId", old.userId, neu.userId || ""],
            [
              "status",
              old.status,
              mapLiveStatusToDelivery(neu.status),
            ],
          ]

          for (const [field, ov, nv] of fieldChecks) {
            if (ov !== nv) {
              fieldMismatchCount++
              if (check.sampleMismatches.length < 20) {
                check.sampleMismatches.push({ field, match: false, oldValue: ov, newValue: nv })
              }
            }
          }
        }

        if (fieldMismatchCount > 0) {
          check.category = "字段不一致"
          check.details.push(`${fieldMismatchCount} 处字段不匹配（抽样 ${samples.length} 条）`)
        }
      }

      if (newCount === 0 && oldCount === 0) {
        check.details.push("两张表均为空，无需校验")
      }

      report.push(check)
      printCheckResult(check)
    }

    // ============================================================
    // Check 3: WorkflowSession ↔ WorkflowRun + 关联完整性
    // ============================================================
    if (!TABLE_FILTER || TABLE_FILTER === "workflow") {
      console.log()
      console.log("━".repeat(60))
      console.log("校验 3/3: WorkflowSession ↔ WorkflowRun + 关联完整性")
      console.log("━".repeat(60))

      const newCount = await prisma.workflowSession.count({ where: workspaceFilter })
      const oldCount = await prisma.workflowRun.count({ where: workspaceFilter })

      console.log(`  新表 WorkflowSession: ${newCount} 条`)
      console.log(`  旧表 WorkflowRun:      ${oldCount} 条`)
      console.log(`  差值: ${newCount - oldCount}`)

      const check: ConsistencyCheck = {
        table: "WorkflowSession",
        category: newCount === oldCount ? "完全一致" : "数量不一致",
        details: [],
        sampleMismatches: [],
        recordCountOld: oldCount,
        recordCountNew: newCount,
      }

      if (newCount !== oldCount) {
        check.details.push(`记录数量不一致：新表 ${newCount}，WorkflowRun ${oldCount}，差值 ${newCount - oldCount}`)
      }

      // 关联完整性校验：检查 WorkflowSession 的 cognitiveSessionId 是否有效
      if (newCount > 0) {
        const wfSessions = await prisma.workflowSession.findMany({
          where: { ...workspaceFilter, cognitiveSessionId: { not: null } },
          select: { workflowRunId: true, cognitiveSessionId: true, deliverySessionIds: true },
          take: 50,
        })

        let brokenCognitive = 0
        let brokenDelivery = 0

        for (const ws of wfSessions) {
          // 校验 cognitiveSessionId 是否存在于新表
          if (ws.cognitiveSessionId) {
            const cognitiveExists = await prisma.hermesCognitiveSession.findUnique({
              where: { cognitiveSessionId: ws.cognitiveSessionId },
            })
            if (!cognitiveExists) {
              brokenCognitive++
              if (check.sampleMismatches.length < 20) {
                check.sampleMismatches.push({
                  field: "cognitiveSessionId",
                  match: false,
                  oldValue: ws.cognitiveSessionId,
                  newValue: "(HermesCognitiveSession 中不存在)",
                })
              }
            }
          }

          // 校验 deliverySessionIds 中的每个 ID 是否存在于新表
          try {
            const ids: string[] = JSON.parse(ws.deliverySessionIds || "[]")
            for (const did of ids) {
              const deliveryExists = await prisma.openClawDeliverySession.findUnique({
                where: { deliverySessionId: did },
              })
              if (!deliveryExists) {
                brokenDelivery++
                if (check.sampleMismatches.length < 20) {
                  check.sampleMismatches.push({
                    field: "deliverySessionId",
                    match: false,
                    oldValue: did,
                    newValue: "(OpenClawDeliverySession 中不存在)",
                  })
                }
              }
            }
          } catch {
            // JSON 解析失败
          }
        }

        const totalChecked = wfSessions.length
        if (brokenCognitive > 0 || brokenDelivery > 0) {
          check.category = "关联断裂"
          check.details.push(
            `抽样 ${totalChecked} 条，发现 ${brokenCognitive} 个认知关联断裂，${brokenDelivery} 个投递关联断裂`
          )
        } else {
          check.details.push(`抽样 ${totalChecked} 条，关联完整性校验通过`)
        }
      }

      if (newCount === 0 && oldCount === 0) {
        check.details.push("无记录，无需校验")
      }

      report.push(check)
      printCheckResult(check)
    }

    // ============================================================
    // 最终报告
    // ============================================================
    console.log()
    console.log("═".repeat(60))
    console.log("  一致性校验最终报告")
    console.log("═".repeat(60))
    console.log()

    const overallConsistent = report.every((r) => r.category === "完全一致")
    const hasQuantityIssue = report.some((r) => r.category === "数量不一致")
    const hasFieldIssue = report.some((r) => r.category === "字段不一致")
    const hasLinkIssue = report.some((r) => r.category === "关联断裂")

    for (const r of report) {
      const icon =
        r.category === "完全一致"
          ? "✅"
          : r.category === "数量不一致"
            ? "⚠️"
            : "🔴"
      console.log(`  ${icon} ${r.table}: ${r.category}`)
      if (r.details.length > 0) {
        for (const d of r.details) {
          console.log(`     ${d}`)
        }
      }
    }

    console.log()
    if (overallConsistent) {
      console.log("  ✅ 全部校验通过：三表数据与旧 store 完全一致。")
      console.log("  → 下一步：确认切换读路径到新表，观察 2 周后废弃旧字段。")
    } else if (hasFieldIssue || hasLinkIssue) {
      console.log("  🔴 校验未通过：存在字段不一致或关联断裂，需要修复后再推进。")
      console.log("  → 建议：运行回填脚本增量修复缺失/错误记录。")
    } else if (hasQuantityIssue) {
      console.log("  ⚠️  存在数量偏差（可能因为新渠道/回填未覆盖）。")
      console.log("  → 建议：确认偏差原因（新渠道？回填遗漏？）后再推进。")
    }

    console.log()
    console.log("  校验完成时间: " + new Date().toISOString())
    console.log()
  } finally {
    await prisma.$disconnect()
  }
}

// ============================================================
// 辅助函数
// ============================================================

function printCheckResult(check: ConsistencyCheck) {
  const icon =
    check.category === "完全一致" ? "✅" : check.category === "数量不一致" ? "⚠️" : "🔴"
  console.log()
  console.log(`  ${icon} 结论: ${check.category}`)
  if (check.details.length > 0) {
    for (const d of check.details) {
      console.log(`     ${d}`)
    }
  }
  if (check.sampleMismatches.length > 0) {
    console.log(`  不匹配示例：`)
    for (const mm of check.sampleMismatches) {
      console.log(`    - ${mm.field}: 旧值="${mm.oldValue}" → 新值="${mm.newValue}"`)
    }
  }
}

function mapOrchStatusToCognitive(orchStatus: string, cognitiveStatus: string): string {
  // 返回认知状态在旧表映射中应该对应的值
  const map: Record<string, string> = {
    initializing: "initializing",
    running: "active",
    "waiting-human": "paused",
    merging: "active",
    completed: "completed",
    failed: "failed",
    cancelled: "cancelled",
  }
  return map[orchStatus] || "initializing"
}

function mapLiveStatusToDelivery(deliveryStatus: string): string {
  const map: Record<string, string> = {
    opening: "starting",
    active: "running",
    closing: "stopping",
    closed: "stopped",
  }
  return map[deliveryStatus] || "starting"
}

// ============================================================
// 启动
// ============================================================

main().catch((err) => {
  console.error("校验脚本失败:", err)
  process.exit(1)
})
