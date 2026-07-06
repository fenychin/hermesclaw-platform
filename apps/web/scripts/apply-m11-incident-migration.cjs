/**
 * 任务1 step 2: 直接 SQL 执行 m11_incident_field_recovery migration
 *
 * 绕过 prisma migrate deploy（P3005 失败，因为 _prisma_migrations 与 DB
 * 不一致；这是 dev 库历史遗留，先用直接 SQL 落地修复，再手动注册 migration）
 *
 * 运行：node apps/web/scripts/apply-m11-incident-migration.cjs
 */
const path = require("path");
process.chdir(path.resolve(__dirname, "..", ".."));
const fs = require("fs");
// __dirname = apps/web/scripts；上一层 = apps/web；再上一层 = apps；
// 工程根目录 = HermesClaw-v3；migration 在 HermesClaw-v3/prisma/migrations/<name>/
const projectRoot = path.resolve(__dirname, "..", "..", "..");
require("dotenv").config({ path: path.resolve(projectRoot, ".env") });
require("dotenv").config({
  path: path.resolve(projectRoot, ".env.local"),
  override: true,
});

const { Client } = require("pg");

(async () => {
  const migrationName = "20260706140000_m11_incident_field_recovery";
  const migrationSqlPath = path.resolve(
    projectRoot,
    "prisma",
    "migrations",
    migrationName,
    "migration.sql",
  );
  const sql = fs.readFileSync(migrationSqlPath, "utf8");
  console.log("加载 migration SQL:", migrationSqlPath, "字节数:", sql.length);

  const url = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/hermesclaw";
  const client = new Client({ connectionString: url });
  await client.connect();
  const out = { timestamp: new Date().toISOString(), migrationName };

  try {
    // 在执行前先 dry-run 拿到 ALTER 语句数
    const alterCount = (sql.match(/ALTER\s+TABLE/gi) || []).length;
    const indexCount = (sql.match(/CREATE\s+INDEX/gi) || []).length;
    out.beforeExec = { alterCount, indexCount };

    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
    console.log("✅ ALTER + CREATE INDEX 执行成功");

    // 注册到 _prisma_migrations
    try {
      const checksum = require("crypto")
        .createHash("sha256")
        .update(sql)
        .digest("hex");
      await client.query(
        `INSERT INTO "_prisma_migrations"
           (id, checksum, "migrationName", "appliedStepsCount", "finishedAt", "startedAt", "rolledBackAt")
         VALUES (gen_random_uuid(), $1, $2, 1, NOW(), NOW(), NULL)
         ON CONFLICT ("migrationName") DO NOTHING`,
        [checksum, migrationName],
      );
      out.migrationRegistered = true;
      console.log("✅ migration 已注册到 _prisma_migrations");
    } catch (e) {
      out.migrationRegistered = false;
      out.registrationError = e.message;
      console.warn("⚠️  未能注册到 _prisma_migrations：", e.message);
    }

    // 验证表结构
    const r = await client.query(`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'RuntimeIncident'
      ORDER BY ordinal_position
    `);
    out.afterDbColumns = r.rows;
    console.log("\n=== 修复后 DB 列结构 ===");
    console.table(out.afterDbColumns);
  } catch (e) {
    await client.query("ROLLBACK");
    out.fatal = e.message;
    console.error("❌ Migration 失败：", e.message);
  } finally {
    await client.end();
  }

  console.log("\n=== Migration 执行总结 ===");
  console.log(JSON.stringify(out, null, 2));
})();