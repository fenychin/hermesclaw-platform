/**
 * 诊断 email-dispatch 500 错误
 * 直接调用 emailConsumerTick 查看具体错误
 */
import { prisma } from "../src/lib/prisma"

async function main() {
  const campaignId = "cms65ufh6007bca9k8whkmynn"

  // 1. 检查 campaign 状态
  const campaign = await prisma.inviteCampaign.findUnique({
    where: { campaignId },
    select: { campaignId: true, name: true, status: true, workspaceId: true },
  })
  console.log("=== Campaign ===")
  console.log(JSON.stringify(campaign, null, 2))

  if (!campaign) {
    console.log("Campaign 不存在")
    return
  }

  // 2. 检查 tokens
  const tokens = await prisma.inviteToken.findMany({
    where: { campaignId },
    select: { tokenId: true, email: true, status: true, expiresAt: true },
  })
  console.log("\n=== Tokens ===")
  console.log(`共 ${tokens.length} 个 token`)
  for (const t of tokens) {
    console.log(`  tokenId=${t.tokenId} | email=${t.email} | status=${t.status} | expires=${t.expiresAt.toISOString()}`)
  }

  // 3. 检查 outbox
  const outboxes = await prisma.inviteEmailOutbox.findMany({
    where: { campaignId },
    select: { outboxId: true, tokenId: true, status: true, failureReason: true, attemptCount: true },
  })
  console.log("\n=== Outboxes ===")
  console.log(`共 ${outboxes.length} 个 outbox`)
  for (const o of outboxes) {
    console.log(`  outboxId=${o.outboxId} | tokenId=${o.tokenId} | status=${o.status} | attempts=${o.attemptCount} | failure=${o.failureReason ?? "null"}`)
  }

  // 4. 尝试调用 emailConsumerTick
  console.log("\n=== 尝试 emailConsumerTick ===")
  try {
    const { emailConsumerTick } = await import("../src/lib/server/invite/email-consumer")
    const result = await emailConsumerTick(
      `diag-${Date.now()}`,
      "http://localhost:3000",
    )
    console.log("Tick result:", JSON.stringify(result, null, 2))
  } catch (e) {
    console.error("emailConsumerTick FAILED:")
    console.error("  message:", (e as Error).message)
    console.error("  stack:", (e as Error).stack)
  }

  // 5. 检查 dispatchTask 是否可导入
  console.log("\n=== 检查 dispatchTask 导入 ===")
  try {
    const mod = await import("@hermesclaw/openclaw-adapter")
    console.log("dispatchTask type:", typeof mod.dispatchTask)
    console.log("exports:", Object.keys(mod))
  } catch (e) {
    console.error("dispatchTask import FAILED:", (e as Error).message)
  }

  // 6. 检查 email-connector sendEmail
  console.log("\n=== 检查 sendEmail 导入 ===")
  try {
    const mod = await import("@/lib/server/connectors/email-connector")
    console.log("sendEmail type:", typeof mod.sendEmail)
    console.log("EMAIL_CONNECTOR_CAPABILITY_ID:", mod.EMAIL_CONNECTOR_CAPABILITY_ID)
  } catch (e) {
    console.error("sendEmail import FAILED:", (e as Error).message)
  }

  // 7. 检查 SMTP 配置
  console.log("\n=== SMTP 配置 ===")
  console.log("SMTP_FROM_ADDRESS:", process.env.SMTP_FROM_ADDRESS ?? "(未设置)")
  console.log("SMTP_HOST:", process.env.SMTP_HOST ?? "(未设置)")
  console.log("SMTP_PORT:", process.env.SMTP_PORT ?? "(未设置)")
  console.log("NEXT_PUBLIC_BASE_URL:", process.env.NEXT_PUBLIC_BASE_URL ?? "(未设置)")
  console.log("INVITE_RECIPIENT_KEY:", process.env.INVITE_RECIPIENT_KEY ? "(已设置)" : "(未设置)")
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("FATAL:", e)
    process.exit(1)
  })
