#!/usr/bin/env node
/**
 * ORRIX 飞书 MCP Server（官方办公应用插件 · 第一阶段）
 *
 * 协议：MCP over stdio（JSON-RPC 2.0，行分隔）
 *   - initialize / tools/list / tools/call
 * 认证：复用工作区已授权的飞书自建应用凭据（FEISHU_APP_ID / FEISHU_APP_SECRET），
 *       server 内部换 tenant_access_token 并缓存到过期前 60s。
 *
 * 工具（第一阶段：读 + 发消息）：
 *   feishu_list_chats        列出机器人所在群/会话
 *   feishu_list_messages     读取指定会话最近消息
 *   feishu_send_message      向指定 chat_id 发送文本（写操作，调用方须先过审批门禁）
 *   feishu_search_docs       搜索云文档（drive 文件搜索）
 *   feishu_get_doc           读取文档纯文本（docx raw_content）
 *   feishu_list_tasks        列出任务清单
 *
 * 说明：本进程只做协议与 API 封装，不做策略决策；写操作风险等级由调用方
 *      （apps/web 的审批门禁）判定，MCP 侧仅执行。
 */
import { createInterface } from "node:readline"

const FEISHU_BASE = "https://open.feishu.cn/open-apis"
const APP_ID = process.env.FEISHU_APP_ID?.trim()
const APP_SECRET = process.env.FEISHU_APP_SECRET?.trim()

let cachedToken = null
let tokenExpireAt = 0

async function tenantToken() {
  if (cachedToken && Date.now() < tokenExpireAt) return cachedToken
  if (!APP_ID || !APP_SECRET) {
    throw new Error("未配置 FEISHU_APP_ID / FEISHU_APP_SECRET")
  }
  const res = await fetch(`${FEISHU_BASE}/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET }),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json.code !== 0 || !json.tenant_access_token) {
    throw new Error(`tenant_access_token 获取失败 ${json.code ?? res.status}: ${json.msg ?? ""}`)
  }
  cachedToken = json.tenant_access_token
  tokenExpireAt = Date.now() + Math.max((json.expire ?? 7200) - 60, 60) * 1000
  return cachedToken
}

async function api(path, { method = "GET", query, body } = {}) {
  const token = await tenantToken()
  const url = new URL(`${FEISHU_BASE}${path}`)
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v))
  }
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || (json.code !== undefined && json.code !== 0)) {
    throw new Error(`飞书 API 失败 ${json.code ?? res.status}: ${json.msg ?? JSON.stringify(json).slice(0, 200)}`)
  }
  return json.data ?? json
}

const TOOLS = [
  {
    name: "feishu_list_chats",
    description: "列出飞书机器人所在的群/会话（最多 50 个）",
    inputSchema: { type: "object", properties: { pageSize: { type: "number" } } },
    handler: async (args) => api("/im/v1/chats", { query: { page_size: args?.pageSize ?? 50 } }),
  },
  {
    name: "feishu_list_messages",
    description: "读取指定飞书会话（chat_id）的最近消息",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string" },
        pageSize: { type: "number" },
      },
      required: ["chatId"],
    },
    handler: async (args) =>
      api("/im/v1/messages", {
        query: { container_id_type: "chat", container_id: args.chatId, page_size: args.pageSize ?? 20, sort_type: "ByCreateTimeDesc" },
      }),
  },
  {
    name: "feishu_send_message",
    description: "向指定飞书会话发送文本消息（写操作，调用方须先完成审批/授权）",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string" },
        text: { type: "string" },
      },
      required: ["chatId", "text"],
    },
    handler: async (args) =>
      api("/im/v1/messages", {
        method: "POST",
        query: { receive_id_type: "chat_id" },
        body: { receive_id: args.chatId, msg_type: "text", content: JSON.stringify({ text: args.text }) },
      }),
  },
  {
    name: "feishu_search_docs",
    description: "搜索飞书云文档（按关键字）",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, count: { type: "number" } },
      required: ["query"],
    },
    handler: async (args) =>
      api("/drive/v1/files/search", {
        query: { search_key: args.query, count: args.count ?? 20 },
      }),
  },
  {
    name: "feishu_get_doc",
    description: "读取飞书文档纯文本内容（docx 文档）",
    inputSchema: {
      type: "object",
      properties: { documentId: { type: "string" } },
      required: ["documentId"],
    },
    handler: async (args) => api(`/docx/v1/documents/${encodeURIComponent(args.documentId)}/raw_content`, {}),
  },
  {
    name: "feishu_list_tasks",
    description: "列出飞书任务（我的任务清单）",
    inputSchema: { type: "object", properties: { pageSize: { type: "number" } } },
    handler: async (args) => api("/task/v1/tasks", { query: { page_size: args?.pageSize ?? 50 } }),
  },
]

const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]))

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n")
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result })
}

function replyError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } })
}

async function handle(msg) {
  const { id, method, params } = msg
  if (method === "initialize") {
    return reply(id, {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "orrix-feishu-mcp", version: "0.1.0" },
    })
  }
  if (method === "tools/list") {
    return reply(id, {
      tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    })
  }
  if (method === "tools/call") {
    const name = params?.name
    const tool = TOOL_MAP.get(name)
    if (!tool) return replyError(id, -32602, `未知工具: ${name}`)
    try {
      const data = await tool.handler(params?.arguments ?? {})
      return reply(id, { content: [{ type: "text", text: JSON.stringify(data).slice(0, 20000) }] })
    } catch (err) {
      return reply(id, { content: [{ type: "text", text: `工具执行失败: ${err instanceof Error ? err.message : String(err)}` }], isError: true })
    }
  }
  if (method === "ping") return reply(id, {})
  // 通知（无 id）不回复
  if (id === undefined) return
  return replyError(id, -32601, `未实现的方法: ${method}`)
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
  }
  void handle(msg).catch((err) => {
    if (msg?.id !== undefined) replyError(msg.id, -32603, err instanceof Error ? err.message : String(err))
  })
})
