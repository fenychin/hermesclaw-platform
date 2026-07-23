# 14 - Connector

Connector是系统的物理副作用：SMTP 电子邮件、GitHub 调用、HTTP 请求、代码执行、OpenClaw 网关调度和元聊天执行器。

所有Connector都遵循相同的接口契约（ExecutionEvent发布者和操作接收发布者的回调、幂等性密钥、自动化门、审计）。

来源位于 apps/web/src/lib/server/connectors/ 中：

email-connector.ts（33KB，主要发送路径）。
email/sync-connector.ts（IMAP 同步；在 v3.44 中从 email-connector.ts 重命名）。
github-connector.ts (34KB)。
http-connector.ts。
代码执行器Connector.ts。
openclaw-gateway-connector.ts。
openclaw-chat-executor.ts (14KB)。
Connector-registry.ts（注册所有 13 个Connector）。
Connector-schema.ts（每个Connector架构）。
real-connectors.ts（7 个 OAuth/API 密钥Connector）。
email/sync-connector.ts (IMAP)。

## 电子邮件Connector

来源：email-connector.ts。

顶层常量：

EMAIL_DEFAULT_RATE_LIMIT_PER_HOUR = 100。
EMAIL_MAX_TO_RECIPIENTS = 50。
EMAIL_MAX_ATTACHMENT_SIZE_MB = 10。
EMAIL_UNSUBSCRIBE_FOOTER_PLACEHOLDER =“{{UNSUBSCRIBE_LINK}}”。
EMAIL_RETRY_MAX_ATTEMPTS = 3。
EMAIL_RETRY_DELAY_MS = 5000（测试模式下为 1 毫秒）。
EMAIL_CONNECTOR_CAPABILITY_ID = '内置.电子邮件'。

错误类型：

RateLimitExceededError、EmailTemplateNotFoundError、EmailConnectorNotFoundError、SmtpConnectionError。

### 管道

1. 验证Connector记录是否存在。
2. 悲观锁定Connector 记录以进行速率核算。
3. 通过 validateChannelConfig 解析收件人计数。
4. 如果 to_count > 10：通过 checkAutomationGate 强制实施高风险门，并要求 `leaseToken` 植根于审批的 ApprovalCheckpoint（AGENTS §3.3.1 节）。
5. 渲染 Mustache 模板 {{key}}。如果占位符未解析，请保持原样并编写 email.template.warning 审计（不要抛出）。
6. 附加取消订阅页脚（或替换 {{UNSUBSCRIBE_LINK}} 占位符）。
7. 通过 net/tls SMTP 发送（无第三方客户端）。
8. 保留 EmailSendLog + ActionReceipt + Connector.execute 审计（工作流运行 ID 为顶级）。
9. 出现任何网络或繁忙错误时，最多可重试 3 次并进行退避。测试模式缩短至1ms。

### 高风险门

对于 `to_count > 10`，呼叫为 `batch`。批处理模式：

1. checkAutomationGate（{workspaceId，automationLevel：workspace.automationLevel，riskLevel：'高'，已确认：leaseTokenPresent}）。
2、如果通过，接受以`acp-`开头的`leaseToken`，并通过verifyApprovalLeaseToken进行验证（参见12-approval-canary-rollback.md）。
3. 然后才继续发送。

### 隐私

类似密码的字段通过 env:ENV_NAME 前缀加载； AuditLog 和 EmailSendLog 不得包含 bodyHtml 或 bodyText，以防止泄露个人内容或凭据。

## OpenClaw 网关Connector

来源：openclaw-gateway-connector.ts。

通过 OpenClaw 适配器调度 TaskEnvelope。Connector是编排级别的入口；在幕后它调用publishExecutionEvent和publishActionReceipt。

## OpenClaw 聊天执行器

来源：openclaw-chat-executor.ts。

将聊天端请求转换为 TaskEnvelope。由 chat-c​​onnector-service.ts 用于将用户输入路由到远程 OpenClaw 会话。

## HTTP Connector

来源：http-connector.ts。

通用出站 HTTP：

1. 每个Connector架构的方法 + URL + 主体架构。
2. 预审计Connector.执行（AGENTS §3.5 v3.28）。
3.幂等性密钥。
4.超时+重试+退避。
5. ActionReceipt + Connector.执行审计。

## GitHub Connector

来源：github-connector.ts。

包装 GitHub API：提取问题、评论、代码搜索、存储库元数据、网络钩子。使用 OAuth 令牌，并通过 env 前缀存储令牌。

## 代码执行器

来源：code-executor-connector.ts。

针对沙箱服务器运行片段代码 (apps/web/src/lib/server/sandbox/server.ts)。

## 真实Connector（OAuth/API 密钥）

来源：real-connectors.ts (21KB)。

这里列出了七个Connector：GoogleDrive、Slack、Notion、Linear、Jira、Asana、Calendly。每个都声明输入/输出模式并通过相同的能力注册表运行。

## Connector架构

来源：connector-schema.ts。

定义每个Connector的元数据 + Zod 架构。由能力注册用来绑定能力ID。

## 设置向导

apps/web/src/lib/server/connector-setup-service.ts 和 Connector-setup-execution-service.ts 驱动Connector配置 UI 流程（OAuth 回调、按键输入、测试调用）。
