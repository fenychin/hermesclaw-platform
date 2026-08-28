# 14 - Connector

Connector 是系统的物理副作用：SMTP 电子邮件、IMAP 同步、GitHub/网页抓取、通用 HTTP、代码执行、OpenClaw 网关调度、元聊天执行器，以及 7 个 OAuth/API Key SaaS 连接器（Gmail、Outlook、Slack、Notion、Stripe、SendGrid、HubSpot）。

所有 Connector 都遵循相同的接口契约（ExecutionEvent 发布者和操作接收发布者的回调、幂等性密钥、自动化门、审计）。

来源位于 apps/web/src/lib/server/connectors/ 中：

**核心执行器（6 builtin）**

- email-connector.ts（33KB，主要发送路径）
- http-connector.ts（10KB，通用出站 HTTP）
- github-connector.ts（37KB，GitHub 仓库抓取 + 外部网页抓取 + 搜索）
- code-executor-connector.ts（12KB）
- openclaw-gateway-connector.ts（9KB）
- openclaw-chat-executor.ts（14KB）

**Email 同步子模块（email/）**

- email/sync-connector.ts（IMAP 收信 + SMTP 发信，同步路径）
- email/imap-client.ts（ImapFlow 客户端）/ email/smtp-sender.ts（nodemailer）/ email/inquiry-parser.ts（询盘解析）

**真实 Connector 元数据（OAuth/API Key）**

- real-connectors.ts（21KB，13 条 conn-real-* 连接器的凭据入口元数据）

**连接器 OAuth 一键授权（服务端）**

- oauth-providers.ts（按 registryType 分发）/ github-oauth.ts / google-oauth.ts / microsoft-oauth.ts / connector-oauth-store.ts（state 会话存储）

**增长发布连接器（OpenClaw 执行域投影）**

- byteplus-video-connector.ts / tiktok-publish-connector.ts / youtube-publish-connector.ts

**元数据与注册**

- connector-registry.ts（注册全部 13 个 Connector 到 CapabilityRegistry）
- connector-schema.ts（每个 Connector 的元数据 + Zod schema）

**测试**：__tests__/（google-oauth / microsoft-oauth / github-oauth / oauth-providers / connector-oauth-store / code-executor / github-connector.clean-html）

## 统一注册器

来源：connector-registry.ts。

`registerAllConnectors(workspaceId)` 将 13 个 Connector（6 builtin + 7 OAuth/API Key，R-04 修复 2026-07-19 从 6 扩展到 13）按 §3.1.1 CapabilityRegistration 统一注册到 CapabilityRegistry：

- 6 builtin：email / http / openclaw-gateway / github / openclaw-chat / code-executor
- 7 OAuth/API Key：gmail / outlook / slack / notion / stripe / sendgrid / hubspot

capabilityId 为 `connector:<type>`，幂等（已注册跳过）；仅注册元数据 + schema，具体执行仍由原生函数处理。凭据就绪前不会真正执行——CapabilityRegistry 仅声明能力存在。

## 电子邮件 Connector（send 路径）

来源：email-connector.ts（`/api/connectors/email/send`）。

顶层常量（均已验证）：

- EMAIL_DEFAULT_RATE_LIMIT_PER_HOUR = 100
- EMAIL_MAX_TO_RECIPIENTS = 50
- EMAIL_MAX_ATTACHMENT_SIZE_MB = 10
- EMAIL_UNSUBSCRIBE_FOOTER_PLACEHOLDER = '{{UNSUBSCRIBE_LINK}}'
- EMAIL_RETRY_MAX_ATTEMPTS = 3
- EMAIL_RETRY_DELAY_MS = 5000（测试模式下为 1ms）
- EMAIL_CONNECTOR_CAPABILITY_ID = 'built-in.email'

错误类型：RateLimitExceededError、EmailTemplateNotFoundError、EmailConnectorNotFoundError、SmtpConnectionError、LeaseTokenValidationError。

### 管道

