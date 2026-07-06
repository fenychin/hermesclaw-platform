// 一次性脚本：直接对 test 库执行 m11_1 migration SQL（绕过 migrate deploy 的 P3005）
// 不修改任何业务代码，仅作为 e2e 测试前置步骤
import { Client } from "pg"
import { readFileSync } from "fs"

async function main() {
  const sql = readFileSync(
    "../../prisma/migrations/20260706120000_m11_1_lease_governance_fields/migration.sql",
    "utf-8",
  )

  const url =
    process.env.DATABASE_URL_TEST ||
    process.env.DATABASE_URL ||
    "postgresql://postgres:postgres@localhost:5432/hermesclaw_test"

  const c = new Client({ connectionString: url })
  await c.connect()
  try {
    await c.query(sql)
    console.log("OK: m11_1 migration applied")
    const r = await c.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_name IN ('ConnectorLease','AuditLog')
         AND column_name IN ('traceId','approvalSnapshotId','policySnapshotVersion')
       ORDER BY table_name, column_name`,
    )
    console.log("Columns:")
    for (const row of r.rows) console.log(`  ${row.table_name}.${row.column_name}`)
    const idx = await c.query(
      `SELECT indexname FROM pg_indexes
       WHERE tablename IN ('ConnectorLease','AuditLog')
         AND indexname LIKE '%trace%'`,
    )
    console.log(
      "Trace indexes:",
      idx.rows.map((row: any) => row.indexname).join(", "),
    )
  } finally {
    await c.end()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})