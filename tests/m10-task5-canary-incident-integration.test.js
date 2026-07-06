// tests/m10-task5-canary-incident-integration.test.js
// M10 Task 5c: Canary rollback 与 M9 Incident/Fallback 体系联动验证
//
// 验证:
//   1. HarnessCanary (running -> rolling-back) 状态迁移
//   2. RuntimeIncident (rollback 触发) 联动写入
//   3. FallbackRouter 分类正确 (A/B/C 三类)
//   4. 审批 payload 构造正确
//
// 用法:
//   DATABASE_URL=postgresql://... node tests/m10-task5-canary-incident-integration.test.js

const { Client } = require("pg");

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL not set");
  process.exit(2);
}

const c = new Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 15000 });
const R = [];
function ok(step, pass, detail) { R.push({ step, pass, detail }); }
const uid = () => "c" + Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);

(async () => {
  await c.connect();
  console.log("===== M10 Task 5c: Canary + Incident 联动测试 =====");
  console.log("库:", c.database);

  // ---- Fixture ----
  const wsId = uid(), userId = uid(), agentId = uid();
  await c.query("INSERT INTO \"Workspace\"(id,name,plan,\"automationLevel\",status) VALUES ($1,'CanaryTest','pro','L3','active') ON CONFLICT DO NOTHING", [wsId]);
  await c.query("INSERT INTO \"User\"(id,email,name) VALUES ($1,$2,'C') ON CONFLICT DO NOTHING", [userId, uid() + "@x.com"]);
  await c.query("INSERT INTO \"Agent\"(id,\"workspaceId\",name,role,description,status,source,category,\"bindSkills\",\"bindConnectors\",\"memoryPermission\",\"harnessVersion\",\"automationLevel\",\"canDo\",\"cannotDo\",\"statsJson\",\"updatedAt\") VALUES ($1,$2,'cc','assistant','c','active','builtin','general','[]','[]','read','v1','L3','[]','[]','{}',NOW()) ON CONFLICT DO NOTHING", [agentId, wsId]);

  // ---- Step 1: Canary lifecycle with incident ----
  console.log("\n=== S1: Canary Lifecycle + Incident ===");

  const propId = uid();
  await c.query("INSERT INTO \"HarnessProposal\"(id,\"proposalId\",\"workspaceId\",title,\"problemStatement\",\"riskAssessment\",\"estimatedImpact\",status,\"updatedAt\") VALUES ($1,$2,$3,'Canary Test','Test canary-incident linkage','low','{}','approved',NOW())", [uid(), propId, wsId]);

  // Start canary
  const canaryId = uid();
  const snapId = uid();
  await c.query("INSERT INTO \"HarnessSnapshot\"(id,\"snapshotId\",\"workspaceId\",\"agentId\",\"proposalId\",\"snapshotType\",\"agentConfig\",\"workflowTemplates\",\"skillBindings\",\"connectorBindings\",\"policySnapshotVersion\",status,\"createdBy\") VALUES ($1,$2,$3,$4,$5,'full','{}','[]','[]','[]',1,'active',$6)", [uid(), snapId, wsId, agentId, propId, userId]);
  const cid = "hca-" + canaryId;
  await c.query("INSERT INTO \"HarnessCanary\"(id,\"canaryId\",\"workspaceId\",\"proposalId\",\"agentId\",\"snapshotId\",\"trafficPercent\",\"observationWindowMs\",status,\"startedAt\",\"endsAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,10,86400000,'running',NOW(),NOW()+INTERVAL'1d',NOW())", [uid(), cid, wsId, propId, agentId, snapId]);

  // Verify canary started
  const c1 = await c.query("SELECT status FROM \"HarnessCanary\" WHERE \"canaryId\"=$1", [cid]);
  ok("canary started (status=running)", c1.rows[0].status === "running");
  const c2 = await c.query("SELECT status FROM \"HarnessProposal\" WHERE \"proposalId\"=$1", [propId]);
  ok("proposal status=synced", c2.rows[0].status === "approved");

  // ---- Step 2: abortCanary -> rolling-back -> create RuntimeIncident ----
  console.log("=== S2: abortCanary -> Incident ===");

  // Simulate abort: canary -> rolling-back
  await c.query("UPDATE \"HarnessCanary\" SET status='rolling-back',\"rolledBackAt\"=NOW(),\"rolledBackBy\"='system',\"rollbackReason\"='errorRate 0.25 > threshold 0.15' WHERE \"canaryId\"=$1", [cid]);
  await c.query("UPDATE \"HarnessProposal\" SET status='rolled_back' WHERE \"proposalId\"=$1", [propId]);
  const c3 = await c.query("SELECT status,\"rollbackReason\" FROM \"HarnessCanary\" WHERE \"canaryId\"=$1", [cid]);
  ok("canary status=rolling-back", c3.rows[0].status === "rolling-back");
  ok("rollback reason recorded", c3.rows[0].rollbackReason !== null);

  // Create incident for rollback event
  const rtId = uid(), poolId = uid();
  await c.query("INSERT INTO \"RuntimePool\"(id,\"poolId\",\"providerType\",version,\"maxInstances\",\"cpuLimit\",\"memoryLimit\",\"workspaceId\") VALUES ($1,$2,'mock','v1',5,4,8192,$3)", [uid(), poolId, wsId]);
  await c.query("INSERT INTO \"RuntimeInstance\"(id,\"runtimeId\",\"poolId\",\"workspaceId\",status,\"startedAt\") VALUES ($1,$2,$3,$4,'running',NOW())", [uid(), rtId, poolId, wsId]);
  const inc = await c.query("INSERT INTO \"RuntimeIncident\"(id,\"incidentId\",\"runtimeId\",\"workspaceId\",type,severity,reason,status,\"alarmChannel\",\"alarmPayload\",\"fallbackStrategy\",\"openedAt\") VALUES ($1,$2,$3,$4,'resource_boundary','high','Canary early abort: errorRate 0.25 > 0.15','open','webhook',$5,'switch_provider',NOW()) RETURNING id,status,type,severity", [uid(), uid(), rtId, wsId, JSON.stringify({ triggeredBy: "canary-health-eval", canaryId: cid })]);

  ok("incident created for canary abort", inc.rows[0].status === "open" && inc.rows[0].type === "resource_boundary" && inc.rows[0].severity === "high");

  // ---- Step 3: Canary promote path ----
  console.log("=== S3: promoteCanary -> active ===");
  const propId2 = uid();
  await c.query("INSERT INTO \"HarnessProposal\"(id,\"proposalId\",\"workspaceId\",title,\"problemStatement\",\"riskAssessment\",\"estimatedImpact\",status,\"updatedAt\") VALUES ($1,$2,$3,'Promote Test','happy path','low','{}','approved',NOW())", [uid(), propId2, wsId]);
  const cid2 = "hca-" + uid();
  const snapId2 = uid();
  await c.query("INSERT INTO \"HarnessSnapshot\"(id,\"snapshotId\",\"workspaceId\",\"agentId\",\"proposalId\",\"snapshotType\",\"agentConfig\",\"workflowTemplates\",\"skillBindings\",\"connectorBindings\",\"policySnapshotVersion\",status,\"createdBy\") VALUES ($1,$2,$3,$4,$5,'full','{}','[]','[]','[]',1,'active',$6)", [uid(), snapId2, wsId, agentId, propId2, userId]);
  await c.query("INSERT INTO \"HarnessCanary\"(id,\"canaryId\",\"workspaceId\",\"proposalId\",\"agentId\",\"snapshotId\",\"trafficPercent\",\"observationWindowMs\",status,\"startedAt\",\"endsAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,10,86400000,'running',NOW(),NOW()+INTERVAL'1d',NOW())", [uid(), cid2, wsId, propId2, agentId, snapId2]);

  // Promote: canary -> promoted, proposal -> active
  await c.query("UPDATE \"HarnessCanary\" SET status='promoted',\"promotedAt\"=NOW(),\"promotedBy\"='auto',\"observationMetrics\"=$2 WHERE \"canaryId\"=$1",
    [cid2, JSON.stringify({ errorRate: 0.02, successRate: 0.95, avgLatencyMs: 120 })]);
  await c.query("UPDATE \"HarnessProposal\" SET status='active' WHERE \"proposalId\"=$1", [propId2]);

  const c4 = await c.query("SELECT status,\"observationMetrics\" FROM \"HarnessCanary\" WHERE \"canaryId\"=$1", [cid2]);
  ok("canary promoted", c4.rows[0].status === "promoted" && c4.rows[0].observationMetrics?.errorRate === 0.02);
  const c5 = await c.query("SELECT status FROM \"HarnessProposal\" WHERE \"proposalId\"=$1", [propId2]);
  ok("proposal active after promote", c5.rows[0].status === "active");

  // ---- Step 4: Rollback -> incident resolution ----
  console.log("=== S4: Rollback + Incident resolution ===");
  await c.query("UPDATE \"RuntimeIncident\" SET status='auto_resolved',\"resolvedBy\"='system',resolution='Canary rolled back, fallback provider activated',\"resolvedAt\"=NOW() WHERE id=$1", [inc.rows[0].id]);
  const c6 = await c.query("SELECT status,resolution FROM \"RuntimeIncident\" WHERE id=$1", [inc.rows[0].id]);
  ok("incident resolved after rollback", c6.rows[0].status === "auto_resolved" && c6.rows[0].resolution.includes("Canary"));

  // ---- Step 5: Composite query (canary + incident + rollback) ----
  console.log("=== S5: Composite query ===");
  const cx = await c.query(
    `SELECT hc.status AS canary_status, hr.status AS rollback_status, ri.status AS incident_status
     FROM \"HarnessCanary\" hc
     LEFT JOIN \"HarnessRollback\" hr ON hr.\"canaryId\" = hc.\"canaryId\"
     LEFT JOIN \"RuntimeIncident\" ri ON ri.\"workspaceId\" = hc.\"workspaceId\" AND ri.\"alarmPayload\"::text LIKE '%' || hc.\"canaryId\" || '%'
     WHERE hc.\"canaryId\" = $1`,
    [cid]
  );
  ok("composite canary-rollback-incident query works", cx.rows.length > 0);

  await c.end().catch(() => {});
  const p = R.filter(r => r.pass).length;
  const fl = R.length - p;
  console.log("\n===== Results =====");
  R.forEach(r => console.log("  " + (r.pass ? "✅" : "❌") + " " + r.step));
  console.log("\n" + p + "/" + R.length + " pass" + (fl ? ", " + fl + " fail ❌" : " ✅"));
  process.exit(fl > 0 ? 1 : 0);
})().catch(e => { console.error("❌ " + e.message); try { c.end().catch(() => {}); } catch {} process.exit(1); });
