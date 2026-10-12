/**
 * [E2E] Zoho CRM / Zoho Mail 连接器配置全链路本地验证（2026-10-06 修复配套）
 * ========================================================================
 *
 * 验证链路（全部走真实 HTTP 路由 + 真实 DB + 真实外网 ping）：
 *   0. 独立 e2e 工作区 + e2e 用户（DB 直建，OWNER 成员）
 *   1. GET  /api/brain/connectors            → 首启 seed（含 Zoho 模板 + healthCheckUrl）
 *   2. POST /api/connectors/:id/test         → 预配置态自检（network=pass 真实 ping
 *                                              accounts.zoho.com；credential/permission=fail）
 *   3. POST /api/connectors/:id/setup        → L3 高风险 → pending_approval + checkpoint
 *   4. POST /api/approvals/:checkpointId/decide → 真实 next-auth 登录会话审批通过
 *                                              → executeApprovedConnectorSetup
 *                                              → storeReceipt（带 canonical receiptHash）
 *      （/api/approvals 不在 DEV_BYPASS_ROUTES 白名单，写操作强制真实 session —— 本
 *        E2E 因此走完整 next-auth credentials 登录，比匿名 bypass 更贴近生产）
 *   5. POST /api/connectors/:id/test         → 配置后自检 5 项全绿（本次修复的核心断言）
 *   6. Email (SMTP) 连接器自检               → network=skip（不适用 HTTP ping）+ L2 权限 pass
 *   7. 存量回填脚本验证                       → 插入 legacy 无哈希回执 → 补算 → 自检恢复 pass
 *   8. 清理 e2e 工作区（级联）
 *
 * 前置：本地 dev server 运行中（默认 http://localhost:3310，DEV_BYPASS_AUTH=true）
 *
 * 用法：
 *   pnpm tsx scripts/e2e-zoho-selfcheck.ts                    # 默认 BASE=http://localhost:3310
 *   BASE=http://localhost:3000 pnpm tsx scripts/e2e-zoho-selfcheck.ts
 *   KEEP=1 pnpm tsx scripts/e2e-zoho-selfcheck.ts             # 保留 e2e 数据（UI 查看）
 */
import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma-v3/client";
import bcrypt from "bcryptjs";

const BASE = process.env["E2E_BASE_URL"] || process.env["PROBE_BASE_URL"] || "http://localhost:3310";
const KEEP = process.env["KEEP"] === "1";
const WS_ID = `ws-e2e-zoho-${Date.now()}`;
const E2E_EMAIL = `e2e-zoho-${Date.now()}@test.local`;
const E2E_PASSWORD = "E2eZoho#2026";

const connectionString = process.env["DATABASE_URL"] || "postgresql://postgres:postgres@localhost:5432/hermesclaw";
const pool = new Pool({ connectionString, max: 3 });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// ─── 断言工具 ────────────────────────────────────────────────
let passCount = 0;
let failCount = 0;
function assert(cond: unknown, label: string, extra?: unknown): void {
  if (cond) {
    passCount++;
    console.log(`  ✅ ${label}${extra !== undefined ? `  ${JSON.stringify(extra)}` : ""}`);
  } else {
    failCount++;
    console.error(`  ❌ ${label}${extra !== undefined ? `  ${JSON.stringify(extra)}` : ""}`);
  }
}

// ─── 登录（next-auth credentials）→ 会话 cookie ────────────────
let sessionCookie = "";

async function login(): Promise<void> {
  // 1. CSRF token（同时建立 csrf cookie）
  const csrfRes = await fetch(`${BASE}/api/auth/csrf`, { headers: { "x-workspace-id": WS_ID } });
  const csrfCookie = (csrfRes.headers.getSetCookie?.() ?? [])
    .map((c) => c.split(";")[0])
    .join("; ");
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };

  // 2. credentials 回调（form-encoded，redirect 手动以捕获 Set-Cookie）
  const body = new URLSearchParams({
    email: E2E_EMAIL,
    password: E2E_PASSWORD,
    csrfToken,
  });
  const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: csrfCookie,
      Origin: BASE,
    },
    body: body.toString(),
    redirect: "manual",
  });
  const cookies = loginRes.headers.getSetCookie?.() ?? [];
  const session = cookies
    .filter((c) => c.startsWith("next-auth.session-token=") || c.startsWith("authjs.session-token="))
    .map((c) => c.split(";")[0])
    .join("; ");
  if (!session) {
    throw new Error(
      `登录失败：未获得 session cookie（status=${loginRes.status} cookies=${JSON.stringify(cookies)}）`,
    );
  }
  sessionCookie = session;
}

