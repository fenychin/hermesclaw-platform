/**
 * 创建一条 ISSUED 测试 token 验证 rawTokenEncrypted 字段在新建时正确写入
 *
 * 复用现成的"47 进行中"campaign（如果存在 ACTIVE），或创建新 campaign
 *
 * 运行：node apps/web/scripts/seed-test-invite-token.cjs
 */
const path = require("path");
process.chdir(path.resolve(__dirname, ".."));
// 加载 .env / .env.local
require("dotenv").config({ path: path.resolve(process.cwd(), ".env") });
require("dotenv").config({
  path: path.resolve(process.cwd(), ".env.local"),
  override: true,
});
console.error("[seed-debug] cwd:", process.cwd());
console.error("[seed-debug] __dirname:", __dirname);
console.error("[seed-debug] .env.local path:", path.resolve(process.cwd(), ".env.local"));
console.error("[seed-debug] KEY:", process.env.INVITE_RECIPIENT_KEY?.slice(0, 20));
console.error("[seed-debug] exists:", require("fs").existsSync(path.resolve(process.cwd(), ".env.local")));
const crypto = require("node:crypto");
const { Client } = require("pg");

// 与 apps/web/src/lib/server/invite/recipient-crypto.ts 一致的 AES-GCM 算法
const INVITE_RECIPIENT_KEY = process.env.INVITE_RECIPIENT_KEY;
if (!INVITE_RECIPIENT_KEY) {
  console.error("INVITE_RECIPIENT_KEY not set in .env / .env.local");
  process.exit(1);
}
// 与 recipient-crypto.ts getEncryptionKey 对齐：先 hex 32 字节，否 sha256 fallback
let KEY;
if (/^[0-9a-fA-F]{64}$/.test(INVITE_RECIPIENT_KEY)) {
  KEY = Buffer.from(INVITE_RECIPIENT_KEY, "hex");
} else if (INVITE_RECIPIENT_KEY.length >= 32) {
  KEY = crypto.createHash("sha256").update(INVITE_RECIPIENT_KEY).digest();
} else {
  console.error("INVITE_RECIPIENT_KEY must be 32+ bytes (hex 64 chars or >= 32 chars)");
  process.exit(1);
}

function encrypt(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const enc = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

function hashToken(rawToken) {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function fingerprintEmail(email) {
  return crypto
    .createHash("sha256")
    .update(email.trim().toLowerCase(), "utf8")
    .digest("hex");
}

function generateRawToken() {
  return crypto.randomBytes(24).toString("base64url");
}

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    // 1. 查找 default workspace
    const wsRes = await c.query(
      `SELECT id FROM "Workspace" WHERE id = 'default' LIMIT 1;`
    );
    if (wsRes.rows.length === 0) {
      console.error("No default workspace found");
      process.exit(1);
    }
    const workspaceId = wsRes.rows[0].id;
    console.log("workspaceId:", workspaceId);

    // 2. 找现成的 ACTIVE campaign，或创建一个
    let campaign;
    const campRes = await c.query(
      `SELECT "campaignId", "name" FROM "InviteCampaign" WHERE "workspaceId" = $1 AND "status" = 'ACTIVE' LIMIT 1;`,
      [workspaceId]
    );
    if (campRes.rows.length > 0) {
      campaign = campRes.rows[0];
      console.log("Reusing existing campaign:", campaign);
    } else {
      const campaignId = "camp-test-" + crypto.randomBytes(6).toString("hex");
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      const ins = await c.query(
        `INSERT INTO "InviteCampaign" (
          "campaignId", "workspaceId", "name", "targetScenarioIds",
          "budgetPolicyId", "emailRecipients", "expiresAt", "status",
          "createdBy", "createdAt", "updatedAt"
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING "campaignId", "name";`,
        [
          campaignId,
          workspaceId,
          "smoke-test-campaign-" + Date.now(),
          "[]",
          null,
          "[]",
          expiresAt.toISOString(),
          "ACTIVE",
          "system",
          now.toISOString(),
          now.toISOString(),
        ]
      );
      campaign = ins.rows[0];
      console.log("Created test campaign:", campaign);
    }

    // 3. 创建测试 token
    const tokenId = "tok-test-" + crypto.randomBytes(6).toString("hex");
    const testEmail = `smoke-test-${Date.now()}@example.com`;
    const rawToken = generateRawToken();
    const tokenHash = hashToken(rawToken);
    const fp = fingerprintEmail(testEmail);
    const rawTokenEncrypted = encrypt(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    await c.query(
      `INSERT INTO "InviteToken" (
        "tokenId", "campaignId", "email", "emailFingerprint",
        "tokenHash", "rawTokenEncrypted", "expiresAt", "singleUse",
        "status", "createdAt"
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);`,
      [
        tokenId,
        campaign.campaignId,
        testEmail,
        fp,
        tokenHash,
        rawTokenEncrypted,
        expiresAt.toISOString(),
        true,
        "ISSUED",
        now.toISOString(),
      ]
    );
    console.log("\nCreated test token:");
    console.log("  tokenId:", tokenId);
    console.log("  email:", testEmail);
    console.log("  rawToken (use for /invite/redeem?token=):", rawToken);
    console.log("  campaignId:", campaign.campaignId);
    console.log("  workspaceId:", workspaceId);
    console.log(
      "  ===> Use above tokenId for HTTP smoke test against the new API"
    );
  } catch (e) {
    console.error("ERR", e.message, e.stack);
  } finally {
    await c.end();
  }
})();
