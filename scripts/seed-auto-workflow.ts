/**
 * seed-auto-workflow.ts (开发环境版本 · TypeScript)
 *
 * 用途：初始化「自动化调度执行」默认 Workflow（id = auto-schedule-default），
 * 确保自动化定时任务在首次部署后即可被调度执行；同时确保其依赖的
 * default workspace 存在（Workflow.workspaceId 外键指向 Workspace.id）。
 *
 * 鉴权说明：
 *   本脚本是初始化（seed）脚本，**不是 cron 端点**，不接收 HTTP 请求，
 *   因此**不需要 CRON_SECRET 鉴权**。CRON_SECRET 仅用于保护 /api/cron/*
 *   等 HTTP 调度端点；本脚本由开发者手动执行（pnpm seed:auto-workflow）
 *   或由 Dockerfile 在 migrate deploy 后调用对应的 .js 生产版本。
 *
 * 实现说明：
 *   项目已从 prisma-v2 迁移到 prisma-v3（Prisma 7.x）。Prisma 7.x 的
 *   PrismaClient 构造必须传入 driver adapter（@prisma/adapter-pg），但该包
 *   仅作为 apps/web 的依赖安装，从仓库根 scripts/ 目录无法解析。因此本脚本
 *   与 scripts/seed-workflow.mjs、scripts/m10-verify-tables.js 保持一致的
 *   生产脚本模式，直接使用 pg 驱动执行原生 SQL。
 *
 * 开发环境：pnpm seed:auto-workflow  (tsx 执行本 .ts 文件)
 * 生产环境：node scripts/seed-auto-workflow.js  (Dockerfile CMD 调用 .js 版本)
 *
 * 双版本说明（P2-7）：
 *   - .ts 版本：开发环境使用，通过 `pnpm seed:auto-workflow` 运行（需 tsx）
 *   - .js 版本：生产环境使用，在 Dockerfile CMD 中通过 `node` 运行
 *   - 双版本存在原因：Prisma 7.x 强制要求 driver adapter，@prisma/adapter-pg
 *     仅存在于 apps/web/node_modules，从根 scripts/ 目录无法 import。
 *     .js 版本直接使用 pg 驱动执行原生 SQL。
 *   - 维护约定：修改 seed 逻辑时必须同步更新两个版本，保持行为一致。
 */

// @ts-expect-error pg 在根 node_modules 中无类型声明（@types/pg 仅在 apps/web 作用域）
import { Client } from "pg";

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
  //    default 共享工作区已退役：id 与 apps/web/src/lib/server/system-workspace.ts 保持一致
  await client.query(
    `INSERT INTO "Workspace" (id, name, "createdAt")
     VALUES ('ws-system', '系统工作区（平台级）', NOW())
     ON CONFLICT (id) DO NOTHING`
  );

  // 2. 确保 auto-schedule-default Workflow 存在并处于 active 状态
  //    industryId 为可选字段（schema.prisma: industryId String?），此处置 NULL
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
  console.error(e);
  process.exit(1);
});
