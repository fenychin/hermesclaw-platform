# 08 连接器、IM 渠道与 OpenClaw 执行运行时（Code Wiki）

> 信息核对时间 2026-09-07，分支 `V3.00.23.00-Beta`。所有文件路径与模型行号均按仓库当前源码核对，不以过期 md 描述为准。

本章覆盖三条链路：

1. **连接器（Connector）**：从元数据/表单/连接设置（设置→审批→执行）、自动化等级、OAuth 待连接存储，到 13 个真实连接器实现；
2. **IM 渠道与外呼**：`/api/notification-channels/**` 通知渠道、`/api/openclaw/channels/**` 渠道管理/发送/入站 webhook，以及 `lib/server/im/*` 入站管线；
3. **OpenClaw 执行运行时（web 侧适配器）**：`apps/web/src/lib/server/adapters/openclaw/`、网关 CLI/WS 通信、设备配对、运行时池/实例/租约模型，以及与 `packages/agent-os/src/adapter`（纯传输层）的职责分工。

事件契约类型统一来自 `@orrix/agent-os/event-contracts`（packages/agent-os）；数据库模型见 [prisma/schema.prisma](../../prisma/schema.prisma)。

## 1. 连接器总览与注册

### 1.1 顶层服务文件清单

| 文件 | 职责 | 关键导出（行号） |
| --- | --- | --- |
| [connector-registry.ts](../../apps/web/src/lib/server/connector-registry.ts) | 从 DB `Connector.config`（mapping.yaml 打包 JSON）解析统一配置：支持直接 ID、`workspaceId:connectorId` 前缀与后缀模糊匹配三级查找 | `ConnectorConfig`(L3)、`getConnectorConfig`(L29) |
| [connectors/connector-registry.ts](../../apps/web/src/lib/server/connectors/connector-registry.ts) | 把连接器注册为 CapabilityRegistry 能力（`registerConnectorToCapability`），`registerAllConnectors` 批量注册 | `registerConnectorToCapability`(L54)、`registerAllConnectors`(L150) |
| [connectors/connector-schema.ts](../../apps/web/src/lib/server/connectors/connector-schema.ts) | 统一输入/输出 Schema（U3，v3.44.10-dev）。`ConnectorType` 13 个（L39：6 builtin + 7 OAuth/API Key），`CONNECTOR_METADATA`(L278) 提供 displayName/description/capabilityType/默认版本；`buildConnectorInputSchema`(L103)/`buildConnectorOutputSchema`(L244) 生成 CapabilityRegistration 用 JSON Schema | `ConnectorType`、`CONNECTOR_METADATA`、`buildSuccessOutput`/`buildFailureOutput` |
| [connectors.ts](../../apps/web/src/lib/server/connectors.ts) | 连接器服务端逻辑：租约生命周期（acquire/release/check/expire）与富化查询 | `acquireLease`(L321)、`releaseLease`(L388)、`checkLeaseValid`(L437)、`expireStaleLeases`(L464)、`getEnrichedConnectors`(L541，从 ActionReceipt 算真实健康度) |
| [connector-form-metadata.ts](../../apps/web/src/lib/server/connector-form-metadata.ts) | 凭据表单元数据解析：优先 `envVars` 结构化数组，回退行业包 `requiredEnvVars` 字符串数组 → 表单对象（统一两种来源，修复"缺少必需凭证字段"死胡同） | `FormEnvVar`(L12)、`resolveFormEnvVars`(L24) |
| [connector-mutations.ts](../../apps/web/src/lib/server/connector-mutations.ts) | 连接器变更：`patchConnector`（含治理校验）、`deleteConnector` | `patchConnector`(L19)、`deleteConnector`(L46) |
| [connector-setup-service.ts](../../apps/web/src/lib/server/connector-setup-service.ts) | 「设置连接器」（写凭据）编排：`ConnectorSetupSchema`(L11) zod 校验 credentials/endpoint/testBeforeSave/confirmRiskAcknowledged；保存前可选健康检测（`healthCheckUrl` 支持 `${VAR}` 插值，5s 超时，失败 424）；凭据 `encryptCredential` 加密 | `setupConnector`(L114)、`ConnectorSetupValidationError`(L33) |
| [connector-setup-execution-service.ts](../../apps/web/src/lib/server/connector-setup-execution-service.ts) | 「执行已批准设置」：审批放行后把加密凭据真正落库/启用 | `executeApprovedConnectorSetup`(L53)、`ExecuteApprovedSetupResult`(L34) |
| [connector-automation.ts](../../apps/web/src/lib/server/connector-automation.ts) | 自动化等级与激活门禁：L1-L4 判定、健康归一化、L3/L4 激活需审批 | `resolveAutomationLevel`(L53)、`normalizeConnectorHealth`(L82)、`requiresApproval`(L116)、`checkConnectorActivationGate`(L141)、`requestConnectorActivationApproval`(L253) |
| [connector-binding-proposal-service.ts](../../apps/web/src/lib/server/connector-binding-proposal-service.ts) | Agent↔连接器绑定提案（沿用 SkillBinding 提案治理模式） | `createConnectorBindingProposal`(L51)、`getAgentConnectorBindings`(L210) |
| [connectors/connector-oauth-store.ts](../../apps/web/src/lib/server/connectors/connector-oauth-store.ts) | OAuth「一键授权」state 会话存储：state 即凭证，回调路由免 RBAC 按 state 反查 workspaceId/connectorId；5 分钟 TTL、单次消费删除防重放；内存 Map 挂 `globalThis.__connectorOAuthStore`（跨 route handler 实例共享） | `startConnectorOAuth`(L50)、`consumeConnectorOAuth`(L61)、`peekConnectorOAuth`(L70) |
| [src/lib/connector-deep-link.ts](../../apps/web/src/lib/connector-deep-link.ts) | 连接器深链：创建入口、凭据页深链与「授权回调后回到哪」的决策解析（客户端纯函数） | `buildBrainConnectorsPath`/`buildConnectorCredentialDeepLink`、`resolveConnectorDeepLink`(L64) |

