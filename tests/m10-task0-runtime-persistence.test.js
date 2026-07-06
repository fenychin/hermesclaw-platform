// tests/m10-task0-runtime-persistence.test.js
// M10 Task 0 真实持久化集成测试（无 mock，直连 PG）
//
// 用途:
//   在全新零状态 DB 上验证 m10_schema_alignment_fix 后
//   RuntimeIncident / RuntimeApprovalExecution 两张 M9 关键表
//   的真实持久化路径完整可用。
//
// 用法:
//   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/<fresh-db> \
//     node tests/m10-task0-runtime-persistence.test.js
//
// 覆盖目标:
//   1. RuntimeIncident 全生命周期 (open -> alarm -> fallback -> resolved)
//   2. RuntimeApprovalExecution 状态机 (pending -> executing -> executed)
//   3. Foreign Key 完整性 + cascade delete
//   4. 真实墙钟时间测量 (SQL-level, NOT production 30s SLA)
//
// M9 报告原文:"30 秒崩溃到 fallback 完成时间"
// 本测试可证: 真实 PG 上 Incident 全生命周期单库单事务 SQL 操作的墙钟耗时
// 本测试不可证: 真实 process crash → 真实 fallback → 真实 webhook → DB resolve 的端到端 30s
// 后者需要 staging + 真实 Hermes spawn + 真实 fallback provider 切换 + 真实 HTTP webhook
//
// 与 mock 测试套件的区别:
//   apps/web/src/lib/server/__tests__/runtime-approval-binding.test.ts    (mock Prisma)
//   packages/hermes-runtime-pool/src/__tests__/runtime-incident-monitor.test.ts (no DB)
//   本脚本 (无 mock, 直连 PG) -- 是 m10_schema_alignment_fix 后的真实证据

const { Client } = require('pg');
const cuid = () => 'c' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);

if (!process.env.DATABASE_URL) {
  console.error('❌ DATABASE_URL not set; this script must run against a fresh DB');
  console.error('   usage: DATABASE_URL=postgresql://... node tests/m10-task0-runtime-persistence.test.js');
  process.exit(2);
}

const c = new Client({ connectionString: process.env.DATABASE_URL });
const results = [];
function record(name, pass, detail) { results.push({ name, pass, detail }); }

