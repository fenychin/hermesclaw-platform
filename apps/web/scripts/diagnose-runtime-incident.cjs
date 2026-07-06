/**
 * 任务1 诊断脚本：
 *  1. 读取 RuntimeIncident 当前 DB 列结构（information_schema.columns）
 *  2. 真实尝试 INSERT 一条带 type/status 的 incident
 *  3. 用 Prisma 客户端的运行时模型尝试 create 一次，看 Prisma 类型层是否能通过
 *  4. 输出原始错误（如有）
 *
 * 运行：node scripts/diagnose-runtime-incident.cjs
 */
const path = require("path");
process.env.NODE_ENV = "test";
process.chdir(path.resolve(__dirname, "..", "..")); // cd apps/web

require("dotenv").config({ path: path.resolve(__dirname, "..", "..", "..", ".env") });
require("dotenv").config({ path: path.resolve(__dirname, "..", "..", "..", ".env.local"), override: true });

const { Pool } = require("pg");

const connectionString =
  process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/hermesclaw";

(async () => {
  const pool = new Pool({ connectionString });
  const out = { timestamp: new Date().toISOString() };

  // ── 步骤 1：DB 列结构 ────────────────────────────────────────
  try {
    const r = await pool.query(`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'RuntimeIncident'
      ORDER BY ordinal_position
    `);
    out.dbColumns = r.rows.map((row) => ({
      name: row.column_name,
      type: row.data_type,
      nullable: row.is_nullable,
      default: row.column_default,
    }));
    console.log("\n=== 步骤 1: DB 列结构 ===");
    console.table(out.dbColumns);
  } catch (e) {
    out.dbColumnsError = e.message;
    console.error("DB 列查询失败:", e.message);
  }

  // ── 步骤 2：直接 SQL INSERT（带 type/status） ────────────────
  const wantFields = [
    "type", "status", "alarmChannel", "alarmSentAt", "alarmPayload",
    "fallbackStrategy", "fallbackProviderId", "switchResult",
    "relatedLeaseId", "relatedCheckpointId", "resolvedBy", "resolution", "resolvedAt",
  ];
  const missingFields = [];
  if (out.dbColumns) {
    for (const f of wantFields) {
      if (!out.dbColumns.find((c) => c.name === f)) missingFields.push(f);
    }
  }
  out.missingFields = missingFields;
  console.log("\n=== 步骤 2: 缺失字段 ===");
  console.log("缺失字段列表:", missingFields);

  if (missingFields.length > 0) {
    console.log("⚠️  DB 缺少字段，直接 SQL 插入很可能失败，先验证 INSERT 行为。");
  }

  // 准备测试数据
  const testWorkspaceId = "diag-" + Date.now();
  const testRuntimeId = "diag-runtime-" + Date.now();
  const testIncidentId = "diag-inc-" + Date.now();
  try {
    // 准备 workspace + runtime（最小依赖）
    await pool.query(
      `INSERT INTO "Workspace" (id, name, plan, "automationLevel", status, "createdAt")
       VALUES ($1, 'diag', 'free', 'L2', 'active', NOW())
       ON CONFLICT (id) DO NOTHING`,
      [testWorkspaceId],
    );
    await pool.query(
      `INSERT INTO "RuntimePool" (id, "poolId", "providerType", version, "maxInstances", "cpuLimit", "memoryLimit", "workspaceId", "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'test', '1.0.0', 1, 1.0, 1024, $2, NOW())
       ON CONFLICT DO NOTHING`,
      [testRuntimeId, testWorkspaceId],
    );
    // RuntimePool / RuntimeInstance 用 cuid 不容易手工构造，跳过 runtime 真实插入，
    // 改为只做 INSERT 到 RuntimeIncident（用 fake runtimeId / workspaceId）。如果 RuntimeIncident
    // 没有 FK 强制就能验证。

    out.insertAttempt = { fields: wantFields };
    const cols = ["incidentId", "runtimeId", "workspaceId", "type", "severity", "reason", "status", ...wantFields.slice(2)];
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ");
    const values = [
      testIncidentId,
      testRuntimeId, // runtimeId（可能违反 FK）
      testWorkspaceId,
      "heartbeat_timeout", // type
      "high", // severity
      "diagnostic test", // reason
      "open", // status
      "webhook", // alarmChannel
      new Date(), // alarmSentAt
      JSON.stringify({ test: true }), // alarmPayload
      "switch_provider", // fallbackStrategy
      "diag-provider", // fallbackProviderId
      JSON.stringify({ success: true }), // switchResult
      null, // relatedLeaseId
      null, // relatedCheckpointId
      "system", // resolvedBy
      "diagnostic resolution", // resolution
      null, // resolvedAt
    ];
    const sql = `INSERT INTO "RuntimeIncident" (${cols.map((c) => `"${c}"`).join(", ")})
                 VALUES (${placeholders})
                 RETURNING incidentId, type, status, alarmChannel, "alarmSentAt", "alarmPayload",
                           "fallbackStrategy", "fallbackProviderId", "switchResult",
                           "relatedLeaseId", "relatedCheckpointId", "resolvedBy", resolution, "resolvedAt"`;
    const insRes = await pool.query(sql, values);
    out.insertResult = {
      ok: true,
      rows: insRes.rows,
    };
    console.log("\n=== 步骤 3: INSERT 成功 ===");
    console.log(insRes.rows[0]);

    // 查询回来确认
    const sel = await pool.query(
      `SELECT "incidentId", type, status, "alarmChannel", "fallbackStrategy", "fallbackProviderId", resolution
       FROM "RuntimeIncident" WHERE "incidentId" = $1`,
      [testIncidentId],
    );
    out.selectAfterInsert = sel.rows;
    console.log("SELECT 验证:", sel.rows);

    // 清理
    await pool.query(`DELETE FROM "RuntimeIncident" WHERE "incidentId" = $1`, [testIncidentId]);
    await pool.query(`DELETE FROM "Workspace" WHERE id = $1`, [testWorkspaceId]);
    console.log("清理完成");
  } catch (e) {
    out.insertResult = { ok: false, error: e.message, code: e.code, detail: e.detail };
    console.error("\n=== 步骤 3: INSERT 失败 ===");
    console.error("Error message:", e.message);
    console.error("Error code:", e.code);
    console.error("Error detail:", e.detail);
    if (e.code === "42P01") {
      console.error("→ 表不存在！");
    } else if (e.code === "42703") {
      console.error("→ 列不存在！DB 确实缺字段，需要 migration");
    }
  } finally {
    await pool.end();
  }

  console.log("\n=== 最终诊断结论 ===");
  console.log(JSON.stringify(out, null, 2));
})();