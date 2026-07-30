/**
 * Seed a test BrowserProfile for E2E / local dev verification.
 *
 * P2 修复：从仓库根目录迁移到 apps/web/scripts/，与其它 seed/diag 脚本归一处管理。
 * 用法：node apps/web/scripts/seed-test-browser-profile.cjs
 *
 * 写入：profileId=test-profile-001, workspaceId=default, ownerUserId=dev-bypass-user
 * 仅用于本地 / E2E 数据准备，生产环境请勿执行。
 */
const { randomUUID } = require("crypto")
const pg = require("pg")

const pool = new pg.Pool({
  connectionString: "postgresql://postgres:postgres@localhost:5432/hermesclaw",
})

async function main() {
  const client = await pool.connect()
  try {
    // 先删除旧的 test-profile-001（可能 ownerUserId 不对）
    await client.query(`DELETE FROM "BrowserProfile" WHERE "profileId" = 'test-profile-001'`)
    const id = randomUUID()
    await client.query(`
      INSERT INTO "BrowserProfile" (
        "id", "profileId", "workspaceId", "ownerUserId", "name", "status",
        "targetSites", "cookieScopes", "javaScriptEnabled", "userAgent",
        "createdAt", "updatedAt"
      ) VALUES (
        $1, 'test-profile-001', 'default', 'dev-bypass-user', 'E2E Test', 'active',
        '["https://www.youtube.com"]', '["youtube.com"]', true,
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        NOW(), NOW()
      )
    `, [id])
    console.log("Created profile: test-profile-001, ownerUserId=dev-bypass-user")
  } finally {
    client.release()
  }
}

main()
  .catch((e) => console.error("Error:", e.message))
  .finally(() => pool.end())
