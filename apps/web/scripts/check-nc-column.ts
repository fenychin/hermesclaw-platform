/**
 * 一次性脚本：验证 WorkspaceSettings.notificationChannels 列存在，缺失则补加
 * 用法：pnpm exec tsx scripts/check-nc-column.ts
 */
import { PrismaClient } from "../src/generated/prisma-v3/client.ts";
import { PrismaPg } from "@prisma/adapter-pg";
import { config } from "dotenv";

config({ path: ".env.local", quiet: true });
config({ path: ".env", quiet: true });

async function main() {
  const adapter = new PrismaPg({
    connectionString:
      process.env.DATABASE_URL ||
      "postgresql://postgres:postgres@localhost:5432/hermesclaw",
  });
  const prisma = new PrismaClient({ adapter });
  try {
    const rows = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'WorkspaceSettings' AND column_name = 'notificationChannels'
    `;
    if (rows.length > 0) {
      console.log("OK: notificationChannels 列已存在");
      return;
    }
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "WorkspaceSettings" ADD COLUMN "notificationChannels" TEXT;`,
    );
    console.log("ADDED: notificationChannels 列已补加");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error("FAILED:", e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
