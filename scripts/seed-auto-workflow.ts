import { PrismaClient } from "../apps/web/src/generated/prisma-v2/client";

const p = new PrismaClient({ log: ["error"] });

async function main() {
  const wf = await p.workflow.upsert({
    where: { id: "auto-schedule-default" },
    update: { status: "active" },
    create: {
      id: "auto-schedule-default",
      workspaceId: "default",
      name: "自动化调度执行",
      description: "自动化定时任务的默认Workflow：接收调度上下文并执行标准流程",
      status: "active",
      nodes: JSON.stringify([
        { id: "entry", kind: "noop", name: "调度入口", config: {} },
        { id: "execute", kind: "noop", name: "业务执行", config: {} },
        { id: "complete", kind: "noop", name: "完成", config: {} },
      ]),
      edges: JSON.stringify([
        { from: "entry", to: "execute" },
        { from: "execute", to: "complete" },
      ]),
    },
  });
  console.log("Workflow created:", wf.id);
  await p.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
