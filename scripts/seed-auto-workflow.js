/**
 * seed-auto-workflow.js (CommonJS · 生产环境版本)
 *
 * 用途：初始化「自动化调度执行」默认 Workflow（id = auto-schedule-default），
 * 确保自动化定时任务在首次部署后即可被调度执行；同时确保其依赖的
 * default workspace 存在（Workflow.workspaceId 外键指向 Workspace.id）。
 *
 * 鉴权说明：
 *   本脚本是初始化（seed）脚本，**不是 cron 端点**，不接收 HTTP 请求，
 *   因此**不需要 CRON_SECRET 鉴权**。CRON_SECRET 仅用于保护 /api/cron/*
 *   等 HTTP 调度端点；本脚本由 Dockerfile 在 migrate deploy 后调用。
 *
 * 生产环境：node scripts/seed-auto-workflow.js
 * （Dockerfile CMD 中以 `|| true` 调用，seed 失败不阻断容器启动）
 *
 * 注意：生产镜像中 prisma-v3/client 为 TypeScript 源码，无法被纯 node
 * require，因此本 .js 版本直接使用 pg 驱动执行原生 SQL（与
 * m10-verify-tables.js / seed-workflow.mjs 保持一致的生产脚本模式）。
 *
 * 双版本说明（P2-7）：
 *   - .ts 版本：开发环境使用，通过 `pnpm seed:auto-workflow` 运行（需 tsx）
 *   - .js 版本：生产环境使用，在 Dockerfile CMD 中通过 `node` 运行
 *   - 双版本存在原因：Prisma 7.x 强制要求 driver adapter，@prisma/adapter-pg
 *     仅存在于 apps/web/node_modules，从根 scripts/ 目录无法 import。
 *     .js 版本直接使用 pg 驱动执行原生 SQL。
 *   - 维护约定：修改 seed 逻辑时必须同步更新两个版本，保持行为一致。
 */

const { Client } = require("pg");

const DATABASE_URL =
  process.env.DATABASE_URL ||
  "postgresql://postgres:postgres@localhost:5432/hermesclaw";

const NODES = JSON.stringify([
  { id: "entry", kind: "noop", name: "调度入口", config: {} },
  { id: "execute", kind: "noop", name: "业务执行", config: {} },
  { id: "complete", kind: "noop", name: "完成", config: {} },
]);
const EDGES = JSON.stringify([
  { from: "entry", to: "execute" },
  { from: "execute", to: "complete" },
]);

async function main() {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();

  // 1. 确保系统工作区存在（平台级兜底工作流的 workspaceId 外键依赖）
  //    default 共享工作区已退役：id 硬编码与 apps/web/src/lib/server/system-workspace.ts 保持一致
  await client.query(
    `INSERT INTO "Workspace" (id, name, "createdAt")
     VALUES ('ws-system', '系统工作区（平台级）', NOW())
     ON CONFLICT (id) DO NOTHING`
  );

  // 2. 确保 auto-schedule-default Workflow 存在并处于 active 状态
  const r = await client.query(
    `INSERT INTO "Workflow" (id, "workspaceId", name, description, status, nodes, edges, "industryId", "createdAt", "updatedAt")
     VALUES ('auto-schedule-default', 'ws-system', '自动化调度执行', '自动化定时任务的默认Workflow：接收调度上下文并执行标准流程', 'active', $1, $2, NULL, NOW(), NOW())
     ON CONFLICT (id) DO UPDATE SET status = 'active', "updatedAt" = NOW()
     RETURNING id, name`,
    [NODES, EDGES]
  );
  console.log("Workflow created:", r.rows[0] ? r.rows[0].id : "auto-schedule-default");

  await client.end();
}

main().catch((e) => {
  console.error("[seed-auto-workflow] 失败:", e.message);
  // 不以非零码退出——seed 失败不应阻断容器启动
  // （Dockerfile 同时以 || true 兜底，详见 docker/Dockerfile CMD）
  process.exit(0);
});
