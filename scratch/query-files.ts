import dotenv from "dotenv";
import { join } from "path";
dotenv.config({ path: join(process.cwd(), ".env.local") });
dotenv.config({ path: join(process.cwd(), ".env") });

async function main() {
  const { prisma } = await import("../apps/web/src/lib/prisma");

  const files = await prisma.fileRecord.findMany({
    orderBy: { createdAt: "desc" },
    take: 5,
  });
  console.log("Files detail:", JSON.stringify(files, null, 2));
  
  await prisma.$disconnect();
}

main().catch(console.error);