### 1.2 数据模型（模型行号按 schema.prisma）

| 模型 | 行号 | 关键字段 |
| --- | --- | --- |
| `Connector` | L586 | id、workspaceId、name/iconEmoji/description、status（默认 available）、category、source（builtin/industry-pack/custom）、health、config Json（SMTP/IMAP 等映射配置）、rateLimit 系列（每小时限额与用量）、packId、`requiredAutomationLevel`（L1-L4）、lastHeartbeatAt |
| `ConnectorSetup` | L2736 | `@@unique([workspaceId, connectorId])`，encryptedCredentials（AES-256-GCM）、status（默认 active）、riskLevel |
| `ConnectorLease` | L2094 | leaseId、connectorId、runtimeId（默认 `openclaw-runtime`）、expiresAt、scope JSON（如 read/send/write）、maxRiskLevel、status（active/pending_approval/expired/revoked）、traceId、approvalSnapshotId、policySnapshotVersion（M11.1 治理补齐，与 RuntimeLeaseRequest 对齐） |
| `Inquiry`（email 同步目标） | L985 | fromCountry/companyName/summary/priority/channel/receivedAt 等 |

### 1.3 「设置（Setup）」链路：设置 → 审批 → 执行

1. 前端按 `connector-form-metadata` 渲染凭据表单；POST `/api/connectors/[id]/setup` → `setupConnector`：zod 校验 → 可选健康检测 → 加密凭据写 `ConnectorSetup`（upsert）→ 按 `requiredAutomationLevel`/`requiresApproval` 决定返回 `requiresApproval`。
2. 需审批时走 `checkConnectorActivationGate`/`requestConnectorActivationApproval`（与 approval.ts 的 ApprovalCheckpoint 24h 过期联动，见 06 章）。
3. 审批通过后 `executeApprovedConnectorSetup`（connector-setup-execution-service）真正启用凭据。

### 1.4 API 路由（连接器面）

- `/api/connectors`：GET 列表（`getEnrichedConnectors`，与脑页同数据源）+ POST 创建（L3/L4 建 ApprovalCheckpoint + 审计）。
- `/api/connectors/[id]`：PATCH/DELETE（`patchConnector`/`deleteConnector`）。
- `/api/connectors/[id]/oauth/start`、`/oauth/callback`：OAuth 一键授权（state 经 connector-oauth-store）。
- `/api/connectors/[id]/execute|test|health|usage|leases|receipts`：执行/连通性测试/健康/用量/租约/回执查询。
- `/api/connectors/email/sync|send|logs`：IMAP 同步询盘、SMTP 发送、发送日志。
- `/api/brain/connectors`（+`[id]/activation-approval`）：脑页面专用 PATCH 治理端点（富化 + L3/L4 激活审批），与基础 `/api/connectors` 并存不重复。

## 2. 具体连接器实现（lib/server/connectors/）

### 2.1 目录与代表性连接器职责表

