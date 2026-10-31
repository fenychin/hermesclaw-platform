/**
 * 连接器全量冒烟（2026-10-31 UIRR #032）—— 真实代码路径（真实 DB 凭据 + 真实网络，
 * 无任何 mock）。每个已完成对话内执行通道的连接器调用其 verify/读动作一次：
 *   - PASS         真实连通（拿到数据）
 *   - UNCONFIGURED 凭据/端点未配置（通道完好，诚实报错——非缺陷）
 *   - FAIL         意外失败（需要修复）
 * 运行：node --import ./scripts/smoke/register.mjs --import tsx/esm scripts/smoke/run.mts
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 冒烟脚本位于 scripts/smoke/ 下：上跳两级才是 apps/web
const envDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
for (const f of [".env", ".env.local"]) {
  try {
    for (const line of readFileSync(join(envDir, f), "utf-8").split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && m[1] && m[2] !== undefined) process.env[m[1]] = m[2];
    }
  } catch {
    /* skip */
  }
}

const WS = "ws-admin";

interface SmokeRow {
  name: string;
  run: () => Promise<string>;
}

async function main() {
  const rows: SmokeRow[] = [];
  const add = (name: string, run: () => Promise<string>) => rows.push({ name, run });

  // ── Zoho Mail ──
  add("Zoho Mail（企业邮箱）", async () => {
    const { listZohoMailAccounts } = await import(
      "../../src/lib/server/connectors/zoho-mail-connector"
    );
    const r = await listZohoMailAccounts({ workspaceId: WS, connectorId: "18a7d196-e688-4bed-835f-3e856f774a9b" });
    return `账户数=${r.accounts.length}`;
  });
  // ── Zoho CRM（基线对比：28 模块）──
  add("Zoho CRM", async () => {
    const { listZohoCrmModules } = await import("../../src/lib/server/connectors/zoho-crm-connector");
    const r = await listZohoCrmModules({ workspaceId: WS, connectorId: "conn-real-zoho-crm" });
    return `模块数=${r.modules.length}（基线 28）`;
  });
  // ── HubSpot ──
  add("HubSpot", async () => {
    const { listHubSpotContacts } = await import("../../src/lib/server/connectors/hubspot-connector");
    const r = await listHubSpotContacts({ workspaceId: WS, connectorId: "conn-real-hubspot" });
    return `联系人数=${r.total}`;
  });
  // ── Gmail ──
  add("Gmail", async () => {
    const { getGmailProfile } = await import("../../src/lib/server/connectors/gmail-connector");
    const r = await getGmailProfile({ workspaceId: WS, connectorId: "conn-real-gmail" });
    return `邮箱=${r.emailAddress}`;
  });
  // ── Outlook ──
  add("Microsoft Graph (Outlook)", async () => {
    const { getOutlookProfile } = await import("../../src/lib/server/connectors/outlook-connector");
    const r = await getOutlookProfile({ workspaceId: WS, connectorId: "conn-real-outlook" });
    return `邮箱=${r.email}`;
  });
  // ── Slack ──
  add("Slack", async () => {
    const { verifySlackConnection } = await import("../../src/lib/server/connectors/slack-connector");
    const r = await verifySlackConnection({ workspaceId: WS, connectorId: "conn-real-slack" });
    return `团队=${r.team} 频道=${r.channels.length}`;
  });
  // ── Notion ──
  add("Notion", async () => {
    const { searchNotion } = await import("../../src/lib/server/connectors/notion-connector");
    const r = await searchNotion({ workspaceId: WS, connectorId: "conn-real-notion" });
    return `结果数=${r.resultCount}`;
  });
  // ── SendGrid ──
  add("SendGrid", async () => {
    const { verifySendGridConnection } = await import("../../src/lib/server/connectors/sendgrid-connector");
    const r = await verifySendGridConnection({ workspaceId: WS, connectorId: "conn-real-sendgrid" });
    return `scopes=${r.scopes.length}`;
  });
  // ── WhatsApp ──
  add("WhatsApp Bulk Sender", async () => {
    const { verifyWhatsAppConnection } = await import("../../src/lib/server/connectors/whatsapp-connector");
    const r = await verifyWhatsAppConnection({ workspaceId: WS, connectorId: "ws-admin:conn-whatsapp" });
    return `号码=${r.displayPhoneNumber ?? r.phoneNumberId} 质量=${r.qualityRating ?? "-"}`;
  });
  // ── Alibaba RFQ（凭据就绪性冒烟：签名调用须指定已订阅 API，这里验证凭据装载）──
  add("Alibaba RFQ 同步器", async () => {
    const { loadAlibabaRfqAuth } = await import("../../src/lib/server/connectors/alibaba-rfq-connector");
    const a = await loadAlibabaRfqAuth(WS, "ws-admin:conn-alibaba-rfq");
    return `AppKey=${a.appKey.slice(0, 4)}*** 端点就绪`;
  });
  // ── 自定义 API 族（7 个）──
  const customKinds: Array<[string, string, string]> = [
    ["物流运费跟踪器 (Flexport)", "logistics", "ws-admin:conn-logistics-tracker"],
    ["海关关税计算器", "customs-data", "ws-admin:conn-customs-data"],
    ["海关数据分析器", "customs-analytics", "ws-admin:conn-customs-analytics"],
    ["报价计算引擎", "price-engine", "ws-admin:conn-price-calculator"],
    ["多语种合同解析器", "doc-ai", "ws-admin:conn-contract-parser"],
    ["CRM 网关", "crm-gateway", "ws-admin:conn-crm"],
    ["邮件网关", "email-gateway", "ws-admin:conn-email"],
  ];
  for (const [name, kind, connectorId] of customKinds) {
    add(name, async () => {
      const { verifyCustomApi } = await import("../../src/lib/server/connectors/custom-api-connector");
      const r = await verifyCustomApi(kind as never, { workspaceId: WS, connectorId });
      return `HTTP ${r.httpStatus} 鉴权=${r.authVerdict}`;
    });
  }
  // ── 外贸邮件群发器（SendGrid 适配器复用 #031 执行器）──
  add("外贸邮件群发器 (SendGrid)", async () => {
    const { verifySendGridConnection } = await import("../../src/lib/server/connectors/sendgrid-connector");
    const r = await verifySendGridConnection({ workspaceId: WS, connectorId: "ws-admin:conn-email-blast" });
    return `scopes=${r.scopes.length}`;
  });

  // ── 执行并打印矩阵 ──
  const UNCONFIGURED = /未配置|尚未完成|请在连接器页|端点未配置|鉴权未配置|请先在/;
  let pass = 0;
  let unconfigured = 0;
  let fail = 0;
  console.log(
    `\n==== 连接器冒烟矩阵（真实代码路径：真实 DB 凭据 + 真实网络）==== env: DATABASE_URL=${Boolean(process.env.DATABASE_URL)} KEY=${Boolean(process.env.SECRETS_ENCRYPTION_KEY)}`,
  );
  for (const row of rows) {
    let status = "FAIL";
    let detail = "";
    try {
      detail = await row.run();
      status = "PASS";
      pass += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (UNCONFIGURED.test(message)) {
        status = "UNCONFIGURED";
        unconfigured += 1;
        detail = message.slice(0, 90);
      } else {
        fail += 1;
        detail = message.slice(0, 90);
      }
    }
    console.log(`[${status.padEnd(12)}] ${row.name} :: ${detail}`);
  }
  console.log(`\n合计：PASS=${pass} UNCONFIGURED=${unconfigured} FAIL=${fail}`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("冒烟脚本异常:", err);
  process.exit(1);
});
