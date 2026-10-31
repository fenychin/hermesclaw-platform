# AI 智能客服 —— 项目空间渠道接入指南（M3，2026-10-18）

> 适用场景：产品用户在 **WhatsApp / 飞书** 等渠道提问 → 消息经连接器进入项目空间客服会话 →
> 指定接待 Agent 即答 → AI 答不上时真人成员在项目空间接管 → 回复回传渠道。

## 一、使用流程（绑定即生效）

1. **准备项目空间**：项目内拉入至少一个智能体成员（项目左栏 → 成员条 → 添加智能体）。
2. **绑定渠道**：项目右栏「项目上下文」→ 板块 5「智能客服渠道」→ 选择渠道账号 + 接待 Agent → 绑定。
   - 管理接口：`PATCH /api/im/channels/{channel}`，body `{ "projectId": "...", "agentId": "..." }`（解绑传 null）。
3. **客户消息进入**：该渠道任何**未绑定平台账号**的发送者（= 外部客户）消息将免 `/bind`
   直接路由进项目客服会话（每个外部客户聊天一个会话，标题 `客服 <昵称>（渠道）`）。
4. **接待 Agent 即答**：绑定指定的 agentId（未指定则项目第一个 AGENT 成员）自动回复，
   回复同时：① 出站回渠道客户 ② 广播到项目房间 SSE（群聊/会话实时可见）。
5. **转人工**：Agent 答不上（LLM 失败/空回复/机密拦截）→ 会话自动置 `humanTakeoverMode=pending`，
   房间广播 `room.takeover.changed` 事件 + 客户收到「已通知人工客服」提示；
   真人成员在项目空间回复该会话 → 接管锁定（`active`，AI 静默），回复同步出站给客户；
   处理完成后群主可 `PATCH /api/projects/{id}/chat` body `{ "humanTakeoverMode": "none", "conversationId": "..." }` 交还 AI。

## 二、开发环境验证（Mock 入站）

无需真实渠道，`DEV_BYPASS_AUTH=true` 下直接：

```bash
curl -X POST http://localhost:3000/api/dev/im/mock-ingress \
  -H "Content-Type: application/json" \
  -d '{
    "channel": "whatsapp",
    "projectId": "<项目ID>",
    "text": "你们的退货政策是什么？",
    "senderName": "张先生"
  }'
```

- 首次调用自动创建 mock 渠道账号并绑定项目（`ensureAccount` 默认 true）；
- mock 凭据的**出站回执会失败**（仅记日志）—— Agent 回复仍会落库并广播到项目房间，可在
  项目空间「群聊」Tab 或项目会话列表验证；
- 生产环境该端点一律 403（`/api/dev/im` 仅 dev 白名单）。

## 三、真实渠道接入

### 飞书（webhook 推送）

1. 飞书开放平台创建**企业自建应用**，开启「事件与回调」→ 订阅消息事件
   `im.message.receive_v1`。
2. 请求地址配置为公网可达的：`https://<你的域名>/api/openclaw/channels/webhook/feishu`
   （本地开发用内网穿透，如 `ngrok http 3000` / `cloudflared tunnel`）。
3. 在 Web 端「设置 → IM 渠道」创建飞书渠道账号，填入 `appId` / `appSecret`
   （`verificationToken` 可留空，首次 url_verification 握手自动学习捕获）。
4. 按上文「一、使用流程」把该渠道账号绑定到项目。

### WhatsApp（个人号，OpenClaw Gateway WS 常驻）

1. 本机或可达服务器运行 **OpenClaw Gateway**（监听 `ws://127.0.0.1:18789`），
   完成 WhatsApp 个人号扫码登录。
2. 环境变量：
   ```bash
   OPENCLAW_GATEWAY_URL=ws://127.0.0.1:18789
   OPENCLAW_GATEWAY_TOKEN=<gateway token>
   # 可选显式开关（默认配置了 token 即启用）
   # OPENCLAW_WS_CLIENT_ENABLED=true
   ```
3. 重启 web 服务，日志出现 `[gateway-ws]` 已连接、`WhatsApp gateway 入站监听: 启用` 即生效。
4. Web 端「设置 → IM 渠道」创建 whatsapp 渠道账号（`phone` 填个人号 E164），绑定项目。

### 其他渠道

企微 / Telegram / Discord 走 webhook（`/api/openclaw/channels/webhook/{channel}`），
凭据与配置同飞书范式；Telegram 需 Bot Token + setWebhook（保存账号时服务端自动注册并生成
secret_token 防伪造），Discord 需 Bot Token + Interactions 公钥。

## 四、链路架构（复用关系）

```
渠道消息（webhook / gateway-ws）
  → im/inbound-pipeline（ImInboundMessage 幂等队列）
  → im-router：账号绑定项目且发送者未绑定 → project_chat_routed（免 /bind）
      ↳ chat-mappings.getOrCreateProjectExternalChatMapping（每客户聊天一个项目会话）
  → im/project-chat-turn：客户消息落库 + 房间 SSE 广播
      → project-chat-agent-service：接待 Agent 即答（项目上下文 + 治理条款[§6.7] + 记忆）
      → 失败 → humanTakeoverMode=pending + room.takeover.changed（转人工）
      → 成功 → sendChannelReply 出站 + 房间 SSE 广播
  → 真人回复（POST /api/projects/{id}/chat/messages { conversationId }）
      → pending→active 接管锁定 + 出站中继（ImChatMapping → 渠道）
      → PATCH humanTakeoverMode=none 交还 AI
```

## 五、治理与边界

- 渠道绑定变更审计：`im.channel.updated`（detail 记录 projectId/agentId 变更）。
- 消息审计：`conversation.message`（§6.2.1 已注册动作）。
- 机密防护：Agent 回复经 `checkConfidentialLeak` 检查，泄露内容不入库不出站（§6.7）。
- 回环防护：入站管线三重去重（channel+messageId 幂等 / 角色过滤 / 出站 messageId 登记）。
- 生产部署：本功能不改变第十三章拓扑；SSE 房间流为进程内广播（单活跃色可用），
  水平扩容前需接入 Redis PubSub（`registerEventPublisher` seam）。