| 文件 | 连接器 | 职责 |
| --- | --- | --- |
| [email-connector.ts](../../apps/web/src/lib/server/connectors/email-connector.ts) | email（capability `built-in.email`，L48） | 模板渲染（`renderEmailTemplate`）、退订链接注入（`{{UNSUBSCRIBE_LINK}}`）、限流（默认 100/时）、SMTP 直发 `sendSmtpNative`/统一 `sendEmail`(L534)、重试 3 次间隔 5s、发送日志 `listEmailSendLogs` |
| [email/smtp-sender.ts](../../apps/web/src/lib/server/connectors/email/smtp-sender.ts) | 发件底层 | `loadSmtpConfig`(L24，env)、`createSmtpTransporter`(L78，nodemailer)、`sendEmail`(L103)、`verifySmtpConnection`(L136) |
| [email/imap-client.ts](../../apps/web/src/lib/server/connectors/email/imap-client.ts) | 收件底层 | `loadImapConfig`(L24)、`createImapClient`(L64，ImapFlow)、`fetchUnseenEmails`(L89)、`markAsSeen`(L124)，返回 `EmailSummary` |
| [email/sync-connector.ts](../../apps/web/src/lib/server/connectors/email/sync-connector.ts) | email 同步 | `createEmailConnector`(L87) 封装 fetchUnseen/markSeen/dispose；`EMAIL_TOOL_ID = "email-imap-smtp"` |
| [email/inquiry-parser.ts](../../apps/web/src/lib/server/connectors/email/inquiry-parser.ts) | 询盘解析 | `parseInquiryFromEmail`(L32)/`parseInquiriesFromEmails`(L63)：提取 fromCountry/companyName/summary/priority/channel → `ParsedInquiry` |
| [github-connector.ts](../../apps/web/src/lib/server/connectors/github-connector.ts) | github | 仓库抓取（`fetchGitHubRepoContents` L164）、`parseGitHubUrl`(L138)、`fetchExternalUrl`(L557)、`searchDuckDuckGo`(L669)、curl/PowerShell 兜底、`cleanHtmlToText`(L467)；出站可走 `OUTBOUND_PROXY` |
| [github-oauth.ts / google-oauth.ts / microsoft-oauth.ts](../../apps/web/src/lib/server/connectors/) | 三方 OAuth 授权构造 | 各含 buildAuthorizeUrl/exchangeCodeForToken；env：`GITHUB_CLIENT_ID/SECRET/REDIRECT_URI/SCOPES`、`GOOGLE_OAUTH_CLIENT_ID/SECRET/REDIRECT_URI/SCOPES`、`MS_AUTH_CLIENT_ID/SECRET/TENANT_ID(默认 common)/REDIRECT_URI/SCOPES` |
| [oauth-providers.ts](../../apps/web/src/lib/server/connectors/oauth-providers.ts) | OAuth 注册表 | `OAUTH_REGISTRY_TYPES = ["github","gmail","outlook"]`(L47)；`getOAuthProvider`(L164)/`getOAuthConfig`(L172) |
| [http-connector.ts](../../apps/web/src/lib/server/connectors/http-connector.ts) | http | 通用 HTTP 执行（GET/POST/PUT/DELETE） |
| [code-executor-connector.ts](../../apps/web/src/lib/server/connectors/code-executor-connector.ts) | code-executor | 沙箱代码执行 |
| [byteplus-video-connector.ts](../../apps/web/src/lib/server/connectors/byteplus-video-connector.ts) | 视频生成（内容工厂） | 火山引擎 ModelArk Seedance：`POST {BYTEPLUS_ARK_BASE_URL 默认 https://ark.cn-beijing.volces.com}/api/v3/contents/generations/tasks`；Bearer `BYTEPLUS_ARK_API_KEY`；返回任务 ID + 轮询 |
| [youtube-publish-connector.ts](../../apps/web/src/lib/server/connectors/youtube-publish-connector.ts) | 发布（social.publish.YOUTUBE_SHORTS） | YouTube Data v3 上传，`YOUTUBE_OAUTH_ACCESS_TOKEN`；DRAFT_ONLY=unlisted / SEMI_AUTO 审批后 private/public |
| [tiktok-publish-connector.ts](../../apps/web/src/lib/server/connectors/tiktok-publish-connector.ts) | 发布（social.publish.TIKTOK） | TikTok Direct Post `/v2/post/publish/video/init/`，`TIKTOK_ACCESS_TOKEN`；DRAFT_ONLY 进草稿箱 |
| [openclaw-chat-executor.ts](../../apps/web/src/lib/server/connectors/openclaw-chat-executor.ts) | openclaw-chat | 经 OpenClaw Gateway 发聊天消息 |
| [real-connectors.ts](../../apps/web/src/lib/server/connectors/real-connectors.ts) | 内置目录（模板源） | 13 个 `RealConnectorDef`（EMAIL_SMTP `conn-real-email-smtp`、HTTP_WEBHOOK、OPENCLAW_GATEWAY、GITHUB、OPENCLAW_CHAT、CODE_EXECUTOR、GMAIL/OUTLOOK/SLACK/NOTION/STRIPE/SENDGRID/HUBSPOT），`REAL_CONNECTORS`(L460)/`REAL_CONNECTORS_BY_ID`(L479)/`groupByCategory`(L484)；供前端目录页渲染 |
| [connector-registry.ts（connectors/ 子目录）](../../apps/web/src/lib/server/connectors/connector-registry.ts) | 能力注册 | 见 1.1 |

