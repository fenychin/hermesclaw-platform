/**
 * M10 Task 3: Docker Compose 启动后迁移校验脚本
 *
 * 容器启动时由 Dockerfile ENTRYPOINT 在 migrate deploy 之后调用。
 * 验证标准：
 *   - pg_tables 业务表数量 = schema.prisma model 数量（80 张）
 *   - 不得仅依赖 "migrate deploy 零报错"，必须核对实际建表数量
 *
 * 用法：
 *   node scripts/m10-verify-tables.js
 *
 * 环境变量要求：
 *   DATABASE_URL — PostgreSQL 连接字符串
 *
 * 退出码：
 *   0 — 校验通过
 *   1 — 表数量不匹配
 *   2 — 数据库连接失败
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

async function main() {
  console.log("===== M10 Task 3: 容器迁移后表结构完整性验证 =====");
  console.log("时间:", new Date().toISOString());
  console.log("数据库:", DATABASE_URL.replace(/\/\/[^@]+@/, "//***:***@"));

  // 1. 从 schema.prisma 提取 model 数
  let modelCount = 0;
  try {
    const schema = fs.readFileSync(SCHEMA_PATH, "utf-8");
    modelCount = (schema.match(/^model \w+/gm) || []).length;
    console.log(`schema.prisma model 数: ${modelCount}`);
  } catch (err) {
    console.error("无法读取 schema.prisma:", err.message);
    console.log("schema 路径:", SCHEMA_PATH);
    // 降级：使用已知的 80 个 model 作为基准
    modelCount = 80;
    console.log(`降级使用硬编码 model 数: ${modelCount}`);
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

  // 3. 查询实际表数量
  let tableCount = 0;
  try {
    const result = await client.query(
      `SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public'`
    );
    const totalTables = parseInt(result.rows[0].n, 10);
    // 排除 Prisma 框架表 _prisma_migrations
    tableCount = totalTables - 1;
    console.log(`pg_tables 总数: ${totalTables}`);
    console.log(`pg_tables 业务表数（排除 _prisma_migrations）: ${tableCount}`);
  } catch (err) {
    console.error("表数量查询失败:", err.message);
    await client.end().catch(() => {});
    process.exit(2);
  }

  // 4. 核对
  if (tableCount === modelCount) {
    console.log(`\n✅ 表数量校验通过: ${tableCount}/${modelCount}`);
    console.log("   业务表与 schema.prisma model 一一对应");
  } else {
    const diff = modelCount - tableCount;
    console.log(`\n❌ 表数量不一致:`);
    console.log(`   schema.prisma 预期: ${modelCount} 张表`);
    console.log(`   数据库实际:         ${tableCount} 张表`);
    console.log(`   差异:               ${diff > 0 ? "缺失 " + diff : "多余 " + (-diff)} 张表`);

    // 列出缺失的表名
    if (diff > 0) {
      try {
        const schema = fs.readFileSync(SCHEMA_PATH, "utf-8");
        const modelNames = (schema.match(/^model (\w+)/gm) || []).map(
          (m) => m.split(" ")[1]
        );
        const dbResult = await client.query(
          `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`
        );
        const dbTables = new Set(dbResult.rows.map((r) => r.tablename.toLowerCase()));
        const missing = modelNames.filter(
          (name) => !dbTables.has(name.toLowerCase())
        );
        console.log(`   缺失表（前 20 张）:`);
        for (const m of missing.slice(0, 20)) {
          console.log(`     - ${m}`);
        }
        if (missing.length > 20) {
          console.log(`     ... 及另外 ${missing.length - 20} 张表`);
        }
      } catch {
        // 列出失败不阻塞退出码
      }
    }

    await client.end().catch(() => {});
    process.exit(1);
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