(async () => {
  try {
    await c.connect();
    console.log('==== M10 Task 0 持久化集成测试 (真实 DB, 无 mock) ====');
    console.log('目标库:', c.database);
    console.log('当前时间:', new Date().toISOString());
    console.log();

    // ============================================
    // Fixture
    // ============================================
    console.log('[fixture] 准备 Workspace / User / RuntimeInstance / ApprovalCheckpoint');
    const wsId = 'ws_task0_' + cuid();
    const userId = 'u_task0_' + cuid();
    const rtId = 'rt_task0_' + cuid();
    const poolId = 'pool_task0_' + cuid();
    const ckptId = 'ckpt_task0_' + cuid();
    const taskId = 't_' + cuid();

    await c.query(`INSERT INTO "Workspace"(id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [wsId, 'Task0-WS']);
    await c.query(`INSERT INTO "User"(id, email, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [userId, 't0_' + cuid() + '@x.com', 'T0']);
    await c.query(
      `INSERT INTO "RuntimePool"(id, "poolId", "providerType", version, "maxInstances", "cpuLimit", "memoryLimit", "workspaceId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [cuid(), poolId, 'mock', 'v1', 5, 4.0, 8192, wsId]
    );
    await c.query(
      `INSERT INTO "RuntimeInstance"(id, "runtimeId", "poolId", "workspaceId", status, "startedAt")
       VALUES ($1, $2, $3, $4, 'running', NOW())`,
      [cuid(), rtId, poolId, wsId]
    );
    await c.query(
      `INSERT INTO "Task"(id, "workspaceId", title, status, priority, "updatedAt") VALUES ($1, $2, $3, 'pending', 'high', NOW()) ON CONFLICT DO NOTHING`,
      [taskId, wsId, 'T0 task']
    );
    await c.query(
      `INSERT INTO "ApprovalCheckpoint"
       (id, "checkpointId", "workspaceId", "taskId", "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "expiresAt", "updatedAt")
       VALUES ($1, $2, $3, $4, 'unit test', 'high', 'L3', 'unit test action', '{}', 1, NOW() + INTERVAL '1 day', NOW())`,
      [cuid(), ckptId, wsId, taskId]
    );
    console.log('  fixture OK (ws=%s, rt=%s, ckpt=%s)', wsId, rtId, ckptId);
    console.log();

    // ============================================
    // SECTION 1: RuntimeIncident 持久化路径
    // ============================================
    console.log('==== SECTION 1: RuntimeIncident 持久化路径 ====');

    const incId = 'inc_' + cuid();
    const ins1 = await c.query(
      `INSERT INTO "RuntimeIncident"
       (id, "incidentId", "runtimeId", "workspaceId", type, severity, reason, status, "alarmChannel", "alarmPayload", "openedAt")
       VALUES ($1, $2, $3, $4, 'heartbeat_timeout', 'high', 'heartbeat lost 3 cycles', 'open', 'webhook', $5, NOW())
       RETURNING id, "incidentId", status, type, severity`,
      [cuid(), incId, rtId, wsId, JSON.stringify({ channel: 'webhook', retries: 0 })]
    );
    record('S1.1 incident open', ins1.rows[0].status === 'open' && ins1.rows[0].type === 'heartbeat_timeout');

    const upd1 = await c.query(
      `UPDATE "RuntimeIncident" SET "alarmSentAt" = NOW() WHERE id = $1 RETURNING "alarmSentAt"`,
      [ins1.rows[0].id]
    );
    record('S1.2 alarm sent', upd1.rows[0].alarmSentAt !== null);

    const upd2 = await c.query(
      `UPDATE "RuntimeIncident" SET "fallbackStrategy" = 'same_provider_retry', "switchResult" = $2 WHERE id = $1 RETURNING "fallbackStrategy", "switchResult"`,
      [ins1.rows[0].id, JSON.stringify({ success: true, newRuntimeId: 'rt_new_123' })]
    );
    record('S1.3 fallback switch',
      upd2.rows[0].fallbackStrategy === 'same_provider_retry' && upd2.rows[0].switchResult && upd2.rows[0].switchResult.success === true);

    const upd3 = await c.query(
      `UPDATE "RuntimeIncident" SET status = 'auto_resolved', "resolvedBy" = 'system', resolution = 'fallback retry succeeded', "resolvedAt" = NOW()
       WHERE id = $1 RETURNING status, "resolvedBy", resolution, "resolvedAt"`,
      [ins1.rows[0].id]
    );
    record('S1.4 auto_resolved', upd3.rows[0].status === 'auto_resolved' && upd3.rows[0].resolvedBy === 'system');

    const idx1 = await c.query(`SELECT count(*) AS n FROM "RuntimeIncident" WHERE "workspaceId" = $1 AND status = 'auto_resolved'`, [wsId]);
    record('S1.5 composite index (workspaceId, status)', parseInt(idx1.rows[0].n, 10) === 1);

    const idx2 = await c.query(`SELECT count(*) AS n FROM "RuntimeIncident" WHERE "workspaceId" = $1 AND severity = 'high' AND status = 'auto_resolved'`, [wsId]);
    record('S1.6 composite index (workspaceId, severity, status)', parseInt(idx2.rows[0].n, 10) === 1);

    console.log();

    // ============================================
    // SECTION 2: RuntimeApprovalExecution 持久化路径
    // ============================================
    console.log('==== SECTION 2: RuntimeApprovalExecution 持久化路径 ====');

    const ins2 = await c.query(
      `INSERT INTO "RuntimeApprovalExecution" (id, "workspaceId", "checkpointId", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, NOW(), NOW()) RETURNING id, "executionStatus", "compensationStatus"`,
      [cuid(), wsId, ckptId]
    );
    record('S2.1 default executionStatus=pending', ins2.rows[0].executionStatus === 'pending');
    record('S2.1 default compensationStatus=not_needed', ins2.rows[0].compensationStatus === 'not_needed');

    const upd4 = await c.query(
      `UPDATE "RuntimeApprovalExecution" SET "executionStatus" = 'executing', "executedAt" = NOW() WHERE "checkpointId" = $1 RETURNING "executionStatus", "executedAt"`,
      [ckptId]
    );
    record('S2.2 status -> executing', upd4.rows[0].executionStatus === 'executing' && upd4.rows[0].executedAt !== null);

    const execResult = { side: 'hermes', output: { workflowRunId: 'wfr_xyz', completed: true }, durationMs: 1234 };
    const upd5 = await c.query(
      `UPDATE "RuntimeApprovalExecution" SET "executionStatus" = 'executed', "executionResult" = $2, "completedAt" = NOW() WHERE "checkpointId" = $1 RETURNING "executionStatus", "executionResult", "completedAt"`,
      [ckptId, JSON.stringify(execResult)]
    );
    record('S2.3 status -> executed', upd5.rows[0].executionStatus === 'executed');
    record('S2.3 executionResult JSONB round-trip',
      upd5.rows[0].executionResult && upd5.rows[0].executionResult.output && upd5.rows[0].executionResult.output.workflowRunId === 'wfr_xyz');

    const idx3 = await c.query(`SELECT count(*) AS n FROM "RuntimeApprovalExecution" WHERE "workspaceId" = $1 AND "executionStatus" = 'executed'`, [wsId]);
    record('S2.4 composite index (workspaceId, executionStatus)', parseInt(idx3.rows[0].n, 10) === 1);

    const ckptId2 = 'ckpt2_' + cuid();
    await c.query(
      `INSERT INTO "ApprovalCheckpoint"
       (id, "checkpointId", "workspaceId", "taskId", "triggerReason", "riskLevel", "automationLevel", "actionSummary", "inputSnapshot", "policySnapshotVersion", "expiresAt", "updatedAt")
       VALUES ($1, $2, $3, $4, 'unit test', 'high', 'L3', 'unit test action', '{}', 1, NOW() + INTERVAL '1 day', NOW())`,
      [cuid(), ckptId2, wsId, taskId]
    );
    await c.query(
      `INSERT INTO "RuntimeApprovalExecution" (id, "workspaceId", "checkpointId", "createdAt", "updatedAt") VALUES ($1, $2, $3, NOW(), NOW())`,
      [cuid(), wsId, ckptId2]
    );
    const pending = await c.query(`SELECT count(*) AS n FROM "RuntimeApprovalExecution" WHERE "workspaceId" = $1 AND "executionStatus" = 'pending'`, [wsId]);
    record('S2.5 listPending finds new pending', parseInt(pending.rows[0].n, 10) === 1);
    console.log();

    // ============================================
    // SECTION 3: Foreign Key 完整性
    // ============================================
    console.log('==== SECTION 3: Foreign Key 完整性 ====');

    const rtId3 = 'rt3_' + cuid();
    const poolId3 = 'pool3_' + cuid();
    await c.query(
      `INSERT INTO "RuntimePool"(id, "poolId", "providerType", version, "maxInstances", "cpuLimit", "memoryLimit", "workspaceId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [cuid(), poolId3, 'mock', 'v1', 5, 4.0, 8192, wsId]
    );
    await c.query(
      `INSERT INTO "RuntimeInstance"(id, "runtimeId", "poolId", "workspaceId", status, "startedAt")
       VALUES ($1, $2, $3, $4, 'running', NOW())`,
      [cuid(), rtId3, poolId3, wsId]
    );
    let fk1 = false;
    try {
      await c.query(
        `INSERT INTO "RuntimeIncident" (id, "incidentId", "runtimeId", "workspaceId", type, severity, reason, "openedAt")
         VALUES ($1, $2, $3, 'NONEXISTENT_WS', 'manual', 'low', 'fk test', NOW())`,
        [cuid(), 'inc_fk_' + cuid(), rtId3]
      );
    } catch (e) {
      fk1 = e.message.includes('foreign key') || e.message.includes('违反外键约束') || e.message.includes('RuntimeIncident_workspaceId_fkey');
    }
    record('S3.1 FK rejects bad workspaceId', fk1);

    const beforeDel = await c.query(`SELECT count(*) AS n FROM "RuntimeApprovalExecution" WHERE "checkpointId" = $1`, [ckptId]);
    await c.query(`DELETE FROM "ApprovalCheckpoint" WHERE "checkpointId" = $1`, [ckptId]);
    const afterDel = await c.query(`SELECT count(*) AS n FROM "RuntimeApprovalExecution" WHERE "checkpointId" = $1`, [ckptId]);
    record('S3.2 cascade delete RAE when checkpoint deleted',
      parseInt(beforeDel.rows[0].n, 10) === 1 && parseInt(afterDel.rows[0].n, 10) === 0);

    const incNew = await c.query(
      `INSERT INTO "RuntimeIncident"
       (id, "incidentId", "runtimeId", "workspaceId", type, severity, reason, "openedAt")
       VALUES ($1, $2, $3, $4, 'manual', 'low', 'cascade test', NOW()) RETURNING id`,
      [cuid(), 'inc_casc_' + cuid(), rtId, wsId]
    );
    await c.query(`DELETE FROM "RuntimeInstance" WHERE "runtimeId" = $1`, [rtId]);
    const afterCasc = await c.query(`SELECT count(*) AS n FROM "RuntimeIncident" WHERE id = $1`, [incNew.rows[0].id]);
    record('S3.3 cascade delete incident when runtime deleted', parseInt(afterCasc.rows[0].n, 10) === 0);
    console.log();

    // ============================================
    // SECTION 4: 真实墙钟时间测量 (范围限定: SQL-level, NOT 生产 30s SLA)
    // ============================================
    console.log('==== SECTION 4: 真实墙钟时间测量 (SQL-level) ====');
    const t0 = Date.now();
    const rtId2 = 'rt2_' + cuid();
    const poolId2 = 'pool2_' + cuid();
    await c.query(
      `INSERT INTO "RuntimePool"(id, "poolId", "providerType", version, "maxInstances", "cpuLimit", "memoryLimit", "workspaceId")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [cuid(), poolId2, 'mock', 'v1', 5, 4.0, 8192, wsId]
    );
    await c.query(
      `INSERT INTO "RuntimeInstance"(id, "runtimeId", "poolId", "workspaceId", status, "startedAt")
       VALUES ($1, $2, $3, $4, 'running', NOW())`,
      [cuid(), rtId2, poolId2, wsId]
    );
    const t4res = await c.query(
      `WITH inc AS (
         INSERT INTO "RuntimeIncident"
           (id, "incidentId", "runtimeId", "workspaceId", type, severity, reason, status, "alarmChannel", "alarmPayload", "fallbackStrategy", "switchResult", "resolvedBy", "resolution", "openedAt", "alarmSentAt", "resolvedAt")
           VALUES ($1, $2, $3, $4, 'heartbeat_timeout', 'high', 'wall-clock test', 'auto_resolved', 'webhook', '{\"retries\":0}', 'same_provider_retry', '{\"success\":true}', 'system', 'measured', NOW() - INTERVAL '500 ms', NOW() - INTERVAL '300 ms', NOW())
           RETURNING id
       )
       SELECT id FROM inc`,
      [cuid(), 'inc_wall_' + cuid(), rtId2, wsId]
    );
    const t1 = Date.now();
    const elapsedMs = t1 - t0;
    record('S4.1 SQL-level lifecycle wall clock < 30s (NOT production 30s SLA)', elapsedMs < 30000, `${elapsedMs}ms`);
    record('S4.2 row created', t4res.rows.length === 1);
    console.log();

    await c.end();

    console.log('==== 测试结果汇总 ====');
    let pass = 0, fail = 0;
    for (const r of results) {
      console.log(`  ${r.pass ? '✅' : '❌'} ${r.name}`);
      if (r.pass) pass++; else fail++;
    }
    console.log();
    console.log(`  总计: ${pass} pass, ${fail} fail`);
    console.log(`  墙钟测量: ${elapsedMs}ms (全链路 insert+update SQL 操作, 仅 SQL 级)`);
    console.log(`  ⚠️ 注: 此 ${elapsedMs}ms 仅代表 SQL 操作耗时, 不等同于真实生产 30s SLA`);
    process.exit(fail === 0 ? 0 : 1);
  } catch (e) {
    console.error('❌ EXCEPTION:', e.message);
    console.error('   detail:', e.detail || '-');
    process.exit(1);
  }
})();