> 说明：7 个 OAuth/API Key 连接器（gmail/outlook/slack/notion/stripe/sendgrid/hubspot）注册到 CapabilityRegistry 以便进入审批/租约/Harness 治理链；其执行在凭据就绪后经 OpenClaw Gateway 或 http-connector 转发（schema 头注释明示，无各自独立执行实现）。

### 2.2 email 同步/解析链路（07 章未展开部分，此处给全链路）

`POST /api/connectors/email/sync`（[route.ts](../../apps/web/src/app/api/connectors/email/sync/route.ts)）实测链路：

1. 审计预记录 `connector.email.sync` → `createEmailConnector()`。
2. `connector.fetchUnseen(50)`：imap-client `fetchUnseenEmails` 拉最多 50 封未读（`EmailSummary`）。
3. `parseInquiriesFromEmails` 解析询盘（inquiry-parser：国家/公司名/摘要/优先级/渠道）。
4. 逐条 `prisma.inquiry.create` 入库（成功则收集 uid）。
5. `connector.markSeen(uids)` 标记已读；审计终态更新；失败路径写 AgentLog + 审计 + `connector.email.sync.failed`。
6. 无新邮件直接返回 `{ synced: 0 }`。

`POST /api/connectors/email/send` 走 email-connector `sendEmail`（模板/退订/限流/重试/日志 `EmailSendLog`）。

### 2.3 授权流程

- 连接器目录里的 Gmail/Outlook/GitHub 等走 OAuth：`/api/connectors/[id]/oauth/start` 生成 state（connector-oauth-store，5 分钟单次有效）→ 跳三方授权 → 回调 `/api/connectors/[id]/oauth/callback` 按 state 反查 workspace/connector，写回 token。
- 内容工厂发布类（BytePlus/YouTube/TikTok）不落明文 token，从 `process.env` / Secret 管理读取（代码内显式"禁止明文落库，走 Secret 管理"）。

## 3. IM 渠道与外呼接入

### 3.1 三套接口面（按实测区分，勿混淆）

**A. 通知/外呼渠道（自动化触发告警与通知）** — `/api/notification-channels/**`

- 渠道类型：`NotificationChannelType = "email" | "webhook" | "feishu" | "wecom" | "openclaw"`（[store.ts](../../apps/web/src/lib/server/notification-channels/store.ts) L28）；状态机 `disconnected | pending | connected`（connected 态持久化到 `WorkspaceSettings.notificationChannels` JSON，schema.prisma L120；pending 不落库）。
- 子路由（[`/api/notification-channels/[type]/`](../../apps/web/src/app/api/notification-channels/)）：
  - `connect`：email 返回 verifyToken（魔法链接）；feishu（已配 OAuth）返回官方授权 URL；feishu（未配）/wecom 返回本应用自建扫码确认页 qrPayload（`buildScanOrigin` 处理反代头 + 局域网 IP 替换）。
  - `verify`：email 校验 token（`verifyEmail` L275）。
  - `poll`：桌面端轮询 pending（`pollPending` L190）。
  - `scan-confirm`：手机扫码打开的纯 HTML 轻量确认页，`scanToken` 5 分钟 TTL 单次有效，`confirmScan`(L204) 置 connected。
  - `callback`：feishu OAuth code 回调（`completeImOAuth` L233）。
  - `webhook`：webhook 类型保存 URL（`saveWebhook` L302）。
  - 根 `GET`：列出全部绑定（冷启动先 `ensureLoaded`(L390) 从 DB 恢复）。
- OAuth 实现：[feishu-oauth.ts](../../apps/web/src/lib/server/notification-channels/feishu-oauth.ts)（授权/换 token/用户信息/tenant token/机器人文本与卡片消息）、[wecom-oauth.ts](../../apps/web/src/lib/server/notification-channels/wecom-oauth.ts)（企业微信扫码授权、access_token、按 code/userId 取用户、应用消息与 markdown）。env：`FEISHU_APP_ID/APP_SECRET/REDIRECT_URI/SCOPES`、`WECOM_CORP_ID/AGENT_ID/SECRET/REDIRECT_URI`。
- 出站消息封装：[mobile-digest.ts](../../apps/web/src/lib/server/notification-channels/mobile-digest.ts)（移动端简报 → 飞书卡片/企微 markdown 文案裁剪）。
- 报警分发：[webhook-alarm-dispatcher.ts](../../apps/web/src/lib/server/webhook-alarm-dispatcher.ts) 实现 `AlarmDispatcherPort`（@orrix/agent-os/runtime-pool），通道 webhook/email/feishu/wecom/schedule_notification，写 `WorkspaceSettings.webhookUrl/feishuWebhookUrl/wecomWebhookUrl`，5s 超时、失败不抛出；`isChannelType`(L38) 白名单与 channel-config ChannelType 对齐。

**B. 渠道管理与消息发送（OpenClaw 渠道面）** — `/api/openclaw/channels/**`

