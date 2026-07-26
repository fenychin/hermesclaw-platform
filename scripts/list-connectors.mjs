import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const connectors = await prisma.connector.findMany({
    select: {
      id: true,
      name: true,
      category: true,
      source: true,
      requiredAutomationLevel: true,
      workspaceId: true,
      createdAt: true,
      config: true,
    },
    orderBy: { createdAt: "asc" },
  });

  console.log(`\n总数: ${connectors.length}\n`);
  console.log("ID | Name | Category | Source | AutoLevel | Workspace | CreatedAt | registryType");
  console.log("-".repeat(120));
  for (const c of connectors) {
    const cfg = c.config || {};
    const regType = cfg.registryType || "(无)";
    const credKind = cfg.credentialKind || "(无)";
    console.log(`${c.id} | ${c.name} | ${c.category} | ${c.source} | ${c.requiredAutomationLevel} | ${c.workspaceId} | ${c.createdAt.toISOString()} | regType=${regType} credKind=${credKind}`);
  }

  // 统计 REAL_CONNECTORS 13 条是否在 DB 中
  const realConnectorIds = [
    "conn-real-email-smtp",
    "conn-real-http-webhook",
    "conn-real-openclaw-gateway",
    "conn-real-github",
    "conn-real-openclaw-chat",
    "conn-real-code-executor",
    "conn-real-gmail",
    "conn-real-outlook",
    "conn-real-slack",
    "conn-real-notion",
    "conn-real-stripe",
    "conn-real-sendgrid",
    "conn-real-hubspot",
  ];
  console.log("\nREAL_CONNECTORS 13 条在 DB 中的存在性:");
  for (const id of realConnectorIds) {
    const found = connectors.find((c) => c.id === id);
    console.log(`  ${found ? "✓" : "✗"} ${id} ${found ? `→ ${found.name}` : "(缺失)"}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
