/**
 * 验证 InviteToken.rawTokenEncrypted 字段已同步到 DB + 数据正确
 *
 * 运行：node apps/web/scripts/check-invite-tokens.cjs
 */
const path = require("path");
process.chdir(path.resolve(__dirname, "..", ".."));
const projectRoot = path.resolve(__dirname, "..", "..", "..");
require("dotenv").config({ path: path.resolve(projectRoot, ".env") });
require("dotenv").config({
  path: path.resolve(projectRoot, ".env.local"),
  override: true,
});
const { Client } = require("pg");

(async () => {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    // 1. 验证 schema 加了 rawTokenEncrypted 字段
    const colCheck = await c.query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_name = 'InviteToken'
        AND column_name IN ('tokenHash', 'rawTokenEncrypted', 'emailFingerprint')
      ORDER BY column_name;
    `);
    console.log("SCHEMA COLUMNS:");
    colCheck.rows.forEach((r) => {
      console.log(`  ${r.column_name} | ${r.data_type} | nullable=${r.is_nullable}`);
    });

    // 2. 取一条 ISSUED 状态 token（带 campaign 信息）
    const sample = await c.query(`
      SELECT
        t."tokenId",
        t."email",
        t."status",
        t."rawTokenEncrypted" IS NOT NULL AS has_encrypted,
        LENGTH(t."rawTokenEncrypted") AS encrypted_len,
        c."name" AS campaign_name,
        c."status" AS campaign_status,
        c."workspaceId"
      FROM "InviteToken" t
      JOIN "InviteCampaign" c ON c."campaignId" = t."campaignId"
      WHERE t."status" = 'ISSUUED'
        AND c."status" = 'ACTIVE'
      LIMIT 1;
    `);
    if (sample.rows.length === 0) {
      console.log("\nNO_ISSUED_ACTIVE_TOKEN (no row to surface)");
    } else {
      const r = sample.rows[0];
      console.log("\nFOUND_TOKEN:");
      console.log("  tokenId:", r.tokenId);
      console.log("  email:", r.email);
      console.log("  status:", r.status);
      console.log("  has_encrypted:", r.has_encrypted);
      console.log("  encrypted_len:", r.encrypted_len);
      console.log("  campaign:", r.campaign_name, "|", r.campaign_status);
      console.log("  workspaceId:", r.workspaceId);
    }

    // 3. 计数
    const counts = await c.query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE "status" = 'ISSUUED')::int AS issued,
        COUNT(*) FILTER (WHERE "rawTokenEncrypted" IS NOT NULL)::int AS with_encrypted,
        COUNT(*) FILTER (WHERE "status" = 'ISSUUED' AND "rawTokenEncrypted" IS NOT NULL)::int AS issued_with_encrypted
      FROM "InviteToken";
    `);
    console.log("\nTOTALS:", counts.rows[0]);
  } catch (e) {
    console.error("ERR", e.message);
  } finally {
    await c.end();
  }
})();