- 根 `route.ts`：GET 列出已配渠道（channel-config `listChannels`，全局 ADMIN）；POST 双格式——body 含 `channelType` 走**注册闭环**（`registerChannelConfig`，channelType 限 http/email/openclaw-gateway，绑定 agentId + taskId/workflowRunId/traceId/idempotencyKey，签发 ConnectorLease，状态 active→200/待审→202）；否则回退旧 chat channel `addChannel`（token 加密持久化到 Secret 表，SecretRef 闭环）。支持渠道枚举 17 种（telegram/whatsapp/discord/slack/signal/imessage/googlechat/irc/msteams/matrix/line/zalo/sms/email/webhook/feishu/wecom）。
- `[channel]/route.ts`：单渠道查看/更新/删除。
- `send/route.ts`：`POST /send` 包装 `ChannelConfigAdapter.sendMessage`；**治理强制 taskId + workflowRunId 必填**，过 `checkAutomationGate`、写审计预记录 + ExecutionEvent + ActionReceipt（`storeReceipt` 保证 receiptHash）。channel/target/body 三要素。
- `sessions/route.ts`：OpenClaw Delivery Session（渠道连接会话）+ Hermes Cognitive Session（多步推理会话）列表/创建，创建带 traceId + 审计 + 事件。
- `insights/route.ts`、`mcp/health/route.ts`：渠道洞察与 MCP/网关健康（见第 4 节）。

**C. IM 入站（平台回调 webhook）** — `/api/openclaw/channels/webhook/[channel]`

- 支持 feishu/wecom/telegram/discord 四渠道（zod enum，L79），按渠道做凭据 schema 校验；构建适配器取自 **`@orrix/agent-os/adapter`**（`FeishuChannelAdapter/WecomChannelAdapter/TelegramChannelAdapter/DiscordChannelAdapter`）——见 3.2。
- 匿名端点安全（实测注释 P5）：挂 `rateLimitDistributed`（未配置 Upstash 降级内存限流，键=渠道+IP）；飞书 url_verification 回显 challenge；每次请求生成 traceId 落 AuditLog `webhook.received` + ExecutionEvent。
- 分发：入站消息入 `ImInboundMessage` 队列（channel+messageId 幂等）→ `runInboundPipeline`（im/inbound-pipeline）→ `routeInboundMessage`（im/im-router：/bind、/help、绑定引导、会话映射、聊天回合、task_dispatch、approval_decision）→ 出站文本回执 `sendChannelReply`。`chat_routed/task_dispatch/approval_decision` 同步 200 ACK 后 fire-and-forget 异步派发（终态由消费器回写），webhook 只保证快速 ACK。
- 凭据注入：优先 DB `ImChannelAccount.encryptedCredentials`（AES-256-GCM，/api/im/channels 管理写；按 x-workspace-id 定位、多 workspace 未指定返回 409），未命中回退 `x-channel-credentials` 头（兼容旧接入）。
- WhatsApp 网关：[im/whatsapp-gateway.ts](../../apps/web/src/lib/server/im/whatsapp-gateway.ts) 与 webhook 共用 `runInboundPipeline`（replyTarget 计算方式不同）。

### 3.2 入站链路组件（lib/server/im/）

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [channel-accounts.ts](../../apps/web/src/lib/server/im/channel-accounts.ts) | 渠道账号 CRUD：`IM_CHANNELS = feishu/wecom/telegram/whatsapp/discord`(L9)；凭据校验/掩码 `credentialHint`、AES-256-GCM 加解密、入站账号定位 `findAccountForIngress`(L260) | `upsertChannelAccount`、`decryptChannelCredentials`、`getImOAuthMeta`(L300，应用级 FEISHU_*/WECOM_* 凭据) |
| [inbound-messages.ts](../../apps/web/src/lib/server/im/inbound-messages.ts) | 入站队列：`enqueueInboundMessage`(L47)（唯一约束幂等去重）、状态机 queued/processing/done/failed/skipped、`reclaimStaleInboundMessages`(L136) 兜底回收 | `markInboundProcessing`、`completeInboundMessage`、`failInboundMessage`、`listRecentInboundMessages` |
| [im-router.ts](../../apps/web/src/lib/server/im/im-router.ts) | 分发路由：绑定码消费 /bind、/help 用法、会话映射 /new、项目上下文 /project、聊天回合 | `routeInboundMessage`(L88)、`RouteInboundAction`(L51) |
| [inbound-pipeline.ts](../../apps/web/src/lib/server/im/inbound-pipeline.ts) | 入队→分发→回执→异步派发的共享核心段（webhook 与 whatsapp-gateway 复用） | `runInboundPipeline`(L51) |
| [outbound.ts](../../apps/web/src/lib/server/im/outbound.ts) | 出站回执：渠道 token/租户 token 拉取 + `sendChannelReply`(L323)；`isRecentOutboundMessageId`(L57) 防回声循环（WhatsApp 自身回显） | `sendChannelReply`、`getFeishuTenantAccessToken`(L114)、`getWecomAccessToken`(L148) |
| [binding-codes.ts](../../apps/web/src/lib/server/im/binding-codes.ts) | 6 位绑定码生成/校验（ImUserBinding.bindCode） | — |
| [chat-mappings.ts](../../apps/web/src/lib/server/im/chat-mappings.ts) | ImChatMapping 会话↔对话/项目映射 | — |
| [run-chat-turn.ts / chat-turn-consumer.ts / task-push-watcher.ts / task-dispatch-im.ts / approval-im.ts](../../apps/web/src/lib/server/im/) | 异步派发：真实聊天回合执行与队列终态回写；任务下发进度推送；IM 内审批决策（decideApprovalCheckpoint + 恢复推送） | — |