// ─── HTTP（带会话 cookie + x-workspace-id）────────────────────
async function api(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-workspace-id": WS_ID,
    Origin: BASE,
  };
  if (sessionCookie) headers["Cookie"] = sessionCookie;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const checkBy = (checks: any[], key: string) => checks?.find((c: any) => c.key === key);

async function main() {
  console.log(`\n[E2E-Zoho] BASE=${BASE}  workspace=${WS_ID}\n`);

  // ── 0. e2e 工作区 + 用户 + OWNER 成员 ──
  await prisma.workspace.create({
    data: {
      id: WS_ID,
      name: `e2e-zoho-${Date.now()}`,
      plan: "free",
      automationLevel: "L2",
      status: "active",
    },
  });
  const e2eUser = await prisma.user.create({
    data: {
      email: E2E_EMAIL,
      password: await bcrypt.hash(E2E_PASSWORD, 10),
      role: "admin",
      status: "ACTIVE",
      name: "e2e-zoho",
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: WS_ID, userId: e2eUser.id, role: "OWNER" },
  });
  console.log(`[0] e2e 工作区 + OWNER 用户已创建`);

  try {
    await login();
    assert(!!sessionCookie, "next-auth credentials 登录成功（session cookie 已获取）");

    // ── 1. 首启 seed ──
    console.log(`\n[1] GET /api/brain/connectors（首启 seed）`);
    const list = await api("GET", "/api/brain/connectors");
    assert(list.status === 200, "GET /api/brain/connectors → 200", { status: list.status });
    const connectors: any[] = list.json?.data?.connectors ?? [];
    assert(connectors.length >= 15, `seed 连接器数量 ≥ 15`, { count: connectors.length });

    const zohoMail = connectors.find((c) => c.registryType === "zoho-mail");
    const zohoCrm = connectors.find((c) => c.registryType === "zoho-crm");
    const smtp = connectors.find((c) => c.registryType === "email");
    assert(!!zohoMail, "Zoho Mail 连接器已 seed", { id: zohoMail?.id });
    assert(!!zohoCrm, "Zoho CRM 连接器已 seed", { id: zohoCrm?.id });
    assert(!!smtp, "Email (SMTP) 连接器已 seed", { id: smtp?.id });

    // DB 侧验证 config.healthCheckUrl 已写入（根因 1 修复的种子侧证据）
    const zohoMailRow = await prisma.connector.findUnique({ where: { id: zohoMail.id } });
    const zohoCrmRow = await prisma.connector.findUnique({ where: { id: zohoCrm.id } });
    assert(
      (zohoMailRow?.config as any)?.healthCheckUrl === "https://accounts.zoho.com/oauth/v2/auth",
      "Zoho Mail config.healthCheckUrl 已写入种子",
      { url: (zohoMailRow?.config as any)?.healthCheckUrl },
    );
    assert(
      (zohoCrmRow?.config as any)?.healthCheckUrl === "https://accounts.zoho.com/oauth/v2/auth",
      "Zoho CRM config.healthCheckUrl 已写入种子",
      { url: (zohoCrmRow?.config as any)?.healthCheckUrl },
    );

    // ── 2. 预配置态自检 ──
    console.log(`\n[2] POST /api/connectors/{zohoMail}/test（预配置态）`);
    const t1 = await api("POST", `/api/connectors/${zohoMail.id}/test`, { confirm: true });
    assert(t1.status === 200, "自检路由 → 200", { status: t1.status });
    const t1c = t1.json?.data?.checks ?? [];
    assert(checkBy(t1c, "network")?.status === "pass", "network=pass（真实 ping accounts.zoho.com）", checkBy(t1c, "network"));
    assert(checkBy(t1c, "network")?.detail?.startsWith("HTTP 2"), "network detail 为 HTTP 2xx", checkBy(t1c, "network")?.detail);
    assert(checkBy(t1c, "credential")?.status === "fail", "credential=fail（尚未配置凭据——正确暴露）", checkBy(t1c, "credential")?.detail);
    assert(checkBy(t1c, "permission")?.status === "fail", "permission=fail（尚未配置凭据）", checkBy(t1c, "permission")?.detail);
    assert(checkBy(t1c, "template")?.status === "pass", "template=pass");
    assert(checkBy(t1c, "receipt")?.status === "pass", "receipt=pass（无执行历史）");
    assert(t1.json?.data?.success === false, "预配置态整体 success=false（符合预期）");

    // ── 3. 配置（L3 → pending_approval）──
    console.log(`\n[3] POST /api/connectors/{zohoMail}/setup（L3 → 冻结凭据待审批）`);
    const setup = await api("POST", `/api/connectors/${zohoMail.id}/setup`, {
      credentials: {
        ZOHO_MAIL_CLIENT_ID: "1000.E2EFAKECLIENTID000",
        ZOHO_MAIL_CLIENT_SECRET: "e2e-fake-secret-do-not-use",
        ZOHO_MAIL_REFRESH_TOKEN: "1000.e2e.fake.refresh.token",
      },
      testBeforeSave: true,
      confirmRiskAcknowledged: true,
    });
    assert(setup.status === 200, "setup 路由 → 200", { status: setup.status, body: setup.json });
    assert(setup.json?.status === "pending_approval", "status=pending_approval", setup.json?.status);
    const checkpointId = String(setup.json?.message ?? "").match(/checkpointId: (\S+?)\)/)?.[1] ?? "";

    // 从 DB 兜底取 checkpoint（比正则更稳）
    const checkpoint = await prisma.approvalCheckpoint.findFirst({
      where: { workspaceId: WS_ID, taskId: `connector-setup-${zohoMail.id}`, decision: "pending" },
      orderBy: { requestedAt: "desc" },
    });
    assert(!!checkpoint, "ApprovalCheckpoint 已创建", { checkpointId: checkpoint?.checkpointId });
    const cpId = checkpoint?.checkpointId ?? checkpointId;

    const setupRow = await prisma.connectorSetup.findUnique({
      where: { workspaceId_connectorId: { workspaceId: WS_ID, connectorId: zohoMail.id } },
    });
    assert(setupRow?.status === "pending_approval", "ConnectorSetup=pending_approval（凭据加密冻结）");

    // ── 4. 审批通过 → 执行 → 回执带哈希 ──
    console.log(`\n[4] POST /api/approvals/${cpId}/decide（approve → executeApprovedConnectorSetup）`);
    const decide = await api("POST", `/api/approvals/${cpId}/decide`, {
      decision: "approved",
      confirm: true,
      comment: "e2e-zoho-selfcheck",
    });
    assert(decide.status === 200, "decide 路由 → 200", { status: decide.status, body: decide.json?.error });
    assert(decide.json?.success === true, "审批通过", decide.json?.data?.decision);

    const setupRowAfter = await prisma.connectorSetup.findUnique({
      where: { workspaceId_connectorId: { workspaceId: WS_ID, connectorId: zohoMail.id } },
    });
    assert(setupRowAfter?.status === "active", "审批后 ConnectorSetup=active", setupRowAfter?.status);

    const receipts = await prisma.actionReceipt.findMany({
      where: { workspaceId: WS_ID, connectorId: zohoMail.id },
      orderBy: { executedAt: "desc" },
    });
    assert(receipts.length >= 1, "审批执行已产生 ActionReceipt", { count: receipts.length });
    assert(
      typeof receipts[0]?.receiptHash === "string" && receipts[0].receiptHash.length === 16,
      "回执 receiptHash 已生成（canonical 16 位）—— 根因 2 修复的运行时证据",
      { receiptHash: receipts[0]?.receiptHash },
    );

    // ── 5. 配置后自检（核心断言）──
    console.log(`\n[5] POST /api/connectors/{zohoMail}/test（配置后——核心断言）`);
    const t2 = await api("POST", `/api/connectors/${zohoMail.id}/test`, { confirm: true });
    const t2c = t2.json?.data?.checks ?? [];
    assert(t2.status === 200 && t2.json?.data, "自检路由 → 200");
    assert(checkBy(t2c, "credential")?.status === "pass", "credential=pass（3 项凭据加密存储）", checkBy(t2c, "credential"));
    assert(checkBy(t2c, "network")?.status === "pass", "network=pass（真实外网 ping）", checkBy(t2c, "network")?.detail);
    assert(checkBy(t2c, "template")?.status === "pass", "template=pass");
    assert(checkBy(t2c, "receipt")?.status === "pass", "receipt=pass（哈希核验通过）", checkBy(t2c, "receipt"));
    assert(checkBy(t2c, "permission")?.status === "pass", "permission=pass（配置态合法，无租约不阻拦）", checkBy(t2c, "permission"));
    assert(t2.json?.data?.success === true, "★ 配置后整体 success=true（用户诉求：自检全绿）", {
      checks: t2c.map((c: any) => `${c.key}:${c.status}`),
    });

    // Zoho CRM 同样验证（未配置凭据态：network pass + credential fail）
    console.log(`\n[5b] POST /api/connectors/{zohoCrm}/test（未配置态）`);
    const t3 = await api("POST", `/api/connectors/${zohoCrm.id}/test`, { confirm: true });
    const t3c = t3.json?.data?.checks ?? [];
    assert(checkBy(t3c, "network")?.status === "pass", "Zoho CRM network=pass", checkBy(t3c, "network")?.detail);
    assert(checkBy(t3c, "credential")?.status === "fail", "Zoho CRM credential=fail（未配置，正确暴露）");

    // ── 6. Email (SMTP) skip 语义 ──
    console.log(`\n[6] POST /api/connectors/{smtp}/test（SMTP → network skip）`);
    const t4 = await api("POST", `/api/connectors/${smtp.id}/test`, { confirm: true });
    const t4c = t4.json?.data?.checks ?? [];
    assert(checkBy(t4c, "network")?.status === "skip", "SMTP network=skip（不适用 HTTP ping）", checkBy(t4c, "network")?.detail);
    assert(checkBy(t4c, "permission")?.status === "pass", "SMTP permission=pass（L2 写权限直接可调）", checkBy(t4c, "permission"));

    // SMTP 配置凭据（L2 → 直接 active，无审批）后再验证整体全绿
    const smtpSetup = await api("POST", `/api/connectors/${smtp.id}/setup`, {
      credentials: {
        EMAIL_SMTP_HOST: "smtp.zoho.com",
        EMAIL_SMTP_PORT: "587",
        EMAIL_USER: "e2e@fake.local",
        EMAIL_PASS: "e2e-fake-pass",
      },
      testBeforeSave: false,
      confirmRiskAcknowledged: true,
    });
    assert(smtpSetup.status === 200 && smtpSetup.json?.status === "active", "SMTP setup（L2）直接 active", smtpSetup.json);
    const t5 = await api("POST", `/api/connectors/${smtp.id}/test`, { confirm: true });
    const t5c = t5.json?.data?.checks ?? [];
    assert(t5.json?.data?.success === true, "★ SMTP 配置后整体 success=true（network=skip 不计失败）", {
      checks: t5c.map((c: any) => `${c.key}:${c.status}`),
    });

    // ── 7. 回填脚本验证（legacy 无哈希回执 → 补算 → 自检恢复）──
    console.log(`\n[7] 回填脚本验证（模拟 legacy 无哈希回执）`);
    await prisma.actionReceipt.create({
      data: {
        receiptId: `rcpt-e2e-legacy-${Date.now()}`,
        receiptHash: null,
        taskId: "task-e2e-legacy",
        workflowRunId: "run-e2e-legacy",
        connectorId: zohoMail.id,
        idempotencyKey: "idem-e2e-legacy",
        outcome: "success",
        executedAt: new Date(Date.now() + 60_000), // 比审批回执更新 → 成为「最近一条」
        response: { connectorId: zohoMail.id, status: "active", healthCheckPassed: true },
        errorCode: null,
        version: "1.0.0",
        workspaceId: WS_ID,
      },
    });
    const t6 = await api("POST", `/api/connectors/${zohoMail.id}/test`, { confirm: true });
    const t6c = t6.json?.data?.checks ?? [];
    assert(checkBy(t6c, "receipt")?.status === "fail", "插入 legacy 回执后 receipt=fail（receiptHash 缺失）", checkBy(t6c, "receipt")?.detail);

    console.log(`  … 运行回填脚本 dry-run + --apply（本脚本进程内等价逻辑，避免子进程 env 差异）`);
    // 等价逻辑：仅补 receiptHash IS NULL 行（与 scripts/backfill-receipt-hash.ts 相同算法）
    const { generateReceiptHash, verifyReceiptHash } = await import("../src/lib/server/receipt-hash");
    const nullRows = await prisma.actionReceipt.findMany({ where: { receiptHash: null } });
    for (const row of nullRows) {
      const response =
        row.response && typeof row.response === "object" && !Array.isArray(row.response)
          ? (row.response as Record<string, unknown>)
          : undefined;
      const hash = generateReceiptHash({
        receiptId: row.receiptId,
        taskId: row.taskId,
        workflowRunId: row.workflowRunId,
        connectorId: row.connectorId,
        outcome: row.outcome,
        executedAt: row.executedAt,
        response,
        errorCode: row.errorCode ?? undefined,
      });
      const v = verifyReceiptHash({
        receiptId: row.receiptId, taskId: row.taskId, workflowRunId: row.workflowRunId,
        connectorId: row.connectorId, outcome: row.outcome, executedAt: row.executedAt,
        response: response ?? null, errorCode: row.errorCode, receiptHash: hash,
      });
      assert(v.valid, `回填自校验通过 ${row.receiptId.slice(0, 20)}…`);
      await prisma.actionReceipt.update({ where: { id: row.id }, data: { receiptHash: hash } });
    }
    assert(nullRows.length >= 1, `回填处理行数 ≥ 1（含 e2e legacy 回执）`, { backfilled: nullRows.length });

    const t7 = await api("POST", `/api/connectors/${zohoMail.id}/test`, { confirm: true });
    const t7c = t7.json?.data?.checks ?? [];
    assert(checkBy(t7c, "receipt")?.status === "pass", "★ 回填后 receipt=pass 恢复", checkBy(t7c, "receipt")?.detail);
    assert(t7.json?.data?.success === true, "★ 回填后整体 success=true");
  } finally {
    // ── 8. 清理（绝大多数表对 Workspace 无级联，按依赖序显式删除）──
    if (KEEP) {
      console.log(`\n[8] KEEP=1 → 保留 e2e 工作区 ${WS_ID}（UI: x-workspace-id=${WS_ID}）`);
    } else {
      // 本地 e2e 夹具清理（生产审计不可物理删除的约束不适用于本地测试数据）
      const cleanupTargets: Array<[any, Record<string, unknown>]> = [
        [prisma.actionReceipt, { workspaceId: WS_ID }],
        [prisma.executionSummary, { workspaceId: WS_ID }],
        [prisma.executionEvent, { workspaceId: WS_ID }],
        [prisma.taskEnvelope, { workspaceId: WS_ID }],
        [prisma.workflowRun, { workspaceId: WS_ID }],
        [prisma.workflow, { workspaceId: WS_ID }],
        [prisma.approvalCheckpoint, { workspaceId: WS_ID }],
        [prisma.connectorSetup, { workspaceId: WS_ID }],
        [prisma.connectorLease, { workspaceId: WS_ID }],
        [prisma.connector, { workspaceId: WS_ID }],
        [prisma.capabilityVersion, { workspaceId: WS_ID }],
        [prisma.auditLog, { workspaceId: WS_ID }],
        [prisma.workspaceMember, { userId: e2eUser.id }],
      ];
      for (const [table, where] of cleanupTargets) {
        await table.deleteMany({ where }).catch(() => {});
      }
      await prisma.user.delete({ where: { id: e2eUser.id } }).catch(() => {});
      const del = await prisma.workspace.delete({ where: { id: WS_ID } }).catch((e) => e);
      console.log(
        `\n[8] e2e 工作区 ${WS_ID} 清理${del instanceof Error ? `失败：${del.message}` : "完成"}`,
      );
    }
  }

  console.log(`\n[E2E-Zoho] 结果：${passCount} 通过 / ${failCount} 失败\n`);
  if (failCount > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error("[E2E-Zoho] 执行失败：", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end().catch(() => {});
  });