1. 验证 Connector 记录是否存在。
2. 悲观锁定 Connector 记录以进行速率核算。
3. 通过 validateChannelConfig 解析收件人计数。
4. 如果 to_count > 10：通过 checkAutomationGate 强制实施高风险门，并要求 `leaseToken` 植根于审批的 ApprovalCheckpoint（AGENTS §3.3.1）。
5. 渲染 Mustache 模板 {{key}}。如果占位符未解析，保持原样并编写 email.template.warning 审计（不抛出）。
6. 附加取消订阅页脚（或替换 {{UNSUBSCRIBE_LINK}} 占位符）。
7. 通过 net/tls SMTP 原生发送（无第三方客户端）。
8. 保留 EmailSendLog + ActionReceipt + Connector.execute 审计（workflowRunId 为顶级字段）。
9. 出现任何网络或繁忙错误时，最多重试 3 次并退避；测试模式缩短至 1ms。

### 高风险门

对于 to_count > 10，呼叫为 batch。批处理模式：

1. checkAutomationGate（workspaceId、automationLevel、riskLevel 'high'、confirmed = leaseToken 存在）。
2. 通过后接受以 `acp-` 开头的 leaseToken，并通过 verifyApprovalLeaseToken 验证（参见 12-approval-canary-rollback.md）。
3. 然后才继续发送。

### 隐私

类似密码的字段通过 env:ENV_NAME 前缀加载；AuditLog 和 EmailSendLog 不得包含 bodyHtml 或 bodyText，以防止泄露个人内容或凭据。

## Email 同步 Connector（sync 路径）

来源：email/sync-connector.ts（`/api/connectors/email/sync` 为唯一调用方）。

§5.5 P1 修复（2026-07-13）：从 `email/email-connector.ts` 重命名为 `email/sync-connector.ts`，与同级 send 路径 `email-connector.ts` 消除命名冲突。两套路径分工：

| 文件 | 路径 | 实现 | 路由 |
|------|------|------|------|
| connectors/email-connector.ts | send | SMTP 原生 + ActionReceipt | /api/connectors/email/send |
| connectors/email/sync-connector.ts | sync | IMAPFlow + nodemailer（ToolRegistry） | /api/connectors/email/sync |

实现 ToolRegistry 接口，注册为 'email-imap-smtp' 工具（EMAIL_TOOL_ID），组合三个子模块：

- imap-client.ts：loadImapConfig / createImapClient / fetchUnseenEmails / markAsSeen（收信）
- smtp-sender.ts：loadSmtpConfig / createSmtpTransporter / sendEmail / verifySmtpConnection（发信）
- inquiry-parser.ts：parseInquiryFromEmail(s) → ParsedInquiry（询盘结构化解析）

凭证全量从环境变量注入，零硬编码；本文件只做纯 I/O，不关心触发方与 riskLevel/automationLevel 或运行日志记录。

## OpenClaw 网关 Connector

来源：openclaw-gateway-connector.ts。

通过 OpenClaw 适配器调度 TaskEnvelope。Connector 是编排级别的入口；在幕后它调用 publishExecutionEvent 和 publishActionReceipt。

## OpenClaw 聊天执行器

来源：openclaw-chat-executor.ts。

将聊天端请求转换为 TaskEnvelope。由 chat-connector-service.ts 用于将用户输入路由到远程 OpenClaw 会话。

## HTTP Connector

来源：http-connector.ts。

`executeHttpConnector`（AGENTS.md §3.4 契约与 §6 治理）：

1. ConnectorLeaseSchema 强校验租约契约。
2. HttpConnectorInputSchema zod 入参校验（M11.2 #1；路由层已校验时此处为防御性二次校验；execution-bus.ts 直调时兼容旧 Record 路径并兜底校验 url 必填）。
3. SSRF 拦截：协议白名单 + 内网/私有 IP 拒绝。
4. 声明明确的补偿策略（compensationStrategy）。
5. 操作执行前记录 AuditLog（action: 'connector.execute'），对外写操作产生 ActionReceipt。
6. 幂等性密钥 + 超时 + 重试 + 退避。

## GitHub Connector（网页抓取与搜索）

来源：github-connector.ts。

注意：本 Connector 当前职责是 GitHub 抓取 + 通用网页抓取 + 搜索的工具箱（不是 issues/webhook 管理器）：

