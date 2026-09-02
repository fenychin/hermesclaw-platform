#!/usr/bin/env node
/**
 * P5 端到端联调脚本：四渠道 webhook 模拟入站
 *
 * 目标：不依赖真实 IM 平台，向运行中的 Hermes webhook 端点投递与
 * 各平台推送格式一致的请求，验证「限流 → 验签 → 解析 → 入队 → 分发」
 * 全链路，以及 channel+messageId 幂等去重。
 *
 * 用法：
 *   node scripts/verification/im-channels-e2e.mjs \
 *     [--base-url http://localhost:3000] \
 *     [--channel all|feishu|wecom|telegram|discord] \
 *     [--workspace <workspaceId>]
 *
 * 前置：Hermes 服务已启动（apps/web 下 npm run dev）。
 *
 * 测试凭据经 x-channel-credentials 请求头注入（webhook 路由保留的测试
 * 回退路径，无需写库）。注意：若本地 DB 已对该渠道启用 ImChannelAccount，
 * 路由会优先使用 DB 凭据导致验签断言失真 —— 联调前请停用对应渠道账号，
 * 或让 DB 凭据与脚本一致。
 *
 * 出站回执因凭据为测试值会失败（replySent=false），属预期：回执失败在
 * pipeline 内部消化，脚本只断言入站链路（routed / inboundId / 去重）。
 *
 * Discord 说明：本地生成 Ed25519 密钥对，32 字节裸公钥 hex 注入凭据
 * （与 Developer Portal 公钥同构，剥 SPKI 前缀），验签必过 —— 自包含测试。
 *
 * 每次运行使用时间戳后缀生成消息 ID，可重复执行（不会与历史记录撞
 * 唯一约束；去重验证在单次运行内重发完成）。
 */

import { generateKeyPairSync, sign as cryptoSign, randomInt } from "node:crypto"

// ────────────────────────── 参数解析 ──────────────────────────

const args = {}
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i]
  if (arg.startsWith("--")) {
    const next = process.argv[i + 1]
    args[arg.slice(2)] = next && !next.startsWith("--") ? next : true
    if (next && !next.startsWith("--")) i++
  }
}

const baseUrl = String(args["base-url"] ?? "http://localhost:3000").replace(/\/+$/, "")
const onlyChannel = String(args.channel ?? "all")
const workspaceId = args.workspace ? String(args.workspace) : null

// ────────────────────────── 断言与输出 ──────────────────────────

/** @type {Record<string, { pass: number; fail: number; lines: string[] }>} */
const groups = {}
let totalFail = 0

function assert(channel, name, ok, detail = "") {
  const g = (groups[channel] ??= { pass: 0, fail: 0, lines: [] })
  if (ok) {
    g.pass++
    g.lines.push(`  ✅ ${name}${detail ? ` —— ${detail}` : ""}`)
  } else {
    g.fail++
    totalFail++
    g.lines.push(`  ❌ ${name}${detail ? ` —— ${detail}` : ""}`)
  }
}

function section(title) {
  console.log(`\n=== ${title} ===`)
}

// ────────────────────────── HTTP 辅助 ──────────────────────────

const WEBHOOK_PATH = "/api/openclaw/channels/webhook"

/**
 * 投递 webhook 请求。返回 { status, json }；非 JSON 响应 json 为 null。
 */
async function postWebhook(channel, { body, credentials, extraHeaders = {} }) {
  const headers = {
    "content-type": "application/json",
    ...(credentials ? { "x-channel-credentials": JSON.stringify(credentials) } : {}),
    ...(workspaceId ? { "x-workspace-id": workspaceId } : {}),
    ...extraHeaders,
  }
  let res
  try {
    res = await fetch(`${baseUrl}${WEBHOOK_PATH}/${channel}`, {
      method: "POST",
      headers,
      body,
    })
  } catch (err) {
    throw new Error(`webhook 请求失败（服务未启动？${baseUrl}）: ${err.message}`)
  }
  let json = null
  try {
    json = await res.json()
  } catch {
    // 非 JSON 响应（如握手特判返回体以外的情况）
  }
  return { status: res.status, json }
}

// ────────────────────────── 测试凭据（固定值，便于与 DB 侧比对） ──────────────────────────

const FEISHU_CREDS = { appId: "cli_e2e_test", appSecret: "e2e-test-secret", verificationToken: "e2e-verification-token" }
const WECOM_CREDS = { corpId: "ww_e2e_test", corpSecret: "e2e-test-secret", agentId: "1000002" }
const TELEGRAM_CREDS = { botToken: "123456:E2E-TEST-TOKEN", secretToken: "e2e-secret-token" }

