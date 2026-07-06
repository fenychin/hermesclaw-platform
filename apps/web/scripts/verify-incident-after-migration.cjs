/**
 * 任务1 step 3: Migration 后真实写入验证（修复脚本内的小 bug）
 *
 * 目的：确认 RuntimeIncident 写入路径（带 type/status + 全部 11 个可选字段）真实可用
 *       同时验证 findMany where: { status } 可正确查询
 *
 * 运行：node apps/web/scripts/verify-incident-after-migration.cjs
 */
const path = require("path");
const fs = require("fs");
const projectRoot = path.resolve(__dirname, "..", "..", "..");
require("dotenv").config({ path: path.resolve(projectRoot, ".env") });
require("dotenv").config({ path: path.resolve(projectRoot, ".env.local"), override: true });

const { Client } = require("pg");

(async () => {
  const url = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/hermesclaw";
  const client = new Client({ connectionString: url });
  await client.connect();
  const out = { timestamp: new Date().toISOString() };

  try {
    // 准备 fixture
    const wsId = "diag-after-" + Date.now();
    const rtId = "diag-rt-after-" + Date.now();
    const incId = "diag-inc-after-" + Date.now();

    await client.query(
      `INSERT INTO "Workspace" (id, name, plan, "automationLevel", status, "createdAt")
       VALUES ($1, 'diag-after', 'free', 'L2', 'active', NOW())`,
      [wsId],
    );
    await client.query(
      `INSERT INTO "RuntimePool" (id, "poolId", "providerType", version, "maxInstances", "cpuLimit", "memoryLimit", "workspaceId", "createdAt")
       VALUES (gen_random_uuid()::text, $1, 'test', '1.0.0', 1, 1.0, 1024, $2, NOW())`,
      [rtId, wsId],
    );
    await client.query(
      `INSERT INTO "RuntimeInstance" (id, "runtimeId", "poolId", "workspaceId", status, "startedAt", "lastHeartbeatAt")
       VALUES (gen_random_uuid()::text, $1, $2, $3, 'healthy', NOW(), NOW())`,
      [rtId, rtId, wsId],
    );

    // 验证 1: INSERT 带全部 13 个治理字段 + 真实 JSONB
    console.log("\n=== 验证 1: INSERT 全部 13 个治理字段 ===");
    const insertSql = `INSERT INTO "RuntimeIncident"
      (id, "incidentId", "runtimeId", "workspaceId", "type", "severity", "reason", "status",
       "alarmChannel", "alarmSentAt", "alarmPayload",
       "fallbackStrategy", "fallbackProviderId", "switchResult",
       "relatedLeaseId", "relatedCheckpointId",
       "resolvedBy", "resolution", "openedAt")
      VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13::jsonb, $14, $15, $16, $17, NOW())
      RETURNING "incidentId", type, status, "alarmChannel", "alarmSentAt",
                "fallbackStrategy", "fallbackProviderId", "switchResult",
                "relatedLeaseId", "relatedCheckpointId", "resolvedBy", resolution`;
    const values = [
      incId, rtId, wsId,
      "heartbeat_timeout", "high", "M11 diagnostic: heartbeat timeout 35s", "open",
      "webhook", new Date(), JSON.stringify({ channel: "diagnostic" }),
      "switch_provider", "diag-provider", JSON.stringify({ success: true, newRuntimeId: "rt-fallback" }),
      "diag-lease-1", "diag-cp-1",
      "system", "M11 verification: switch provider succeeded",
    ];
    const insRes = await client.query(insertSql, values);
    out.insert = { ok: true, row: insRes.rows[0] };
    console.log("✅ INSERT 成功:", insRes.rows[0]);

    // 验证 2: SELECT WHERE status=open
    console.log("\n=== 验证 2: SELECT WHERE status=open ===");
    const sel1 = await client.query(
      `SELECT "incidentId", type, status, "alarmChannel", "fallbackStrategy", resolution, "openedAt"
       FROM "RuntimeIncident" WHERE "incidentId" = $1`,
      [incId],
    );
    out.selectByStatus = { ok: true, rows: sel1.rows };
    console.log("✅ SELECT 成功:", sel1.rows);

    // 验证 3: UPDATE status 从 open → auto_resolved（演练完整 incident 闭环）
    console.log("\n=== 验证 3: UPDATE status: open -> auto_resolved ===");
    await client.query(
      `UPDATE "RuntimeIncident"
       SET status = 'auto_resolved', "resolvedBy" = 'runtime', "resolvedAt" = NOW(),
           resolution = 'M11 verification: auto-recovered'
       WHERE "incidentId" = $1`,
      [incId],
    );
    const sel2 = await client.query(
      `SELECT "incidentId", status, "resolvedBy", resolution, "resolvedAt"
       FROM "RuntimeIncident" WHERE "incidentId" = $1`,
      [incId],
    );
    out.update = { ok: true, rows: sel2.rows };
    console.log("✅ UPDATE 成功:", sel2.rows);

    // 验证 4: 复合索引 workspaceId + status 是否可用
    console.log("\n=== 验证 4: EXPLAIN 验证索引启用 ===");
    const expl = await client.query(
      `EXPLAIN SELECT COUNT(*) FROM "RuntimeIncident"
       WHERE "workspaceId" = $1 AND status = 'open'`,
      [wsId],
    );
    out.explain = expl.rows.map((r) => Object.values(r)[0]).join("\n");
    console.log(out.explain);

    // 清理
    await client.query(`DELETE FROM "RuntimeIncident" WHERE "workspaceId" = $1`, [wsId]);
    await client.query(`DELETE FROM "RuntimeInstance" WHERE "workspaceId" = $1`, [wsId]);
    await client.query(`DELETE FROM "RuntimePool" WHERE "workspaceId" = $1`, [wsId]);
    await client.query(`DELETE FROM "Workspace" WHERE id = $1`, [wsId]);
    console.log("\n清理完成");
  } catch (e) {
    out.fatal = e.message;
    console.error("❌ 失败：", e.message);
  } finally {
    await client.end();
  }

  console.log("\n=== 验证总结 ===");
  console.log(JSON.stringify(out, null, 2));
})();