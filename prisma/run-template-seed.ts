/**
 * 模板种子单独执行器：只跑 seedContentFactoryTemplates（幂等 upsert，不动其他演示数据）
 * 用法：npx tsx prisma/run-template-seed.ts
 */
import "dotenv/config";
import { PrismaClient } from "../apps/web/src/generated/prisma-v3/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";;
import { seedContentFactoryTemplates } from "./seed-content-factory-templates";
import { ADMIN_SANDBOX_WORKSPACE_ID } from "../apps/web/src/lib/server/system-workspace";

async function main() {
  const connectionString = process.env["DATABASE_URL"];
  if (!connectionString) throw new Error("DATABASE_URL is required");
  const pool = new Pool({ connectionString, max: 5 });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });
  await prisma.$connect();
  const result = await seedContentFactoryTemplates(prisma, ADMIN_SANDBOX_WORKSPACE_ID);
  const total = await prisma.creativeTemplate.count({
    where: { workspaceId: ADMIN_SANDBOX_WORKSPACE_ID },
  });
  console.log(`✔ 模板种子完成：packs=${result.packs} 本次 upsert=${result.templates}；工作区内模板总数=${total}`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error("✖ 模板种子失败：", err);
  process.exit(1);
});