// ────────────────────────── 渠道测试组 ──────────────────────────

/** 飞书：url_verification 握手 + 验签失败 + /help 分发 + 去重 */
async function testFeishu() {
  const ch = "feishu"
  section(`[feishu] 飞书`)
  const runId = `f${Date.now()}`

  // T1 握手：token 正确 → challenge 原样回显
  const challenge = `chw_${runId}`
  const h1 = await postWebhook(ch, {
    body: JSON.stringify({ type: "url_verification", challenge, token: FEISHU_CREDS.verificationToken }),
    credentials: FEISHU_CREDS,
  })
  assert(ch, "url_verification 握手（token 正确）", h1.status === 200 && h1.json?.challenge === challenge,
    `status=${h1.status} challenge=${h1.json?.challenge ?? "无"}`)

  // T2 握手：token 错误 → 401
  const h2 = await postWebhook(ch, {
    body: JSON.stringify({ type: "url_verification", challenge, token: "wrong-token" }),
    credentials: FEISHU_CREDS,
  })
  assert(ch, "url_verification 握手（token 错误）→ 401", h2.status === 401, `status=${h2.status}`)

  // T3 /help 消息 → 入队 + 分发为 help
  const msgId = `om_${runId}_help`
  const eventBody = JSON.stringify({
    schema: "2.0",
    header: { event_type: "im.message.receive_v1", app_id: FEISHU_CREDS.appId },
    event: {
      sender: { sender_id: { open_id: `ou_${runId}` } },
      message: {
        chat_id: `oc_${runId}`,
        message_id: msgId,
        message_type: "text",
        content: JSON.stringify({ text: "/help" }),
      },
    },
  })
  const m1 = await postWebhook(ch, {
    body: eventBody,
    credentials: FEISHU_CREDS,
    extraHeaders: {
      "x-lark-request-timestamp": String(Math.floor(Date.now() / 1000)),
      "x-lark-request-nonce": `n${randomInt(1e6)}`,
    },
  })
  const routed1 = m1.json?.data?.routed
  const inboundId1 = m1.json?.data?.inboundId
  assert(ch, "/help 消息分发 → help", m1.status === 200 && routed1 === "help" && !!inboundId1,
    `status=${m1.status} routed=${routed1} inboundId=${inboundId1 ?? "无"} traceId=${m1.json?.data?.traceId ?? "无"}`)

  // T4 幂等去重：同 messageId 重发 → deduplicated + 同 inboundId
  const m2 = await postWebhook(ch, {
    body: eventBody,
    credentials: FEISHU_CREDS,
    extraHeaders: {
      "x-lark-request-timestamp": String(Math.floor(Date.now() / 1000)),
      "x-lark-request-nonce": `n${randomInt(1e6)}`,
    },
  })
  const routed2 = m2.json?.data?.routed
  const inboundId2 = m2.json?.data?.inboundId
  assert(ch, "同 messageId 重发 → deduplicated", m2.status === 200 && routed2 === "deduplicated" && inboundId2 === inboundId1,
    `status=${m2.status} routed=${routed2} inboundId=${inboundId2 ?? "无"}（首次=${inboundId1 ?? "无"}）`)
}

