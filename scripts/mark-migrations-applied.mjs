#!/usr/bin/env node
/**
 * M8.5 辅助脚本：将所有旧 migration 标记为 applied
 *
 * 使用方式：DATABASE_URL=... node scripts/mark-migrations-applied.mjs
 */

import { execSync } from "child_process"

const MIGRATIONS = [
  "20260613115916_init",
  "20260613115928_add_previous_snapshot",
  "20260613162701_add_workflow_engine",
  "20260613163618_add_memory_workspace_status_index",
  "20260617120000_add_harness_canary_fields",
  "20260618120000_fix_workspace_member_pk",
  "20260618130000_fix_report_title_createdby",
  "20260618140000_add_workflow_run_envelope_snapshot",
  "20260621080745_add_account_center_models",
  "20260630173000_add_artifact_model",
  "20260701074058_add_agent_evolution_tables",
  "20260705_add_session_triad",
]

for (const m of MIGRATIONS) {
  try {
    const out = execSync(`npx prisma migrate resolve --applied "${m}"`, {
      encoding: "utf-8",
      stdio: "pipe",
    })
    const line = out.split("\n").find((l) => l.includes("marked")) ?? out.trim()
    console.log(`✓ ${m}: ${line}`)
  } catch (err) {
    console.error(`✗ ${m}: ${err.message}`)
  }
}