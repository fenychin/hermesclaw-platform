// 初始化 Neon 数据库 — 创建默认 Workspace
import { Pool } from "pg";

// 安全：Neon 连接串不得硬编码，必须经 DATABASE_URL 环境变量注入（AGENTS.md §6.4）
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("DATABASE_URL is required (禁止硬编码连接串，须经环境变量注入)");
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });

try {
  const { rows: tables } = await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname='public'`
  );
  console.log("Tables:", tables.map((t) => t.tablename).join(", "));

  const exists = await pool.query('SELECT id FROM "Workspace" WHERE id=$1', [
    "default",
  ]);
  if (exists.rows.length === 0) {
    await pool.query(
      'INSERT INTO "Workspace" (id, name, plan, "automationLevel", status, "createdAt") VALUES ($1,$2,$3,$4,$5,NOW())',
      ["default", "Default", "pro", "L1", "active"]
    );
    console.log("✅ Workspace created!");
  } else {
    console.log("Workspace already exists");
  }
} catch (e) {
  console.error("Error:", e.message);
} finally {
  await pool.end();
}
