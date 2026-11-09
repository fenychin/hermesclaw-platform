# @orrix/feishu-mcp — 飞书官方办公应用插件（第一阶段）

MCP stdio server，把飞书开放平台能力暴露给 ORRIX 的 Web 端与 IM 端 Agent，
实现「渠道授权 = 平台能力」：Web 端与飞书端使用同一工具集，双向对等执行。

## 工具（第一阶段：读 + 发消息）

| 工具 | 用途 | 风险 |
|---|---|---|
| `feishu_list_chats` | 列出机器人所在群/会话 | low |
| `feishu_list_messages` | 读取会话最近消息 | low |
| `feishu_send_message` | 向会话发文本（调用方须先过审批门禁） | high（写） |
| `feishu_search_docs` | 搜索云文档 | low |
| `feishu_get_doc` | 读取文档纯文本 | low |
| `feishu_list_tasks` | 列出飞书任务 | low |

## 认证

复用工作区已授权的飞书自建应用凭据（与 IM 渠道 / 通知渠道同一套）：

```
FEISHU_APP_ID=cli_xxxxxxxx
FEISHU_APP_SECRET=xxxxxxxxxxxxxxxx
```

Server 内部换取 `tenant_access_token` 并缓存（过期前 60s 刷新）。
**不落盘、不回显**；生产由容器环境变量注入（与 `production.env` 同源）。

## 运行

```bash
pnpm -F @orrix/feishu-mcp start        # 或 node packages/feishu-mcp/src/index.mjs
```

MCP 客户端（apps/web 的 mcp-client / OpenClaw Gateway）以 stdio 方式拉起即可。

## 注册到插件市场（第二阶段）

1. 在 `/plugins` 管理端以 `McpServer` 形式登记：
   - name: `orrix-feishu`
   - transport: `stdio`
   - command: `node packages/feishu-mcp/src/index.mjs`
2. 安装时绑定当前工作区的飞书凭据（复用 `ImChannelAccount` 的加密凭据或 env）
3. 同步到 CapabilityRegistry（capabilityId = `mcp:orrix-feishu`）——见
   `apps/web/src/lib/server/mcp-bridge.ts` 的 `bridgeMcpToCapability`
4. 写操作（`feishu_send_message`）必须走 §6.2 审批门禁 + AuditLog

## 后续（企微 / Slack 对齐）

同一协议与工具 schema 对齐：

| 通用工具 | 飞书 | 企微 | Slack |
|---|---|---|---|
| `list_chats` | `im/v1/chats` | 应用会话列表 | `conversations.list` |
| `list_messages` | `im/v1/messages` | 消息接口 | `conversations.history` |
| `send_message` | `im/v1/messages` | 应用消息 | `chat.postMessage` |
| `search_docs` / `get_doc` | `drive/v1/files/search` / `docx raw_content` | 微盘/文档 | `search.files` / `files.info` |
| `list_tasks` | `task/v1/tasks` | 待办 | `tasks` (新版) |