- parseGitHubUrl：解析 GitHub 仓库 URL
- fetchGitHubRepoContents：api.github.com contents API 抓取仓库内容
- fetchGitHubRawFallback：raw.githubusercontent.com 回退抓取
- fetchWithCurl：spawn 参数数组执行 curl（杜绝 shell 命令注入）
- cleanHtmlToText：HTML → 纯文本清洗（含 clean-html 测试）
- fetchExternalUrl：外部 URL 抓取（checkSsrf SSRF 防护、凭据 decryptCredential 解密、ActionReceipt + 审计）
- searchDuckDuckGo：DuckDuckGo 搜索

OAuth access_token 经加密存储（ConnectorSetup），执行时解密使用；令牌不会明文落库。

## 代码执行器

来源：code-executor-connector.ts。

针对沙箱服务器运行片段代码（apps/web/src/lib/server/sandbox/server.ts）。

## 真实 Connector（OAuth/API 密钥）

来源：real-connectors.ts。

声明 13 条 conn-real-* 连接器元数据（authType / registryType / credentialKind / envVars / applyUrl / docsUrl 等凭据入口字段），由 ensureRealConnectorsSeeded 写入 DB（见 code-wiki-brain-connectors.md §10.3）：

- Email (SMTP) / HTTP Webhook / OpenClaw Gateway / GitHub / OpenClaw Chat Executor / Code Executor（对应 6 builtin）
- Gmail / Microsoft Graph (Outlook) / Slack / Notion / Stripe / SendGrid / HubSpot（7 个 OAuth/API Key SaaS）

凭据环境变量清单见 code-wiki-brain-connectors.md §10.4（含一键授权与手动凭据两套命名的对照表）。

## 连接器 OAuth 一键授权（服务端）

来源：oauth-providers.ts + github-oauth.ts / google-oauth.ts / microsoft-oauth.ts + connector-oauth-store.ts。

- oauth-providers.ts 按 registryType（github / gmail / outlook）分发到对应 provider（isConfigured / authorizeUrl / exchangeToken / getUserInfo）。
- 路由：`POST /api/connectors/[id]/oauth/start`（MEMBER+，provider 未配置时 503 降级为手动凭据）→ 平台授权页 → `GET /api/connectors/[id]/oauth/callback`（RBAC 豁免，以 state 作为凭据）。
- connector-oauth-store.ts：state → {workspaceId, connectorId} 会话存储，5 分钟 TTL、单次有效（消费即删，防重放），内存 Map 挂 globalThis 与 notification-channels 同款 pattern。
- 授权成功后 token 加密写入 ConnectorSetup；环境变量见 code-wiki-brain-connectors.md §10.4。

## 增长发布连接器（OpenClaw 执行域投影）

三个内容分发集成层函数（不在上述 13 注册之列），共同约束：凭据走 Secret 管理、禁止明文落库；返回结构化结果（platformVideoId/url 或 failureReason）。

- byteplus-video-connector.ts：video.generate.shots —— BytePlus/火山引擎 Seedance 视频生成（ModelArk POST /api/v3/contents/generations/tasks），BYTEPLUS_ARK_API_KEY 认证，provider/model/tier 由 RenderProfile 传入（禁止硬编码模型），返回任务 ID + 轮询状态。
- tiktok-publish-connector.ts：social.publish.TIKTOK —— Content Posting API Direct Post（POST /v2/post/publish/video/init/），TIKTOK_ACCESS_TOKEN 认证；DRAFT_ONLY → 上传到 inbox 草稿（不公开发布），SEMI_AUTO → 审批后发布。
- youtube-publish-connector.ts：social.publish.YOUTUBE_SHORTS —— Data API v3（POST /upload/youtube/v3/videos），YOUTUBE_OAUTH_ACCESS_TOKEN 认证；DRAFT_ONLY → privacyStatus=unlisted，SEMI_AUTO → private（公开需人工确认）。

## Connector 架构

来源：connector-schema.ts。

定义 13 个 Connector 的元数据 + Zod schema（CONNECTOR_METADATA: Record<ConnectorType, ConnectorMetadata>，ConnectorType 为 13 值联合类型）。由能力注册表用来绑定能力 ID。

## 设置向导

apps/web/src/lib/server/connector-setup-service.ts 和 connector-setup-execution-service.ts 驱动 Connector 配置 UI 流程（OAuth 回调、凭据录入、测试调用）。
