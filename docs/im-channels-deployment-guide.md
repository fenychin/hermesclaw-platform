# IM 渠道接入部署指南（P5）

> 覆盖范围：飞书 / 企业微信（国内）、Telegram / Discord / WhatsApp（国外）五渠道，从环境准备到联调验证的完整部署流程。
>
> 代码位置：`apps/web/src/lib/server/im/`（pipeline/路由/出站/队列）、`apps/web/src/app/api/openclaw/channels/webhook/[channel]/route.ts`（webhook 入口）、`packages/agent-os/src/adapter/channel/`（渠道适配器）。

## 1. 架构总览

```
┌─ 国内 ────────────────┐   ┌─ 国外 ─────────────────────────────┐
│ 飞书  ──webhook──┐    │   │ Telegram ──webhook──┐              │
│ 企微  ──webhook──┤    │   │ Discord  ──webhook──┤              │
└──────────────────┼────┘   │ WhatsApp ──Gateway WS ────┐       │
                   ▼        └───────────────────────────|───────┘
        POST /api/openclaw/channels/webhook/[channel]   │
        （限流 600/min/IP → 验签 → 解析）                 │
                   │                                    │
                   ▼                                    ▼
        ImInboundMessage 队列（channel+messageId 幂等去重）
                   │
                   ▼
        runInboundPipeline → im-router 分发
        /bind /help → 同步回执        chat → chat-turn 消费器（LLM 回合）
        /task → task-dispatch 消费器  /approve /reject → approval 消费器
                   │
                   ▼
        sendChannelReply 出站（Telegram Bot API / Discord Bot REST /
        飞书 IM API / 企微 API / WhatsApp Gateway WS）
```

- 四个 webhook 渠道是**无状态 HTTP 入口**；WhatsApp 走 **OpenClaw Gateway WebSocket**（个人号协议），无需配置 webhook URL。

- 入站消息全部落 `ImInboundMessage` 队列表，`channel+messageId` 唯一约束保证平台重推不重复消费。

- 业务写库仅限 IM 队列表与会话映射；其余为观测性记录（AuditLog / ExecutionEvent）。

## 2. 环境变量

| 变量                                                    | 必填           | 说明                                                                                            |
| ----------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------- |
| `SECRETS_ENCRYPTION_KEY`                              | ✅            | ≥32 字符。渠道凭据 AES-256-GCM 加密落库（`ImChannelAccount.encryptedCredentials`）；更换会导致已存凭据无法解密，需在管理端重新保存 |
| `OPENCLAW_GATEWAY_URL`                                | WhatsApp 时必填 | Gateway WS 地址，默认 `ws://127.0.0.1:18789`                                                       |
| `OPENCLAW_GATEWAY_TOKEN`                              | WhatsApp 时必填 | Gateway 握手 token；**未配置时 WhatsApp 网关链路整体关闭**（`isGatewayWsEnabled` 判定）                          |
| `OPENCLAW_WS_CLIENT_ENABLED`                          | 可选           | WS 客户端显式开关（默认由 TOKEN 是否配置决定）                                                                  |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | 可选           | webhook 分布式限流的存储；**未配置时自动降级为单实例内存限流**（多副本部署建议配置）                                              |
| `TRUSTED_PROXY_HOPS`                                  | 反代部署必填       | 位于反向代理/隧道之后时，取真实客户端 IP 需要回溯的头跳数；影响限流键 `webhook:{channel}:{ip}` 的准确性                           |
| `HERMES_VERSION`                                      | 可选           | WS 握手 client version 上报                                                                       |

## 3. 内网穿透（本地 + 隧道形态）

MVP 推荐形态：服务跑在本地，四渠道 webhook 通过隧道暴露公网。

以 cloudflared 为例：

```bash
cloudflared tunnel --url http://localhost:3000
# 输出形如 https://xxx-yyy.trycloudflare.com
```

frp / ngrok / 花生壳同理，目标端口指向 Hermes 服务（默认 3000）。

**webhook URL 规划**（在 IM 平台后台填写的回调地址）：

```
https://<公网域名>/api/openclaw/channels/webhook/feishu
https://<公网域名>/api/openclaw/channels/webhook/wecom
https://<公网域名>/api/openclaw/channels/webhook/telegram
https://<公网域名>/api/openclaw/channels/webhook/discord
```

注意：

1. 隧道层数（cloudflared 1 层、cloudflared+Nginx 2 层）写入 `TRUSTED_PROXY_HOPS`，否则限流把隧道出口 IP 当成所有用户 IP。
2. 平台回调有超时要求（飞书 5s / 企微 5s / Telegram 响应即 ACK），本实现同步路径只做「验签 → 入队 → 快速回执」，隧道延迟正常时均可满足。
3. 隧道域名变更后需同步更新各平台回调配置。

