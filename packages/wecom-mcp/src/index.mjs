#!/usr/bin/env node
/**
 * ORRIX 企业微信 MCP Server（官方办公应用插件 · 与飞书 schema 对齐的公共子集）
 *
 * 认证：WECOM_CORP_ID / WECOM_CORP_SECRET（与 IM 渠道同一套自建应用凭据）
 * 工具：
 *   wecom_send_message   发送应用消息（touser 或 chatid）——写操作，调用方先过审批
 *   wecom_list_departments  部门列表
 *   wecom_list_users     部门成员
 *   wecom_get_user       成员详情
 *
 * 说明：企业微信公开 API 无「列出全部会话/消息历史」能力（会话内容存档需单独开通），
 *      因此 list_chats/list_messages 不在本插件提供；能力边界见 README。
 */
import { createInterface } from "node:readline"

const BASE = "https://qyapi.weixin.qq.com/cgi-bin"
const CORP_ID = process.env.WECOM_CORP_ID?.trim()
const CORP_SECRET = process.env.WECOM_CORP_SECRET?.trim()
let cachedToken = null
let expireAt = 0

async function token() {
  if (cachedToken && Date.now() < expireAt) return cachedToken
  if (!CORP_ID || !CORP_SECRET) throw new Error("未配置 WECOM_CORP_ID / WECOM_CORP_SECRET")
  const res = await fetch(`${BASE}/gettoken?corpid=${encodeURIComponent(CORP_ID)}&corpsecret=${encodeURIComponent(CORP_SECRET)}`)
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json.errcode !== 0 || !json.access_token) {
    throw new Error(`企业微信 access_token 获取失败 ${json.errcode ?? res.status}: ${json.errmsg ?? ""}`)
  }
  cachedToken = json.access_token
  expireAt = Date.now() + Math.max((json.expires_in ?? 7200) - 60, 60) * 1000
  return cachedToken
}

async function api(path, { method = "GET", query, body } = {}) {
  const t = await token()
  const url = new URL(`${BASE}${path}`)
  url.searchParams.set("access_token", t)
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v))
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json; charset=utf-8" }, body: body ? JSON.stringify(body) : undefined })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || (json.errcode !== undefined && json.errcode !== 0)) {
    throw new Error(`企业微信 API 失败 ${json.errcode ?? res.status}: ${json.errmsg ?? ""}`)
  }
  return json
}

const TOOLS = [
  {
    name: "wecom_send_message",
    description: "发送企业微信应用消息（touser 或 chatid 二选一；写操作，调用方须先完成审批）",
    inputSchema: { type: "object", properties: { toUser: { type: "string" }, chatId: { type: "string" }, text: { type: "string" } }, required: ["text"] },
    handler: async (a) => api("/message/send", { method: "POST", body: { touser: a.toUser, chatid: a.chatId, msgtype: "text", text: { content: a.text }, agentid: Number(process.env.WECOM_AGENT_ID ?? 0) || undefined } }),
  },
  {
    name: "wecom_list_departments",
    description: "列出企业微信部门",
    inputSchema: { type: "object", properties: {} },
    handler: async () => api("/department/list", {}),
  },
  {
    name: "wecom_list_users",
    description: "列出部门成员（默认根部门 1，递归）",
    inputSchema: { type: "object", properties: { departmentId: { type: "number" } } },
    handler: async (a) => api("/user/list", { query: { department_id: a?.departmentId ?? 1, fetch_child: 1 } }),
  },
  {
    name: "wecom_get_user",
    description: "获取成员详情",
    inputSchema: { type: "object", properties: { userId: { type: "string" } }, required: ["userId"] },
    handler: async (a) => api("/user/get", { query: { userid: a.userId } }),
  },
]
const MAP = new Map(TOOLS.map((t) => [t.name, t]))
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n")

async function handle(msg) {
  const { id, method, params } = msg
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "orrix-wecom-mcp", version: "0.1.0" } } })
  if (method === "tools/list") return send({ jsonrpc: "2.0", id, result: { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) } })
  if (method === "tools/call") {
    const tool = MAP.get(params?.name)
    if (!tool) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `未知工具: ${params?.name}` } })
    try {
      const data = await tool.handler(params?.arguments ?? {})
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data).slice(0, 20000) }] } })
    } catch (err) {
      return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `工具执行失败: ${err instanceof Error ? err.message : String(err)}` }], isError: true } })
    }
  }
  if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} })
  if (id === undefined) return
  return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `未实现的方法: ${method}` } })
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", (line) => {
  const t = line.trim()
  if (!t) return
  let m
  try { m = JSON.parse(t) } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) }
  void handle(m).catch((e) => { if (m?.id !== undefined) send({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } }) })
})
