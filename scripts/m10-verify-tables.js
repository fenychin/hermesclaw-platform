/**
 * M10 Task 3: Docker Compose 启动后迁移校验脚本
 *
 * 容器启动时由 Dockerfile ENTRYPOINT 在 migrate deploy 之后调用。
 * 验证标准（2026-10-05 修订）：
 *   - schema.prisma 每个 model（解析 @@map 生效表名）在 public schema 中都存在对应表；
 *     缺失即失败（exit 1）。此前版本用「model 数 == pg_tables 数」的朴素数量对比，
 *     ① 不解析 @@map（误报 PascalCase 缺失）、② 依赖两侧漂移抵消才碰巧通过，
 *     曾把「3 张真缺失 + 0 多余」的真实漂移误判为 54 张缺失。
 *   - DB 中存在但 schema 未声明的表只警告不阻断（历史遗留/改名表不影响 Prisma 运行时）。
 *   - 不得仅依赖 "migrate deploy 零报错"，必须逐名核对实际建表。
 *
 * 用法：
 *   node scripts/m10-verify-tables.js
 *
 * 环境变量要求：
 *   DATABASE_URL — PostgreSQL 连接字符串
 *
 * 退出码：
 *   0 — 校验通过
 *   1 — schema 声明的表在数据库中缺失
 *   2 — 数据库连接失败 / schema 读取失败
 */

const { Client } = require("pg");
const fs = require("fs");
const path = require("path");

const DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@localhost:5432/hermesclaw";

// schema.prisma 的位置相对于仓库根目录
const SCHEMA_PATH = path.resolve(
  process.env.SCHEMA_PATH || path.join(__dirname, "..", "prisma", "schema.prisma")
);

/**
 * 从 schema.prisma 提取每个 model 的「生效表名」：
 * - `model X { ... @@map("x_table") }` → x_table
 * - 无 @@map 的 model X → X
 * 返回 { tables: string[]（schema 期望的全部表名）, parseError?: string }
 */
function extractSchemaTables(schemaText) {
  // 按 model 块切分：从 `model X` 到配对右花括号（model 块内无嵌套 block，非贪婪到行首 `}`）
  const blocks = schemaText.split(/^model\s+/m).slice(1);
  const tables = [];
  for (const block of blocks) {
    const nameMatch = block.match(/^(\w+)/);
    if (!nameMatch) continue;
    const mapMatch = block.match(/@@map\("([^"]+)"\)/);
    tables.push(mapMatch ? mapMatch[1] : nameMatch[1]);
  }
  return tables;
}

async function main() {
  console.log("===== M10 Task 3: 容器迁移后表结构完整性验证 =====");
  console.log("时间:", new Date().toISOString());
  console.log("数据库:", DATABASE_URL.replace(/\/\/[^@]+@/, "//***:***@"));

  // 1. 从 schema.prisma 提取 model 生效表名（@@map 感知）
  let schemaTables;
  try {
    const schema = fs.readFileSync(SCHEMA_PATH, "utf-8");
    schemaTables = extractSchemaTables(schema);
    console.log(`schema.prisma model 数: ${schemaTables.length}（@@map 解析后生效表名）`);
  } catch (err) {
    console.error("无法读取 schema.prisma:", err.message);
    console.log("schema 路径:", SCHEMA_PATH);
    // 无法解析 schema 时无法逐名核对，必须失败（fail-closed），禁止降级放行
    process.exit(2);
  }
  if (!schemaTables.length) {
    console.error("schema 解析得到 0 个 model，疑似 schema 文件异常，fail-closed");
    process.exit(2);
  }

  // 2. 连接数据库
  const client = new Client({ connectionString: DATABASE_URL });
  try {
    await client.connect();
    console.log("数据库连接成功");
  } catch (err) {
    console.error("数据库连接失败:", err.message);
    process.exit(2);
  }

  // 3. 查询实际表名集合
  let dbTables;
  let totalTables = 0;
  try {
    const result = await client.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
    );
    totalTables = result.rows.length;
    dbTables = new Set(result.rows.map((r) => r.tablename.toLowerCase()));
    console.log(`pg_tables 总数（含 _prisma_migrations）: ${totalTables}`);
    console.log(`业务表数（排除 _prisma_migrations）: ${dbTables.size}`);
  } catch (err) {
    console.error("表数量查询失败:", err.message);
    await client.end().catch(() => {});
    process.exit(2);
  }

  // 4. 逐名核对：schema 声明的每张表必须在 DB 中存在（缺失 = 迁移漏配，阻断启动）
  const missing = schemaTables.filter((name) => !dbTables.has(name.toLowerCase()));
  if (missing.length > 0) {
    console.log(`\n❌ 表结构校验失败: schema 声明 ${schemaTables.length} 张，DB 缺失 ${missing.length} 张:`);
    for (const m of missing.slice(0, 20)) {
      console.log(`     - ${m}`);
    }
    if (missing.length > 20) {
      console.log(`     ... 及另外 ${missing.length - 20} 张表`);
    }
    console.log(`   修复：为缺失模型补写 additive migration（参见 prisma/migrations 最近手写迁移示例）`);
    await client.end().catch(() => {});
    process.exit(1);
  }
  console.log(`\n✅ 表结构校验通过: schema 声明的 ${schemaTables.length} 张表在 DB 中全部存在`);

  // 4.5 DB 中存在但 schema 未声明的表：仅警告（历史遗留表不影响 Prisma 运行时）
  const schemaLower = new Set(schemaTables.map((t) => t.toLowerCase()));
  const extra = [...dbTables].filter((n) => !schemaLower.has(n));
  if (extra.length > 0) {
    console.log(`⚠ 警告: DB 存在 ${extra.length} 张 schema 未声明的表（不阻断）:`);
    for (const m of extra.slice(0, 10)) {
      console.log(`     - ${m}`);
    }
    if (extra.length > 10) {
      console.log(`     ... 及另外 ${extra.length - 10} 张表`);
    }
  }

  // 5. 附加校验：确认 _prisma_migrations 有记录
  try {
    const migResult = await client.query(
      `SELECT count(*) AS n FROM "_prisma_migrations"`
    );
    const migCount = parseInt(migResult.rows[0].n, 10);
    console.log(`_prisma_migrations 记录数: ${migCount}`);
    if (migCount === 0) {
      console.log("⚠ 警告: _prisma_migrations 表为空，迁移可能未执行");
    }
  } catch {
    console.log("⚠ 无法读取 _prisma_migrations 表（可能不存在）");
  }

  await client.end();
  console.log("校验完成，退出码 0");
  process.exit(0);
}

main().catch((err) => {
  console.error("校验脚本异常:", err.message);
  process.exit(2);
});