/** Telegram：secretToken 头验签 + /help 分发 + 去重 */
async function testTelegram() {
  const ch = "telegram"
  section(`[telegram] Telegram`)
  const runId = Date.now() % 1_000_000_000
  const messageId = (runId % 1_000_000) + 1

  // T1 secretToken 错误 → 401
  const body1 = JSON.stringify({
    update_id: runId,
    message: { message_id: messageId, from: { id: 700000001, username: "e2e_tester" }, chat: { id: 700000001, type: "private" }, date: Math.floor(Date.now() / 1000), text: "/help" },
  })
  const h1 = await postWebhook(ch, {
    body: body1,
    credentials: TELEGRAM_CREDS,
    extraHeaders: { "x-telegram-bot-api-secret-token": "wrong-secret" },
  })
  assert(ch, "secretToken 错误 → 401", h1.status === 401, `status=${h1.status}`)

  // T2 secretToken 正确 → /help 分发
  const body2 = JSON.stringify({
    update_id: runId + 1,
    message: { message_id: messageId + 1, from: { id: 700000001, username: "e2e_tester" }, chat: { id: 700000001, type: "private" }, date: Math.floor(Date.now() / 1000), text: "/help" },
  })
  const m1 = await postWebhook(ch, {
    body: body2,
    credentials: TELEGRAM_CREDS,
    extraHeaders: { "x-telegram-bot-api-secret-token": TELEGRAM_CREDS.secretToken },
  })
  const routed1 = m1.json?.data?.routed
  const inboundId1 = m1.json?.data?.inboundId
  assert(ch, "/help 消息分发 → help", m1.status === 200 && routed1 === "help" && !!inboundId1,
    `status=${m1.status} routed=${routed1} inboundId=${inboundId1 ?? "无"}`)

  // T3 幂等去重
  const m2 = await postWebhook(ch, {
    body: body2,
    credentials: TELEGRAM_CREDS,
    extraHeaders: { "x-telegram-bot-api-secret-token": TELEGRAM_CREDS.secretToken },
  })
  const routed2 = m2.json?.data?.routed
  const inboundId2 = m2.json?.data?.inboundId
  assert(ch, "同 message_id 重发 → deduplicated", m2.status === 200 && routed2 === "deduplicated" && inboundId2 === inboundId1,
    `status=${m2.status} routed=${routed2} inboundId=${inboundId2 ?? "无"}（首次=${inboundId1 ?? "无"}）`)
}

/** Discord：本地 Ed25519 密钥对 + PING 握手 + 篡改签名拒绝 + /help 命令投影 + 去重 */
async function testDiscord() {
  const ch = "discord"
  section(`[discord] Discord`)
  const runId = `d${Date.now()}`

  // 自包含测试密钥：与 discord.ts 验签同构（SPKI DER 剥 12 字节前缀 → 32 字节裸公钥）
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const spkiDer = publicKey.export({ type: "spki", format: "der" })
  const rawPublicKeyHex = Buffer.from(spkiDer.subarray(12)).toString("hex")
  const CREDS = { botToken: "E2E.TEST.BOT.TOKEN", publicKey: rawPublicKeyHex }

  /** Ed25519 detached 签名：data = timestamp + rawBody */
  function signBody(rawBody) {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = cryptoSign(
      null,
      Buffer.concat([Buffer.from(timestamp, "utf8"), Buffer.from(rawBody, "utf8")]),
      privateKey
    ).toString("hex")
    return { "x-signature-ed25519": signature, "x-signature-timestamp": timestamp }
  }

  // T1 PING 握手（type=1）→ { type: 1 }
  const pingBody = JSON.stringify({ id: `int_${runId}_ping`, type: 1, channel_id: "900000000001" })
  const h1 = await postWebhook(ch, { body: pingBody, credentials: CREDS, extraHeaders: signBody(pingBody) })
  assert(ch, "PING 握手（type=1）→ { type: 1 }", h1.status === 200 && h1.json?.type === 1,
    `status=${h1.status} body=${JSON.stringify(h1.json)}`)

  // T2 篡改签名 → 401
  const h2 = await postWebhook(ch, {
    body: pingBody,
    credentials: CREDS,
    extraHeaders: { "x-signature-ed25519": "a".repeat(128), "x-signature-timestamp": String(Math.floor(Date.now() / 1000)) },
  })
  assert(ch, "篡改签名 → 401", h2.status === 401, `status=${h2.status}`)

  // T3 /help 斜杠命令（type=2）→ 投影文本 "/help" → 分发为 help
  const helpBody = JSON.stringify({
    id: `int_${runId}_help`,
    type: 2,
    application_id: "app_e2e_test",
    channel_id: "900000000001",
    data: { name: "help", options: [] },
    member: { user: { id: "700000002", username: "e2e_tester" } },
  })
  const m1 = await postWebhook(ch, { body: helpBody, credentials: CREDS, extraHeaders: signBody(helpBody) })
  const routed1 = m1.json?.data?.routed
  const inboundId1 = m1.json?.data?.inboundId
  assert(ch, "/help 斜杠命令 → help", m1.status === 200 && routed1 === "help" && !!inboundId1,
    `status=${m1.status} routed=${routed1} inboundId=${inboundId1 ?? "无"}`)

  // T4 幂等去重（Interaction id 即 messageId）
  const m2 = await postWebhook(ch, { body: helpBody, credentials: CREDS, extraHeaders: signBody(helpBody) })
  const routed2 = m2.json?.data?.routed
  const inboundId2 = m2.json?.data?.inboundId
  assert(ch, "同 interaction id 重发 → deduplicated", m2.status === 200 && routed2 === "deduplicated" && inboundId2 === inboundId1,
    `status=${m2.status} routed=${routed2} inboundId=${inboundId2 ?? "无"}（首次=${inboundId1 ?? "无"}）`)
}