### 3.3 数据模型（schema.prisma，IM 通道 P0 区块 L4724 起）

| 模型 | 行号 | 要点 |
| --- | --- | --- |
| `ImChannelAccount` | L4737 | workspace+channel 唯一；ingressMode（webhook / gateway_ws / gateway_cli）；encryptedCredentials + credentialHint |
| `ImUserBinding` | L4761 | IM 用户↔平台 User；bindCode 6 位 + 过期；status pending/active/revoked；channel+platformUserId 唯一 |
| `ImChatMapping` | L4787 | channel+chatId 唯一 → Conversation（+可选 Project 上下文）；bindingId 外键字符串 |
| `ImInboundMessage` | L4807 | channel+messageId 唯一幂等；status queued/processing/done/failed/skipped；retryCount/lastError/traceId |

另注意：[wechat.ts](../../apps/web/src/lib/server/wechat.ts) 是**微信扫码登录**（auth 域，`WECHAT_PROVIDER=mock|wechat`、`WECHAT_CLIENT_ID/SECRET/REDIRECT_URI`，状态 PENDING→CONFIRMED→CONSUMED），不是 IM 消息渠道，勿与企微混淆。

## 4. OpenClaw 执行运行时（web 侧适配器）

### 4.1 目录清单（apps/web/src/lib/server/adapters/openclaw/，均已核实）

`client.ts`、`gateway-client.ts`、`gateway-ws-client.ts`、`execution-bus.ts`、`execution-event-adapter.ts`、`mcp-registry.ts`、`channel-config.ts`、`device-pairing.ts`、`cron-adapter.ts`、`local-executor.ts`、`event-emitter.ts`、`mock.ts`、`types.ts`、`index.ts`（兼容层）+ `__tests__/`。另有顶层 `openclaw-dispatch-adapter.ts`、`openclaw-approval-gate.ts`、`runtime-approval-binding.ts`、`execution-event-ingest-service.ts`（06 章若已展开此处只交叉引用）。

### 4.2 关键文件职责（按头注释实测）