## 4. 四渠道配置步骤

凭据注入两种方式：**管理端 API 落库（推荐）** 或 `x-channel-credentials` 请求头（仅测试用）。DB 优先级高于 header；落库后 webhook 无需携带任何凭据头。

### 4.1 飞书

1. [飞书开放平台](https://open.feishu.cn/) 创建企业自建应用，开通机器人能力。
2. 申请权限：`im:message`（读取与发送单聊/群聊消息）。
3. 「事件与回调」→ 事件订阅：

   - 请求地址：`https://<公网域名>/api/openclaw/channels/webhook/feishu`

   - 记下 **Verification Token**（ encrypt 模式暂不支持，用明文 JSON 模式）

   - 订阅事件：`im.message.receive_v1`
4. 保存凭据：

```bash
curl -X POST https://<hermes域名>/api/im/channels \
  -H "Content-Type: application/json" -b "<session cookie>" \
  -d '{
    "channel": "feishu",
    "displayName": "Hermes 飞书机器人",
    "enabled": true,
    "credentials": {
      "appId": "cli_xxx",
      "appSecret": "xxx",
      "verificationToken": "xxx"
    }
  }'
```

凭据解析规则：`x-workspace-id` 头（或 `?workspaceId=`）精确匹配 → 未指定时若该渠道仅一个工作区启用则自动定位 → 多工作区启用返回 409 要求消歧。

### 4.2 企业微信

> ⚠️ **MVP 限制（生产前必读）**：当前企微验签为宽松模式（校验 `msg_signature` 头存在性 + echostr 存在性），未实现企微「回调模式」强制的 AES-256-CBC 消息加密与严格签名比对。真实企微回调推送的是加密 XML，本入口**只接受明文 JSON 测试形态**。因此企微渠道现阶段仅建议在受控网络内联调，生产启用前必须补齐加密回调实现（见 wecom.ts 中 M12+ 规划）。

1. 企微管理后台 → 应用管理 → 创建自建应用，记下 `AgentId` 与 `Secret`；「我的企业」页记下 `CorpID`。
2. 接收消息配置当前不可用加密回调（见上限制），明文联调直接向 webhook 端点 POST 测试 JSON（见第 8 节联调脚本）。
3. 保存凭据：

```bash
curl -X POST https://<hermes域名>/api/im/channels \
  -H "Content-Type: application/json" -b "<session cookie>" \
  -d '{
    "channel": "wecom",
    "enabled": true,
    "credentials": {
      "corpId": "ww_xxx",
      "corpSecret": "xxx",
      "agentId": "1000002"
    }
  }'
```

### 4.3 Telegram

1. [@BotFather](https://t.me/BotFather) → `/newbot` 创建 Bot，获得 `botToken`（形如 `123456:ABC-xxx`）。
2. 设置 webhook（推荐同时设置防伪造密钥）：

```bash
curl "https://api.telegram.org/bot<botToken>/setWebhook" \
  -d "url=https://<公网域名>/api/openclaw/channels/webhook/telegram" \
  -d "secret_token=<自定义随机密钥>"
```

`secret_token` 的值须与凭据中的 `secretToken` 一致（Telegram 会在每个回调携带 `X-Telegram-Bot-Api-Secret-Token` 头，服务端严格比对；不设置时降级为结构校验，不建议生产使用）。

1. 保存凭据：

```bash
curl -X POST https://<hermes域名>/api/im/channels \
  -H "Content-Type: application/json" -b "<session cookie>" \
  -d '{
    "channel": "telegram",
    "enabled": true,
    "credentials": {
      "botToken": "123456:ABC-xxx",
      "secretToken": "<setWebhook 用的同一密钥>"
    }
  }'
```

消息语义：`edited_message` 与原消息共用 `message_id`，经队列唯一约束天然去重（首投生效，编辑忽略）。

### 4.4 Discord

1. [Discord Developer Portal](https://discord.com/developers/applications) 创建应用 → Bot 页签获取 `botToken`；General Information 页签获取 **Public Key**（Ed25519，64 hex 字符）。
2. Interactions Endpoint URL：`https://<公网域名>/api/openclaw/channels/webhook/discord`（保存时 Discord 发送 type=1 PING，服务端验签后回 `{type:1}` 完成验证）。
3. 注册斜杠命令（应用内）：

```bash
curl -X POST "https://discord.com/api/v10/applications/<appId>/commands" \
  -H "Authorization: Bot <botToken>" -H "Content-Type: application/json" \
  -d '{"name":"bind","description":"绑定 Hermes 账号","options":[{"name":"code","type":3,"required":true,"description":"6 位绑定码"}]}'
```

同法注册 `help`、`task`（text 选项）、`ask`（text 选项）、`approve`/`reject`（checkpoint\_id 选项）。斜杠命令在服务端投影为文本协议 `/bind <code>` 等，im-router 零特判。

1. 保存凭据：

```bash
curl -X POST https://<hermes域名>/api/im/channels \
  -H "Content-Type: application/json" -b "<session cookie>" \
  -d '{
    "channel": "discord",
    "enabled": true,
    "credentials": {
      "botToken": "xxx",
      "publicKey": "<Developer Portal 的 Public Key>"
    }
  }'
```

注意：普通聊天消息不走 Interactions（仅斜杠命令推送），对话入口是 `/ask <text>`。

### 4.5 WhatsApp（OpenClaw Gateway，个人号协议）

- **无需 webhook URL**：入站消息由 OpenClaw Gateway 的 `session.message` 事件经 WS 推送，由 `whatsapp-gateway.ts` 消费后进入与四渠道相同的 pipeline。

- 前置：OpenClaw 网关已运行并完成个人号扫码登录；Hermes 配置 `OPENCLAW_GATEWAY_URL` + `OPENCLAW_GATEWAY_TOKEN`。

- 回声抑制：出站消息 ID 会登记（`registerWhatsappOutboundMessageId`），Gateway 回推的同 ID 消息不重复消费。

## 5. 用户绑定流程

1. 用户在 Web 端（目标工作区）生成 6 位数字绑定码（有效期限制，绑定后旧码作废）。
2. 用户在任意已接入渠道发送 `/bind <code>`。
3. im-router 消费绑定码，建立 `ImUserBinding`（channel+platformUserId → user+workspace），回执绑定成功。
4. 之后该用户发送 `/task`、`/approve`、`/reject` 或普通文本（进入工作区对话）均按绑定归属路由；未绑定用户发消息统一收到绑定引导。

## 6. 健康检查与运维

### 6.1 /api/health 的 IM 视图（ADMIN 视图）

```json
"im": {
  "ok": true,
  "queue": { "queued": 0, "processing": 1, "failedRecent": 0 },
  "whatsappGateway": {
    "enabled": true,
    "state": "ready",
    "connected": true,
    "reconnectAttempts": 0,
    "serverVersion": "...",
    "connId": "..."
  }
}
```

- `queue.queued` 持续增长 → 消费器停摆；`processing` 持续增长 → 消费器卡死或刚重启。

- `failedRecent`：近 1 小时 failed 终态计数。

- IM 视图查询失败**不会**把 /api/health 升级为 503（IM 是附属链路，不影响 Docker healthcheck 语义），仅标记 `im.ok=false`。

### 6.2 僵死消息回收

消费器进程崩溃/重启会让 `processing` 消息永久挂起。回收机制随每条入站流量触发（fire-and-forget）：将 `processing` 超过 **30 分钟**未回写终态的消息置为 `failed`（lastError 注明僵死回收）。阈值远超最长正常消费周期（LLM 对话回合，分钟级），不会误杀在途消息。

### 6.3 限流

- 位置：webhook 验签**之前**（匿名可达面先收敛）。

- 规则：每渠道每 IP 600 次/分钟，超限返回 429（IM 平台按自身退避策略重推）。

- 存储：配置 Upstash 为分布式限流（多副本共享配额）；未配置降级单实例内存限流。

## 7. 安全机制清单（P5 内建）

- 出站 HTTP 日志统一脱敏为 origin+pathname（Telegram botToken 内嵌路径、企微 corpSecret 内嵌 query 不会落日志）。

- access\_token 缓存 key 不含 secret（appId/corpId 标识缓存槽）。

- WS URL 同样脱敏（gateway-ws-client sanitizeWsUrl）。

- 验签现状：Telegram secretToken 严格比对 / Discord Ed25519 零依赖验签（扎实）；飞书明文模式校验 Verification Token + timestamp/nonce 头存在性；企微宽松（见 4.2 MVP 限制）。

- 凭据 AES-256-GCM 加密落库，管理端 API 需可写角色 session。

## 8. 端到端联调

服务启动后（apps/web 下 `npm run dev`）：

```bash
node scripts/verification/im-channels-e2e.mjs
# 可选参数：
#   --base-url http://localhost:3000   目标服务
#   --channel feishu|wecom|telegram|discord   只跑单渠道
#   --workspace <id>   多工作区启用同渠道时消歧
```

覆盖内容（无需真实 IM 平台，凭据经 `x-channel-credentials` 测试头注入）：

| 渠道       | 用例                                                                     |
| -------- | ---------------------------------------------------------------------- |
| 飞书       | url\_verification 握手回显 / 错误 token 401 / /help 分发 / 同 messageId 去重      |
| Telegram | secretToken 错误 401 / 正确头 /help 分发 / 同 message\_id 去重                   |
| Discord  | 本地 Ed25519 密钥对 PING 握手 / 篡改签名 401 / /help 斜杠命令投影 / 同 interaction id 去重 |
| 企微       | 缺 msg\_signature 401 / 带头 /help 分发 / 同 MsgId 去重                        |

预期：全部 ✅（`replySent=false` 属预期——测试凭据无法调用真实出站 API，回执失败不阻塞入站链路）。

注意事项：本地 DB 若已对某渠道启用 `ImChannelAccount`，路由会优先使用 DB 凭据导致验签断言失真——联调前停用对应渠道账号，或使 DB 凭据与脚本一致。

### 8.1 生产上线验证清单

> 下面的项在**本地不可真实触达**，因飞书/企微要求回调 URL 为公网 HTTPS（且飞书需备案域名）：
>
> - 扫码授权闭环（connect → 扫码 → callback/scan-confirm → connected）
>
> - 真实入站消息（平台主动推送）
>   这些必须到生产（或经内网穿透临时暴露 3000）验证。**验签逻辑本身**可在本地用 `scripts/verify-feishu-ingress.ts` 直接 POST 验证，无需回调可达。

本清单按「上线顺序」排列，建议部署后逐项勾选：

**A. 前置校验（无真实平台交互）**

- [ ] 服务健康检查通过：`GET /api/health` 200，ADMIN 视图 `im` 块可见（`queue` 计数 + WhatsApp 网关 WS 状态）

- [ ] 管理端登录后 `GET /api/im/channels` 返回已配置渠道，`enabled=true`

- [ ] 受影响新增/变更渠道凭据后，`GET /api/im/channels` 显示脱敏 `credentialHint`（确认加密落库成功）

- [ ] 本地验签逻辑冒烟（DB 凭据路径）：`npx tsx scripts/verify-feishu-ingress.ts` 4/4 通过（正/负 token + 缺头/带头）

- [ ] 分布式限流配置：如多副本部署，确认 `UPSTASH_REDIS_REST_URL/TOKEN` 已配；否则确认接受单实例内存限流

- [ ] `TRUSTED_PROXY_HOPS` 与反代/穿隧道层数一致（否则限流键拿到的全是代理 IP）

**B. 各渠道 Webhook 握手（平台侧回调地址可达后）**

- [ ] 飞书：事件订阅「请求地址」填 `https://<域名>/api/openclaw/channels/webhook/feishu`，保存成功（`challenge` 5s 内回显）

- [ ] Discord：Interactions Endpoint URL 保存成功（服务端回 `{type:1}`，Platform 通过 PING 校验）

- [ ] Telegram：`setWebhook` 成功（`getWebhookInfo` 返回 `ok:true`、无 `last_error`），且 `secret_token` 与凭据 `secretToken` 一致

- [ ] 企微：受控网络确认 `msg_signature` 头存在即可通过（MVP 宽松验签，见 §4.2 限制）

**C. 扫码授权闭环（仅生产 / 内网穿透）**

- [ ] 自动化页（或 IM 渠道页沿用入口）对飞书/企微发起连接，二维码可被 App 扫描

- [ ] 授权成功回调落地，状态由 `pending` → `connected`，弹窗自动关闭

- [ ] （可选）验证「一键沿用自动化凭据」：配置 `FEISHU_APP_ID/...` 或 `WECOM_*` 后，IM 渠道页出现沿用提示条，飞书仅需补 `verificationToken`

**D. 真实消息闭环（端到端，最核心）**

- [ ] 绑定前置：Web 端生成绑定码 → 手机在渠道发 `/bind <code>` → 回执绑定成功，`ImUserBinding` 建立

- [ ] 对话：发送普通文本 → `/api/health` 的 `queue.processing` 短暂出现 → 收到 agent 回复（出站送达）

- [ ] 任务下发：发 `/task <内容>` → 收到 ACK，后台真实下发任务并回推结果

- [ ] 幂等去重：平台重推同 `messageId` → `routed=deduplicate`、不加倍处理（可查 AuditLog 的 `webhook.received`）

- [ ] 出站回执：确认回复真实送达飞书/企微/Telegram/Discord，服务日志出站 URL 为脱敏后的 origin+pathname（无凭据泄漏）

- [ ] WhatsApp（若启用）：Gateway WS `connected=true`，会话消息入站 → agent 回复 → 回声不回推(被 `registerWhatsappOutboundMessageId` 抑制)

**E. 异常与恢复演练**

- [ ] 停用某渠道（`enabled=false`）后平台重推 → 入站走匿名/未配置路径且不崩

- [ ] 重启部署实例后，`processing` 卡了 30 分钟的消息被僵死回收置 `failed`（随下一条入站触发）

- [ ] Webhook 触发限流（可临时把阈值调低验证）→ 返回 429，平台按自身退避重推后恢复正常

**本地可先行、生产必须复核的边界总结**

| 链路                      | 本地                           | 生产（必须）     |
| ----------------------- | ---------------------------- | ---------- |
| webhook 验签逻辑（DB 凭据正/负向） | ✅ `verify-feishu-ingress.ts` | 复核         |
| url\_verification 握手回显  | ✅ 逻辑可测                       | ✅ 真实保存     |
| 扫码授权闭环                  | ⚠️ 仅自建确认页兜底                  | ✅ 官方 OAuth |
| 真实入站 / 出站送达             | ❌                            | ✅          |
| 绑定/对话/任务/审批闭环 | ⚠️ 可用 header 测试凭据跑 pipeline | ✅ 真机 |

### 8.2 多工作区同渠道的歧义与应对

IM 渠道凭据按**工作区隔离**（`ImChannelAccount` 唯一键 `workspaceId_channel`），普通用户在自己工作区接入互不污染。但需注意一个平台侧的硬约束：

> **Webhook 回调 URL 是应用级唯一的**——一个飞书应用（或一个 Telegram Bot / Discord App）只有一条回调地址，且平台推送该地址时不携带 Hermes 的 workspace 标识。

因此，**当同一部署上多个工作区对同一渠道都启用了账号时**，入站定位会出现歧义：

- 我的实现里 `findAccountForIngress` 在**未携带 workspace 标识**时，若该渠道有 ≥2 个启用账号 → 返回 `409`（`WORKSPACE_AMBIGUOUS`），要求调用方消歧。
- Webhook 请求**无法**自动带 workspace 头（平台不传），所以平台推送几乎必然命中歧义路径。

**应对策略（按单一部署的使用形态选择）：**

| 场景 | 正确做法 |
| --- | --- |
| **单工作区部署**（最常见，个人/单团队） | 无歧义，直接使用即可 |
| **多工作区需独立接入同一渠道** | 各工作区使用**不同的应用**（飞书自建应用 / 不同 Telegram Bot / Discord App），每个应用配独立的回调地址 → 各自唯一，天然无歧义 |
| **单一应用 + 多工作区共享** | 此场景下仅能有一个工作区启用的账号生效；其余工作区保持 `enabled=false`，或统一在**一个**工作区集中配置，其余工作区复用该账号目标 |

**为什么不做「按回调 origin 自动路由到各工作区」**：回调地址是应用级唯一，同一 URL 无法区分它属于哪个工作区；平台也不可能在回调请求里附带 Hermes 的 workspaceId。硬要做需要每工作区一套独立域名/应用，成本高于收益。

> 部署提示：开放给普通用户后，若出现 `409 WORKSPACE_AMBIGUOUS`，即为该渠道被多个工作区启用所致——按上表收敛为「单一启用」即可。

## 9. 故障排查速查

| 现象                                      | 排查                                             |
| --------------------------------------- | ---------------------------------------------- |
| 平台保存回调 URL 失败                           | 检查隧道可达性；飞书看 challenge 是否 5s 内回显（本实现同步回显）       |
| webhook 全部 401                          | 凭据与平台后台不一致；或本地 DB 凭据覆盖了预期                      |
| webhook 409                             | 渠道在多个工作区启用，平台侧无法携带 workspace 消歧 → 单渠道只在一个工作区启用 |
| 收到消息无回复且 health 的 `queue.processing` 堆积 | 消费器卡死；30 分钟后僵死回收会转 failed                      |
| 出站回复未送达                                 | 管理端核对凭据；查服务日志（出站 URL 已脱敏为 origin+pathname）     |
| Telegram webhook 设置失败                   | 先 `getWebhookInfo` 查看上次错误；证书/域名/TLS 要求见官方文档    |