/** 企业微信：宽松验签（msg_signature 头存在性）+ /help 分发 + 去重 */
async function testWecom() {
  const ch = "wecom"
  section(`[wecom] 企业微信`)
  const runId = `w${Date.now()}`

  const buildBody = (msgId) => JSON.stringify({
    FromUserName: "e2e_tester",
    ChatId: "e2e_tester",
    MsgId: msgId,
    MsgType: "text",
    Content: "/help",
    CreateTime: Math.floor(Date.now() / 1000),
    AgentID: 1000002,
  })

  // T1 缺 msg_signature 头 → 401（宽松验签要求头存在）
  const b1 = buildBody(`wm_${runId}_noSig`)
  const h1 = await postWebhook(ch, { body: b1, credentials: WECOM_CREDS })
  assert(ch, "缺 msg_signature 头 → 401", h1.status === 401, `status=${h1.status}`)

  // T2 带头 → /help 分发
  const b2 = buildBody(`wm_${runId}_help`)
  const m1 = await postWebhook(ch, { body: b2, credentials: WECOM_CREDS, extraHeaders: { msg_signature: "e2e-signature" } })
  const routed1 = m1.json?.data?.routed
  const inboundId1 = m1.json?.data?.inboundId
  assert(ch, "/help 消息分发 → help", m1.status === 200 && routed1 === "help" && !!inboundId1,
    `status=${m1.status} routed=${routed1} inboundId=${inboundId1 ?? "无"}`)

  // T3 幂等去重
  const m2 = await postWebhook(ch, { body: b2, credentials: WECOM_CREDS, extraHeaders: { msg_signature: "e2e-signature" } })
  const routed2 = m2.json?.data?.routed
  const inboundId2 = m2.json?.data?.inboundId
  assert(ch, "同 MsgId 重发 → deduplicated", m2.status === 200 && routed2 === "deduplicated" && inboundId2 === inboundId1,
    `status=${m2.status} routed=${routed2} inboundId=${inboundId2 ?? "无"}（首次=${inboundId1 ?? "无"}）`)
}

// ────────────────────────── 主流程 ──────────────────────────

async function main() {
  console.log(`P5 IM 渠道端到端联调`)
  console.log(`目标服务: ${baseUrl}${WEBHOOK_PATH}/{channel}`)

  // 预检：服务可达（health 200/503 都代表服务在线）
  try {
    const health = await fetch(`${baseUrl}/api/health`)
    console.log(`健康预检: /api/health → ${health.status}（服务在线）`)
  } catch {
    console.error(`❌ 服务不可达：${baseUrl} —— 请先在 apps/web 启动 npm run dev`)
    process.exit(1)
  }

  const want = (ch) => onlyChannel === "all" || onlyChannel === ch
  const runners = [
    ["feishu", testFeishu],
    ["telegram", testTelegram],
    ["discord", testDiscord],
    ["wecom", testWecom],
  ]

  for (const [ch, run] of runners) {
    if (!want(ch)) continue
    try {
      await run()
    } catch (err) {
      assert(ch, `${ch} 测试组执行异常`, false, err.message)
    }
  }

  // 汇总
  console.log(`\n=== 联调结果汇总 ===`)
  for (const [ch, g] of Object.entries(groups)) {
    console.log(`[${ch}] ${g.pass} 通过 / ${g.fail} 失败`)
    for (const line of g.lines) console.log(line)
  }
  const totalPass = Object.values(groups).reduce((s, g) => s + g.pass, 0)
  console.log(`\n总计: ${totalPass} 通过 / ${totalFail} 失败`)

  if (totalFail > 0) {
    console.log(`\n排查提示:`)
    console.log(`  1. 若验签类失败 —— 检查本地 DB 是否对该渠道启用了 ImChannelAccount（DB 凭据优先于测试头）`)
    console.log(`  2. 若 409 —— 多工作区启用同渠道，请追加 --workspace <workspaceId> 消歧`)
    console.log(`  3. 若 429 —— 触发了 webhook 限流（600/min/IP），稍后重试`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(`❌ 联调脚本异常: ${err.message}`)
  process.exit(1)
})
