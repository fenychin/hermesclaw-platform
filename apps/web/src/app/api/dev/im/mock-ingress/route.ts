/**
 * POST /api/dev/im/mock-ingress — 开发环境模拟外部渠道客户消息（2026-10-18 M3 dev 验证）
 *
 * 模拟「产品用户在 WhatsApp/飞书提问 → 连接器进入项目空间【AI智能客服】」的完整入站链路：
 * 入队（幂等）→ im-router（渠道账号绑定项目 → 免 /bind 直路由）→ 接待 Agent 即答 →
 * 回复出站（mock 凭据出站会失败并记日志，不影响落库与房间广播）→ 项目房间 SSE 可见。
 *
 * 安全约束（/api/intelligence/skill-test 同款范式）：
 * - NODE_ENV=production 一律 403
 * - 路径前缀已加入 proxy.ts DEV_BYPASS_ROUTES（仅 DEV_BYPASS_AUTH=true 时免认证）
 *
 * 用法：
 *   curl -X POST http://localhost:3000/api/dev/im/mock-ingress \
 *     -H "Content-Type: application/json" \
 *     -d '{"channel":"whatsapp","projectId":"proj-xxx","text":"你们的退货政策是什么？","senderName":"张先生"}'
 *
 * 可选参数：
 *   - workspaceId：目标工作区（dev bypass 场景下显式指定；缺省取 ctx 解析）
 *   - chatId / senderId：模拟客户会话与身份（缺省自动生成稳定 mock 值）
 *   - ensureAccount：true 时若渠道账号不存在则自动创建 mock 账号并绑定项目（默认 true）
 */
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { buildWorkspaceContext } from "@/lib/workspace"
import { runInboundPipeline } from "@/lib/server/im/inbound-pipeline"
import {
  upsertChannelAccount,
  updateChannelAccount,
  type ImChannelCredentials,
} from "@/lib/server/im/channel-accounts"
import { z } from "zod"

const MockIngressSchema = z.object({
  channel: z.enum(["feishu", "wecom", "telegram", "whatsapp", "discord", "slack"]),
  text: z.string().min(1).max(4000),
  projectId: z.string().optional(),
  workspaceId: z.string().optional(),
  chatId: z.string().optional(),
  senderId: z.string().optional(),
  senderName: z.string().optional(),
  agentId: z.string().nullish(),
  ensureAccount: z.boolean().optional(),
})

/** 各渠道 mock 凭据（通过渠道凭据 schema 校验的假值；出站必然失败仅记日志） */
const MOCK_CREDENTIALS: Record<string, ImChannelCredentials> = {
  feishu: {
    appId: "cli_mock_app_id",
    appSecret: "mock_app_secret",
    verificationToken: "mock_verification_token",
  },
  wecom: {
    corpId: "mock_corp",
    corpSecret: "mock_secret",
    agentId: "1000000",
    token: "mock_wecom_token",
    encodingAESKey: "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG",
  },
  telegram: { botToken: "0000000000:mock_token", secretToken: "mock_secret_token" },
  whatsapp: { phone: "+10000000000", sessionName: "mock-session" },
  discord: { botToken: "mock_bot_token", publicKey: "0".repeat(64) },
  slack: { botToken: "xoxb-mock", signingSecret: "mock_signing_secret" },
}

export async function POST(req: Request): Promise<Response> {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ success: false, error: "此端点仅开发环境可用" }, { status: 403 })
  }

  try {
    const parsed = MockIngressSchema.safeParse(await req.json().catch(() => null))
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return NextResponse.json(
        { success: false, error: `请求参数不合法: ${issue?.message ?? "校验失败"}` },
        { status: 400 },
      )
    }
    const input = parsed.data

    // workspace 解析：显式 query/body 优先，缺省走 dev 上下文
    const ctx = await buildWorkspaceContext(req as Parameters<typeof buildWorkspaceContext>[0])
    const workspaceId = input.workspaceId || ctx.workspaceId
    if (!workspaceId) {
      return NextResponse.json({ success: false, error: "无法解析 workspaceId，请在 body 显式传入" }, { status: 400 })
    }

    // 渠道账号：传 projectId 走 project_cs（客服入口），否则走 personal（个人入口）。
    // 2026-11-07 入口隔离：dev mock 也必须按用途分开，不能再用单账号兼两个入口。
    const mockPurpose = input.projectId ? "project_cs" : "personal"
    let account = await prisma.imChannelAccount.findUnique({
      where: {
        workspaceId_channel_purpose: {
          workspaceId,
          channel: input.channel,
          purpose: mockPurpose,
        },
      },
    })
    if (!account && (input.ensureAccount ?? true)) {
      await upsertChannelAccount({
        workspaceId,
        channel: input.channel as "feishu" | "wecom" | "telegram" | "whatsapp" | "discord" | "slack",
        purpose: mockPurpose,
        displayName: `Mock ${input.channel}${mockPurpose === "project_cs" ? "（客服）" : ""}`,
        credentials: MOCK_CREDENTIALS[input.channel],
        enabled: true,
      })
      account = await prisma.imChannelAccount.findUnique({
        where: {
          workspaceId_channel_purpose: {
            workspaceId,
            channel: input.channel,
            purpose: mockPurpose,
          },
        },
      })
    }
    if (!account) {
      return NextResponse.json(
        { success: false, error: `渠道 ${input.channel} 的账号不存在（可传 ensureAccount=true 自动创建 mock 账号）` },
        { status: 404 },
      )
    }

    // 项目绑定（传入 projectId 时确保绑定最新；传 agentId 指定接待 Agent）
    if (input.projectId && account.projectId !== input.projectId) {
      await prisma.imChannelAccount.update({
        where: { id: account.id },
        data: { projectId: input.projectId },
      })
    }
    if (input.agentId !== undefined && account.agentId !== input.agentId) {
      await updateChannelAccount(
        workspaceId,
        input.channel as "feishu",
        { agentId: input.agentId },
        mockPurpose,
      )
    }

    // 模拟客户身份（稳定生成，保证同客户连续会话映射到同一会话）
    const senderId = input.senderId ?? `mock-${input.channel}-customer-001`
    const chatId = input.chatId ?? `mock-${input.channel}-chat-${senderId}`

    const result = await runInboundPipeline({
      channel: input.channel,
      messageId: `mock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      chatId,
      senderId,
      senderName: input.senderName ?? "Mock 客户",
      msgType: "text",
      text: input.text,
      traceId: `mock-ingress-${Date.now()}`,
      accountId: account.id,
      replyCredentials: MOCK_CREDENTIALS[input.channel],
      replyTarget: { receiveIdType: "chat_id", target: chatId },
      source: "dev-mock-ingress",
    })

    return NextResponse.json({
      success: true,
      data: {
        ...result,
        channel: input.channel,
        workspaceId,
        projectId: input.projectId ?? account.projectId,
        chatId,
        senderId,
        note: "mock 凭据的出站回执会失败（仅记日志）；Agent 回复已落库并广播到项目房间 SSE，可在项目空间「群聊/会话」查看",
      },
    })
  } catch (err) {
    logger.error("[dev/mock-ingress] 模拟入站失败", { error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "模拟入站失败" },
      { status: 500 },
    )
  }
}