| 文件 | 职责 |
| --- | --- |
| [index.ts](../../apps/web/src/lib/server/adapters/openclaw/index.ts) | DEPRECATED 兼容层：`createOpenClawAdapter` 已迁移 re-export 自 `@orrix/agent-os/adapter`；`openclawClient` 属 Hermes Kernel 编排层保留在本文件；旧类型兼容导出 |
| [client.ts](../../apps/web/src/lib/server/adapters/openclaw/client.ts) | **编排层而非纯 HTTP 客户端**：`actionType.startsWith('skill.')` → skill 任务走 `executeTaskLocally`（local-executor，查 DB Skill + llm-provider）；非 skill 任务 → 历史 HTTP `/tasks/execute` 路径（真实 Gateway 无 REST API，仅为兼容保留，Mock 降级）；构造 ActionReceipt |
| [local-executor.ts](../../apps/web/src/lib/server/adapters/openclaw/local-executor.ts) | `executeLocalTask`(L28)：按 envelope 查 Skill（ID/名称/跨 workspace 兜底）→ 注入约束提示 → `selectModel` + DeepSeek/Anthropic 调用 → 写 AgentLog |
| [gateway-client.ts](../../apps/web/src/lib/server/adapters/openclaw/gateway-client.ts) | **Gateway CLI Bridge**：`spawn` 子进程调 openclaw CLI（health/status/channels/mcp/devices）；凭据只经 `options.env` 注入（argv 不可见）；cliPath 优先级：显式配置 > `OPENCLAW_CLI_PATH` > 默认 "openclaw"；`OPENCLAW_CLI_NODE`/`OPENCLAW_CLI_MODULE` 支持 node 拉起模块；`OPENCLAW_GATEWAY_BASE_URL` 含 localhost/mock 时 dev 降级 mock；结构性错误 `GatewayUnreachableError/GatewayCommandError` |
| [gateway-ws-client.ts](../../apps/web/src/lib/server/adapters/openclaw/gateway-ws-client.ts) | Gateway WebSocket 直连客户端（M7+ 长连接事件）：`OPENCLAW_GATEWAY_URL`（默认 `ws://127.0.0.1:18789`）、`OPENCLAW_GATEWAY_TOKEN` 认证、`OPENCLAW_WS_CLIENT_ENABLED` 开关（未设时配了 token 即启用）、`HERMES_VERSION` 客户端版本 |
| [execution-bus.ts](../../apps/web/src/lib/server/adapters/openclaw/execution-bus.ts) | `subscribeExecutionEvents/emitBusEvent` re-export 自 `@orrix/agent-os/adapter`（纯传输层）；`dispatchTaskEnvelope` 是 Hermes Kernel 编排逻辑：guardrail（validateTaskAutomationLevel）+ 审计 + 连接器执行 + ExecutionEvent 广播 + ExecutionSummary（UIRR #009 明确不迁移 packages） |
| [execution-event-adapter.ts](../../apps/web/src/lib/server/adapters/openclaw/execution-event-adapter.ts) | 设计意图：Gateway WS 真实事件 → ExecutionEvent 契约映射（替代 mock）。**标注 deprecated**：从未在生产路径激活，生产模式直接抛错防误激活；待 WS 直连落地后重写 |
| [mcp-registry.ts](../../apps/web/src/lib/server/adapters/openclaw/mcp-registry.ts) | MCP Server 注册表管理（list/show/add/remove + probe tools/resources）；v3.44.03-dev 起移除 globalThis 内存池，治理状态持久化 RuntimeInstance/RuntimeLease/RuntimeIncident，子进程句柄留内存 Map；所有操作产出 ExecutionEvent + ActionReceipt；对应 CLI `openclaw mcp list/show` |
| [channel-config.ts](../../apps/web/src/lib/server/adapters/openclaw/channel-config.ts) | 渠道配置与注册：`createChannelConfigAdapter`/`registerChannelConfig`（含 ConnectorLease 签发 + 审批状态）、`addChannel`（SecretRef 持久化，token 从 Secret 表或 `OPENCLAW_CHANNEL_TOKEN` 注入）、`listChannels`/`sendMessage`；ChannelType 白名单与 3.1-B 相同 17 种 |
| [device-pairing.ts](../../apps/web/src/lib/server/adapters/openclaw/device-pairing.ts) | 设备配对适配：发起配对/审批/拒绝/已配设备列表/Token 轮换（pairToken 经 `OPENCLAW_DEVICE_PAIR_TOKEN` env 注入，审批 `OPENCLAW_DEVICE_APPROVE_TOKEN`）；QR/真实移动端扫描为已知缺口（M6b 沙盒限制） |
| [cron-adapter.ts](../../apps/web/src/lib/server/adapters/openclaw/cron-adapter.ts) | Cron 连续性排程适配（关联 CronContinuity 快照/交接，见 schema.prisma L4838 起） |
| [mock.ts / event-emitter.ts / types.ts](../../apps/web/src/lib/server/adapters/openclaw/) | dev/test mock 执行；事件发射器；旧类型兼容导出与 `OPENCLAW_RESPONSE_SCHEMAS` |

### 4.3 任务分发与审批（顶层桥接文件）

- [openclaw-dispatch-adapter.ts](../../apps/web/src/lib/server/openclaw-dispatch-adapter.ts)：`dispatchApprovedTaskEnvelope`(L115) 严格顺序：取 ConnectorLease（prisma/connectors acquire）→ 校验 → 调 `@orrix/agent-os/adapter.executeApprovedProposal` → event/receipt callback 进程内直接调 ingest service；默认 connector executor 为**受控 mock**（后续批次换真实 Gateway 调用，头注释明示）。
- [openclaw-approval-gate.ts](../../apps/web/src/lib/server/openclaw-approval-gate.ts)：`createOpenClawApprovalGate`(L480)。与 Hermes 侧差异：OpenClaw 全部操作是 CLI 子进程（spawnSync），故审批通过后需**两步确认**（CLI 返回码 0 + 查询 CLI 验证状态），失败走配置快照回退（.openclaw.json）；受限操作仅三类：`CHANGE_PRODUCTION_CHANNEL_CREDENTIAL`、`REVOKE_PAIRED_DEVICE`、`MODIFY_TRUSTED_MCP_TOOLS`；经 `runtime-approval-binding.ts`（requestRuntimeApproval/resolveRuntimeApproval/executeApprovedRuntimeAction）落 `RuntimeApprovalExecution`（schema L1661）。
- [execution-event-ingest-service.ts](../../apps/web/src/lib/server/execution-event-ingest-service.ts)：`ingestExecutionEvent` 由内部路由消费（见下），06 章有展开则此处只引用。

### 4.4 事件回流与 SSE

