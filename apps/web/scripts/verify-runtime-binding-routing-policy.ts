/**
 * 任务2 验证：RuntimeBinding.routingPolicy 端到端 JSONB 操作
 */
import { Pool } from "pg"
import { PrismaPg } from "@prisma/adapter-pg"
import { PrismaClient } from "@/generated/prisma-v2/client"

async function main() {
  const url = process.env["DATABASE_URL"] || "postgresql://postgres:postgres@localhost:5432/hermesclaw"
  const pool = new Pool({ connectionString: url, max: 5 })
  const adapter = new PrismaPg(pool)
  const prisma = new PrismaClient({ adapter })

  try {
    const wsId = "diag-binding-" + Date.now()
    await prisma.workspace.create({
      data: { id: wsId, name: "diag", plan: "free", automationLevel: "L2", status: "active" },
    })

    const bindingId = "diag-bind-" + Date.now()
    const policy = {
      primary: "openai-gpt4o",
      fallback: ["anthropic-claude", "deepseek-chat"],
      costCeilingMultiplier: 1.4,
      riskGate: { minApproval: "L3", reason: "task involves outbound email" },
    }

    // ── 验证 1: 创建带 routingPolicy 的 binding ──
    console.log("\n=== 验证 1: create with routingPolicy (JSONB) ===")
    const r1 = await prisma.runtimeBinding.create({
      data: {
        bindingId,
        capabilityKey: "send-email",
        providerVersion: "1.0.0",
        workspaceId: wsId,
        routingPolicy: policy as any,
      },
    })
    console.log("✅ bindingId =", r1.bindingId, "policy =", r1.routingPolicy)

    // ── 验证 2: findUnique 读回 routingPolicy ──
    console.log("\n=== 验证 2: findUnique returns policy ===")
    const r2 = await prisma.runtimeBinding.findUnique({ where: { bindingId } })
    const back = r2?.routingPolicy as any
    console.log("✅ 读回 policy =", JSON.stringify(back))
    if (back?.primary !== "openai-gpt4o") {
      throw new Error("policy 字段内容不一致")
    }
    if (back?.riskGate?.minApproval !== "L3") {
      throw new Error("嵌套 JSON 字段不一致")
    }

    // ── 验证 3: update 修改 routingPolicy ──
    console.log("\n=== 验证 3: update routingPolicy ===")
    await prisma.runtimeBinding.update({
      where: { bindingId },
      data: { routingPolicy: { ...policy, primary: "anthropic-claude" } as any },
    })
    const r3 = await prisma.runtimeBinding.findUnique({ where: { bindingId } })
    console.log("✅ 更新后 policy =", JSON.stringify(r3?.routingPolicy))
    if ((r3?.routingPolicy as any)?.primary !== "anthropic-claude") {
      throw new Error("update 后 primary 字段未生效")
    }

    // 清理
    await prisma.runtimeBinding.deleteMany({ where: { workspaceId: wsId } })
    await prisma.workspace.deleteMany({ where: { id: wsId } })
    console.log("\n✅ 清理完成，routingPolicy 闭环验证全部通过")
  } catch (e: any) {
    console.error("❌ 失败：", e.message)
    process.exit(1)
  } finally {
    await prisma.$disconnect()
    await pool.end()
  }
}
main()