import { PrismaClient } from "@prisma/client";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/hermesclaw";
const p = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });

async function main() {
  const wfr = process.argv[2] ?? "wfr-2dbffeb4-c18b-4f22-a10a-d368f9505bfc";
  console.log("Checking WorkflowRun:", wfr);
  const r = await p.workflowRun.findUnique({ where: { runId: wfr } });
  console.log("WorkflowRun:", JSON.stringify(r, null, 2));
  const c = await p.workflowRun.count();
  console.log("Total WorkflowRuns:", c);
  await p.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });