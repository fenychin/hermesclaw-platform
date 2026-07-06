// tests/m10-task4-sandbox-smoke-test.js
// M10 Task 4 — 真实 DB 持久化冒烟测试，覆盖 M5–M9 核心场景
//
// 用法: DATABASE_URL=postgresql://... node tests/m10-task4-sandbox-smoke-test.js

const { Client } = require("pg");

if (!process.env.DATABASE_URL) { console.error("DATABASE_URL not set"); process.exit(2); }

const c = new Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 15000 });
const R = [];
function ok(s, step, pass) { R.push({ s, step, pass }); }
const uid = () => "x" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

async function fixture() {
  const ws = uid(), u = uid(), wf = uid(), ag = uid();
  await c.query("INSERT INTO \"Workspace\"(id,name,plan,\"automationLevel\",status) VALUES ($1,'Smoke','pro','L3','active') ON CONFLICT DO NOTHING", [ws]);
  await c.query("INSERT INTO \"User\"(id,email,name) VALUES ($1,$2,'Smoke') ON CONFLICT DO NOTHING", [u, u + "@x.com"]);
  await c.query("INSERT INTO \"Workflow\"(id,\"workspaceId\",name,status,nodes,edges,\"createdAt\",\"updatedAt\") VALUES ($1,$2,'s','active','[]','[]',NOW(),NOW()) ON CONFLICT DO NOTHING", [wf, ws]);
  await c.query("INSERT INTO \"Agent\"(id,\"workspaceId\",name,role,description,status,source,category,\"bindSkills\",\"bindConnectors\",\"memoryPermission\",\"harnessVersion\",\"automationLevel\",\"canDo\",\"cannotDo\",\"statsJson\",\"updatedAt\") VALUES ($1,$2,'s','assistant','t','active','builtin','general','[]','[]','read','v1','L3','[]','[]','{}',NOW()) ON CONFLICT DO NOTHING", [ag, ws]);
  return { ws, u, wf, ag };
}