- `POST /api/internal/openclaw/execution-events`、`POST /api/internal/openclaw/action-receipts`：服务到服务内部回调入口，`Authorization: Bearer INTERNAL_API_TOKEN`（internal-auth `handleInternalIngestCallback`），分别调 `ingestExecutionEvent` / 回执入库；禁止前端调用。
- `GET /api/openclaw/events`：执行事件 SSE 流（登录门禁 withRBAC + IP 限流 + 30s 心跳；2026-08-10 起不再零鉴权），支持 agentId/workflowRunId 过滤。
- `POST /api/openclaw/checkin`：移动端签到（IP 限流 3 次/分）。

### 4.5 运行时实例与租约模型（Prisma L2475 起，M11「连接」语义）

| 模型 | 行号 | 要点 |
| --- | --- | --- |
| `RuntimePool` | L2475 | poolId、providerType、maxInstances、cpuLimit/memoryLimit、workspaceId |
| `RuntimeInstance` | L2492 | runtimeId 唯一、pool 引用、status starting/healthy/degraded/draining/dead、containerId、lastHeartbeatAt |
| `RuntimeLease` | L2513 | leaseId、capabilityKey（M6 持久化）、leaseMode、sessionId（关联 HermesCognitiveSession）、status granted/queued/rejected/expired |
| `RuntimeBinding` | L2541 | capabilityKey→provider 路由映射 |
| `RuntimeHeartbeat` | L2556 | cpuPct/memoryMb/queueDepth、按 30s 间隔记录 |
| `RuntimeIncident` | L2576 | 运行时事故（runtime-incident-scheduler/runtime-incident-monitor 关联） |
| `RuntimeApprovalExecution` | L1661 | 高风险运行时动作审批执行记录 |

配套 API（实测路由）：`/api/runtime/instances`（读活跃实例，lastHeartbeatAt >30s degraded、>120s unavailable，runtimeId 前缀 `openclaw-` 视为 OpenClaw 实例）、`/api/runtime/instances/[id]/terminate`、`/api/runtime/instances/events`、`/api/runtime/leases`（POST 幂等创建租约，idempotencyKey 短路，PrismaLeaseStore.ensureRuntimeInstance lazy seed）、`/api/runtime/leases/[id]/disconnect`、`/api/runtime/approvals` + `[id]/decide`、`/api/runtime/incidents`、`/api/devices`（配对码=6 位数字 RuntimeLease leaseKey，TTL 10 分钟，重复 deviceName 幂等返回原码）+ `/api/devices/[runtimeId]/confirm`、`/api/v1/runtime/connector-health`（数据源健康只读，前端 10s 轮询）。MCP 实例：`/api/openclaw/mcp`、`/api/openclaw/mcp/[name]`、`/api/openclaw/mcp/[name]/instances/[instanceId]/stop`、`/api/openclaw/mcp/health`。

### 4.6 与 packages/agent-os/src/adapter 的职责分工（如实）

- **web 侧（apps/web）是集成与编排域**：skill 路由决策、审批/租约治理、审计、事件落库、渠道注册闭环、CLI 凭据注入、运行时池持久化状态。`adapters/openclaw/index.ts` 头注释明示"纯传输层已迁移 packages，编排逻辑保留 web"。
- **agent-os 包（packages/agent-os/src/adapter）是纯传输/协议层**：`execute-approved-proposal.ts`、`dispatch.ts`、事件流 `event-stream/{execution-bus,event-emitter,index}`、渠道协议实现 `channel/{feishu,wecom,telegram,discord}.ts`（入站验签/解析/回复，webhook 路由经 `MessageChannel` 接口调用）、`mock.ts`、`types.ts`、`executor/{skill-executor,event-factory}`、`vision-recognizer.ts`、`web-search.ts`。web 经 `@orrix/agent-os/adapter` 统一入口引用（事件契约在 `@orrix/agent-os/event-contracts`）。

## 5. 相关章节（Code Wiki 导航）

- [README.md](./README.md) - Code Wiki 入口与总索引
- [00-overview](./00-overview.md) - 产品定位与总体概览
- [01-architecture](./01-architecture.md) - 整体架构与三域
- [02-monorepo](./02-monorepo.md) - 代码组织与依赖
- [03-database](./03-database.md) - 数据模型总览
- [04-frontend](./04-frontend.md) - 前端与渲染
- [05-api-server](./05-api-server.md) - API 服务层
- [06-agents-governance](./06-agents-governance.md) - Agent 与治理
- [07-chat-search-memory](./07-chat-search-memory.md) - 对话/搜索/记忆
- [08-connectors-channels](./08-connectors-channels.md) - 连接器与渠道（本篇）
- [09-growth-packs-plugins](./09-growth-packs-plugins.md) - 增长/行业包/外部技能
- [10-sidecars](./10-sidecars.md) - 周边服务
- [11-run-deploy](./11-run-deploy.md) - 运行与部署
