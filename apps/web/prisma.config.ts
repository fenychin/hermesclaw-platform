import { loadEnvConfig } from "@next/env";
import { defineConfig, env } from "@prisma/config";

loadEnvConfig(process.cwd());

export default defineConfig({
  schema: "../../prisma/schema.prisma",
  migrations: {
    seed: "npx tsx ../../prisma/seed.ts",
  },
  datasource: {
    url: env("DATABASE_URL") || "postgresql://postgres:postgres@localhost:5432/hermesclaw",
    // 临时：migrate diff 需要 shadowDatabaseUrl 生成 migration SQL
    // 生产环境此值应从 SHADOW_DATABASE_URL 注入；此处复用 dev DB 避免额外创建
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL || "postgresql://feng@localhost:5432/hermesclaw_shadow",
  },
});
