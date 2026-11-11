#!/usr/bin/env node
/**
 * ORRIX Slack MCP Server（官方办公应用插件 · 与飞书 schema 对齐的公共子集）
 *
 * 认证：SLACK_BOT_TOKEN（xoxb-…，需 channels:read / groups:read / chat:write / channels:history 作用域）
 * 工具：
 *   slack_list_chats     会话列表（conversations.list）
 *   slack_list_messages  会话历史（conversations.history）
 *   slack_send_message   发消息（chat.postMessage）——写操作，调用方先过审批
 *   slack_list_users     成员列表（users.list）
 *
 * 说明：Slack 无公开的「文档搜索/任务清单」通用 API，故不提供 search_docs/get_doc/list_tasks。
 */
import { createInterface } from "node:readline"

const BASE = "https://slack.com/api"
const BOT = process.env.SLACK_BOT_TOKEN?.trim()

async function api(method, { query, body } = {}) {
  if (!BOT) throw new Error("未配置 SLACK_BOT_TOKEN")
  const url = new URL(`${BASE}/${method}`)
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v))
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${BOT}`, "Content-Type": "application/json; charset=utf-8" },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json.ok !== true) throw new Error(`Slack API 失败: ${json.error ?? res.status}`)
  return json
}

const TOOLS = [
  {
    name: "slack_list_chats",
    description: "列出机器人可见的 Slack 频道（公共频道 + 已加入的私有频道）",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
    handler: async (a) => api("conversations.list", { query: { limit: a?.limit ?? 200, types: "public_channel,private_channel", exclude_archived: true } }),
  },
  {
    name: "slack_list_messages",
    description: "读取指定频道最近消息",
    inputSchema: { type: "object", properties: { channelId: { type: "string" }, limit: { type: "number" } }, required: ["channelId"] },
    handler: async (a) => api("conversations.history", { query: { channel: a.channelId, limit: a.limit ?? 50 } }),
  },
  {
    name: "slack_send_message",
    description: "向指定频道发送文本消息（写操作，调用方须先完成审批）",
    inputSchema: { type: "object", properties: { channelId: { type: "string" }, text: { type: "string" } }, required: ["channelId", "text"] },
    handler: async (a) => api("chat.postMessage", { body: { channel: a.channelId, text: a.text } }),
  },
  {
    name: "slack_list_users",
    description: "列出 Slack 工作区成员",
    inputSchema: { type: "object", properties: { limit: { type: "number" } } },
    handler: async (a) => api("users.list", { query: { limit: a?.limit ?? 200 } }),
  },
]
const MAP = new Map(TOOLS.map((t) => [t.name, t]))
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n")

async function handle(msg) {
  const { id, method, params } = msg
  if (method === "initialize") return send({ jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "orrix-slack-mcp", version: "0.1.0" } } })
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
