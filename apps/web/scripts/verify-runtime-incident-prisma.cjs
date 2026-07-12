/**
 * 任务1 验证脚本：
 *  使用 Prisma 客户端（绕过 auth）真实调用一次 prisma.runtimeIncident.create
 *  并真实调用一次 prisma.runtimeIncident.findMany（带 status 过滤）
 *
 * 目的：证明 RuntimeIncident 写入路径在 Prisma 类型+DB 层确实失败
 *
 * 运行：node apps/web/scripts/verify-runtime-incident-prisma.cjs
 */
const path = require("path");
process.env.NODE_PATH = path.resolve(__dirname, "..", "node_modules");
require("module").Module._initPaths();

process.chdir(path.resolve(__dirname, "..", ".."));

const connectionString =
  process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/hermesclaw";

(async () => {
  // 直接 require PrismaClient from generated client
  let PrismaClient, PrismaPg;
  try {
    ({ PrismaClient } = require(path.resolve(
      __dirname,
      "..",
      "src",
      "generated",
      "prisma-v3",
      "client.js",
    )));
    ({ PrismaPg } = require("@prisma/adapter-pg"));
  } catch (e) {
    console.error("Prisma 客户端加载失败：", e.message);
    process.exit(1);
  }
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString, max: 5 });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  const out = { timestamp: new Date().toISOString() };

  try {
    // 准备最小依赖
    const wsId = "diag-prisma-" + Date.now();
    const rtId = "diag-runtime-prisma-" + Date.now();
    const incId = "diag-inc-prisma-" + Date.now();

    await prisma.workspace.create({
      data: { id: wsId, name: "diag", plan: "free", automationLevel: "L2", status: "active" },
    });
    await prisma.runtimePool.create({
      data: {
        poolId: rtId,
        providerType: "test",
        version: "1.0.0",
        maxInstances: 1,
        cpuLimit: 1.0,
        memoryLimit: 1024,
        workspaceId: wsId,
      },
    });
    await prisma.runtimeInstance.create({
      data: {
        runtimeId: rtId,
        poolId: rtId,
        workspaceId: wsId,
        status: "healthy",
      },
    });

    // 测试 1: Prisma create — 不带 type/status
    console.log("\n=== 测试 1: create（不带 type/status）===");
    try {
      const r1 = await prisma.runtimeIncident.create({
        data: {
          incidentId: incId + "-no-type",
          runtimeId: rtId,
          workspaceId: wsId,
          severity: "high",
          reason: "diagnostic no-type",
        },
      });
      out.test1_noType = { ok: true, incidentId: r1.incidentId };
      console.log("✅ 创建成功（无 type/status 字段）:", r1.incidentId);
    } catch (e) {
      out.test1_noType = { ok: false, error: e.message, code: e.code };
      console.error("❌ 创建失败:", e.message);
    }

    // 测试 2: Prisma create — 带 type/status（按 schema 必填）
    console.log("\n=== 测试 2: create（带 type/status）===");
    try {
      const r2 = await prisma.runtimeIncident.create({
        data: {
          incidentId: incId + "-with-type",
          runtimeId: rtId,
          workspaceId: wsId,
          type: "heartbeat_timeout",
          severity: "high",
          reason: "diagnostic with-type",
          status: "open",
        },
      });
      out.test2_withType = { ok: true, incidentId: r2.incidentId };
      console.log("✅ 创建成功:", r2.incidentId);
    } catch (e) {
      out.test2_withType = { ok: false, error: e.message, code: e.code };
      console.error("❌ 创建失败（DB 缺字段）:", e.message);
    }

    // 测试 3: Prisma findMany where.status
    console.log("\n=== 测试 3: findMany where: { status: 'open' } ===");
    try {
      const r3 = await prisma.runtimeIncident.findMany({
        where: { workspaceId: wsId, status: "open" },
      });
      out.test3_findByStatus = { ok: true, count: r3.length };
      console.log(`✅ 查询成功，命中 ${r3.length} 条`);
    } catch (e) {
      out.test3_findByStatus = { ok: false, error: e.message, code: e.code };
      console.error("❌ 查询失败（DB 缺字段）:", e.message);
    }

    // 清理
    await prisma.runtimeIncident.deleteMany({ where: { workspaceId: wsId } });
    await prisma.runtimeInstance.deleteMany({ where: { workspaceId: wsId } });
    await prisma.runtimePool.deleteMany({ where: { workspaceId: wsId } });
    await prisma.workspace.deleteMany({ where: { id: wsId } });
    console.log("\n清理完成");
  } catch (e) {
    out.fatal = e.message;
    console.error("Fatal:", e);
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }

  console.log("\n=== 验证总结 ===");
  console.log(JSON.stringify(out, null, 2));
})();