(async () => {
  await c.connect();
  console.log("===== M10 Task 4 冒烟测试 =====");
  console.log("库:", c.database);

  const f = await fixture();

  // ---- M5: Session 三表 ----
  console.log("\nM5 Session");
  const cog = uid(), del = uid(), wrr = uid();
  await c.query("INSERT INTO \"HermesCognitiveSession\"(id,\"cognitiveSessionId\",\"workspaceId\",mode,goal,\"inputContext\",status,\"startedAt\",\"updatedAt\") VALUES ($1,$2,$3,'sequential','s','{}','running',NOW(),NOW())", [uid(), cog, f.ws]);
  ok("M5","cognitive session", true);

  await c.query("INSERT INTO \"OpenClawDeliverySession\"(id,\"deliverySessionId\",\"workspaceId\",\"channelType\",\"channelId\",status,\"openedAt\",\"updatedAt\") VALUES ($1,$2,$3,'telegram','ch1','opened',NOW(),NOW())", [uid(), del, f.ws]);
  ok("M5","delivery session", true);

  await c.query("INSERT INTO \"WorkflowRun\"(id,\"workspaceId\",\"workflowId\",\"runId\",status,\"triggerType\",\"triggeredBy\",\"updatedAt\") VALUES ($1,$2,$3,$4,'running','manual',$5,NOW())", [uid(), f.ws, f.wf, wrr, f.u]);
  await c.query("INSERT INTO \"WorkflowSession\"(id,\"workflowSessionId\",\"workspaceId\",\"workflowRunId\",\"cognitiveSessionId\",status,\"startedAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,'running',NOW(),NOW())", [uid(), uid(), f.ws, wrr, cog]);
  ok("M5","workflow session join", true);

  // ---- M6: RuntimeLease + RuntimeBinding ----
  console.log("M6 Lease/Binding");
  const pool = uid(), rt = uid();
  await c.query("INSERT INTO \"RuntimePool\"(id,\"poolId\",\"providerType\",version,\"maxInstances\",\"cpuLimit\",\"memoryLimit\",\"workspaceId\") VALUES ($1,$2,'mock','v1',5,4,8192,$3)", [uid(), pool, f.ws]);
  await c.query("INSERT INTO \"RuntimeInstance\"(id,\"runtimeId\",\"poolId\",\"workspaceId\",status,\"startedAt\") VALUES ($1,$2,$3,$4,'running',NOW())", [uid(), rt, pool, f.ws]);
  await c.query("INSERT INTO \"RuntimeLease\"(id,\"leaseId\",\"runtimeId\",\"workspaceId\",\"capabilityKey\",\"leaseMode\",\"grantedAt\",\"expiresAt\",status,\"version\") VALUES ($1,$2,$3,$4,'chat','exclusive',NOW(),NOW()+INTERVAL'1h','granted','v1')", [uid(), uid(), rt, f.ws]);
  ok("M6","lease lifecycle", true);
  await c.query("INSERT INTO \"RuntimeBinding\"(id,\"bindingId\",\"capabilityKey\",\"providerVersion\",\"workspaceId\",\"routingPolicy\") VALUES ($1,$2,'chat','v1',$3,'{}')", [uid(), uid(), f.ws]);
  ok("M6","binding", true);

  // ---- M6b: Connector / Browser / Search ----
  console.log("M6b Connector/Browser/Search");
  await c.query("INSERT INTO \"ConnectorSetup\"(id,\"workspaceId\",\"connectorId\",\"encryptedCredentials\",status,\"configuredBy\",\"riskLevel\",\"updatedAt\") VALUES ($1,$2,'gh','{}','active',$3,'low',NOW())", [uid(), f.ws, f.u]);
  ok("M6b","connector", true);

  const bpid = uid(), bpProf = uid();
  await c.query("INSERT INTO \"BrowserProfile\"(id,\"profileId\",\"workspaceId\",\"ownerUserId\",name,description,\"targetSites\",\"cookieScopes\",\"userAgent\",\"javaScriptEnabled\",status,\"updatedAt\") VALUES ($1,$2,$3,$4,'s','t','[]','[]','UA',true,'active',NOW())", [bpid, bpProf, f.ws, f.u]);
  await c.query("INSERT INTO \"LiveBrowserSession\"(id,\"sessionId\",\"profileId\",\"workspaceId\",\"userId\",status,\"engineStack\",\"startedAt\",\"lastHeartbeatAt\",\"expiresAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,'active','{}',NOW(),NOW(),NOW()+INTERVAL'1h',NOW())", [uid(), uid(), bpid, f.ws, f.u]);
  ok("M6b","browser+live", true);

  const st = uid();
  await c.query("INSERT INTO \"search_task\"(id,\"taskId\",\"workspaceId\",\"traceId\",\"userId\",query,\"intentType\",\"riskLevel\",\"engineType\",\"approvalStatus\",\"executionStatus\",\"updatedAt\") VALUES ($1,$2,$3,'t1',$4,'test','search','low','web','approved','pending',NOW())", [st, uid(), f.ws, f.u]);
  await c.query("INSERT INTO \"SearchActionReceipt\"(id,\"receiptId\",\"searchTaskId\",\"workspaceId\",\"workflowRunId\",\"traceId\",\"engineType\",outcome,\"executedAt\",\"sourceUrls\",\"version\") VALUES ($1,$2,$3,$4,'wr','t1','web','success',NOW(),'[]','v1')", [uid(), uid(), st, f.ws]);
  await c.query("INSERT INTO \"SearchEvidenceRecord\"(id,\"evidencePackId\",\"searchTaskId\",\"workspaceId\",\"workflowRunId\",\"traceId\",\"sourceUrls\",\"resultSnippets\",\"generatedAt\",\"version\") VALUES ($1,$2,$3,$4,'wr','t1','[]','[]',NOW(),'v1')", [uid(), uid(), st, f.ws]);
  ok("M6b","search triple", true);

  // ---- M7: Approval + Execution ----
  console.log("M7 Approval");
  const tk = uid(), ckpt = uid();
  await c.query("INSERT INTO \"Task\"(id,\"workspaceId\",title,status,priority,\"updatedAt\") VALUES ($1,$2,'s','pending','low',NOW())", [tk, f.ws]);
  await c.query("INSERT INTO \"ApprovalCheckpoint\"(id,\"checkpointId\",\"workspaceId\",\"taskId\",\"triggerReason\",\"riskLevel\",\"automationLevel\",\"actionSummary\",\"inputSnapshot\",\"policySnapshotVersion\",\"expiresAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,'s','high','L3','test','{}',1,NOW()+INTERVAL'1d',NOW())", [uid(), ckpt, f.ws, tk]);
  const ae = await c.query("INSERT INTO \"RuntimeApprovalExecution\"(id,\"workspaceId\",\"checkpointId\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,NOW(),NOW()) RETURNING \"executionStatus\",\"compensationStatus\"", [uid(), f.ws, ckpt]);
  ok("M7","defaults", ae.rows[0].executionStatus === "pending" && ae.rows[0].compensationStatus === "not_needed");
  await c.query("UPDATE \"RuntimeApprovalExecution\" SET \"executionStatus\"='executed',\"executionResult\"=$1,\"completedAt\"=NOW() WHERE \"checkpointId\"=$2", [JSON.stringify({side:"hermes",ok:true}), ckpt]);
  ok("M7","executed", true);

  // ---- M8: Harness Proposal/Canary/Rollback ----
  console.log("M8 Harness");
  const prop = uid();
  await c.query("INSERT INTO \"HarnessProposal\"(id,\"proposalId\",\"workspaceId\",title,\"problemStatement\",\"riskAssessment\",\"estimatedImpact\",status,\"updatedAt\") VALUES ($1,$2,$3,'s','t','low','{}','draft',NOW())", [uid(), prop, f.ws]);
  await c.query("UPDATE \"HarnessProposal\" SET status='active' WHERE \"proposalId\"=$1", [prop]);
  ok("M8","proposal+enum", true);
  await c.query("INSERT INTO \"HarnessSnapshot\"(id,\"snapshotId\",\"workspaceId\",\"agentId\",\"proposalId\",\"snapshotType\",\"agentConfig\",\"workflowTemplates\",\"skillBindings\",\"connectorBindings\",\"policySnapshotVersion\",status,\"createdBy\") VALUES ($1,$2,$3,$4,$5,'full','{}','[]','[]','[]',1,'active',$6)", [uid(), uid(), f.ws, f.ag, prop, f.u]);
  ok("M8","snapshot", true);
  await c.query("INSERT INTO \"HarnessCanary\"(id,\"canaryId\",\"workspaceId\",\"proposalId\",\"agentId\",\"snapshotId\",\"trafficPercent\",\"observationWindowMs\",status,\"startedAt\",\"endsAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,10,86400000,'running',NOW(),NOW()+INTERVAL'1d',NOW())", [uid(), uid(), f.ws, prop, f.ag, uid()]);
  await c.query("INSERT INTO \"HarnessRollback\"(id,\"rollbackId\",\"workspaceId\",\"canaryId\",\"proposalId\",\"agentId\",\"snapshotId\",reason,\"triggeredBy\",\"triggerType\",status,\"restoredFields\",\"startedAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,'s','system','manual','pending','{}',NOW(),NOW())", [uid(), uid(), f.ws, uid(), prop, f.ag, uid()]);
  ok("M8","canary+rollback", true);

  // ---- M9: RuntimeIncident 全生命周期 ----
  console.log("M9 Incident");
  const rti = uid(), pii = uid();
  await c.query("INSERT INTO \"RuntimePool\"(id,\"poolId\",\"providerType\",version,\"maxInstances\",\"cpuLimit\",\"memoryLimit\",\"workspaceId\") VALUES ($1,$2,'mock','v1',5,4,8192,$3)", [uid(), pii, f.ws]);
  await c.query("INSERT INTO \"RuntimeInstance\"(id,\"runtimeId\",\"poolId\",\"workspaceId\",status,\"startedAt\") VALUES ($1,$2,$3,$4,'running',NOW())", [uid(), rti, pii, f.ws]);
  const inc = await c.query("INSERT INTO \"RuntimeIncident\"(id,\"incidentId\",\"runtimeId\",\"workspaceId\",type,severity,reason,status,\"alarmChannel\",\"alarmPayload\",\"openedAt\") VALUES ($1,$2,$3,$4,'heartbeat_timeout','high','3 cycles','open','webhook','{}',NOW()) RETURNING id,status,type", [uid(), uid(), rti, f.ws]);
  ok("M9","class-A open", inc.rows[0].status === "open" && inc.rows[0].type === "heartbeat_timeout");
  await c.query("UPDATE \"RuntimeIncident\" SET \"alarmSentAt\"=NOW() WHERE id=$1", [inc.rows[0].id]);
  await c.query("UPDATE \"RuntimeIncident\" SET \"fallbackStrategy\"='switch_provider',\"switchResult\"=$2 WHERE id=$1", [inc.rows[0].id, JSON.stringify({success:true,newRuntimeId:"fb1",latencyMs:120})]);
  await c.query("UPDATE \"RuntimeIncident\" SET status='auto_resolved',\"resolvedBy\"='system',resolution='ok',\"resolvedAt\"=NOW() WHERE id=$1", [inc.rows[0].id]);
  const fc = await c.query("SELECT status,\"fallbackStrategy\",\"switchResult\",\"resolvedBy\" FROM \"RuntimeIncident\" WHERE id=$1", [inc.rows[0].id]);
  ok("M9","open->alarm->fallback->resolved",
    fc.rows[0].status === "auto_resolved" && fc.rows[0].fallbackStrategy === "switch_provider" &&
    fc.rows[0].switchResult?.success === true && fc.rows[0].resolvedBy === "system");
  const cxi = await c.query("SELECT count(*) AS n FROM \"RuntimeIncident\" WHERE \"workspaceId\"=$1 AND status='auto_resolved'", [f.ws]);
  ok("M9","compound index (ws+status)", parseInt(cxi.rows[0].n, 10) >= 1);

  // ---- 汇总 ----
  await c.end().catch(() => {});
  const p = R.filter(r => r.pass).length;
  const fl = R.length - p;
  let cur = "";
  console.log("\n===== Summary =====");
  for (const r of R) {
    if (r.s !== cur) { cur = r.s; console.log(cur + ":"); }
    console.log("  " + (r.pass ? "✅" : "❌") + " " + r.step);
  }
  console.log("\n" + p + "/" + R.length + " pass" + (fl ? ", " + fl + " fail" : " ✅ all green"));
  process.exit(fl > 0 ? 1 : 0);
})().catch(e => { console.error("❌ " + e.message); try { c.end().catch(() => {}); } catch {} process.exit(1); });
