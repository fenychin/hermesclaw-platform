# 06 - OpenClaw 执行运行时适配器

OpenClaw是HermesClaw的执行运行时。该包是唯一拥有实际副作用的适配器：通道消息、浏览器自动化、网关调度、Connector执行、实际数据检索。

来源：[packages/agent-os/src/adapter](../../packages/agent-os/src/adapter/)。

> 归档说明：该包已并入 @orrix/agent-os 伞包（Phase 5），现为适配器子模块。

## 封装原理

来自包索引注释：

> 该软件包是上游 OpenClaw 服务的唯一适配器。
> 此包内禁止：
> - 修改TaskEnvelope意图/计划字段（Hermes拥有）
> - 实现记忆管理或工作流编排（Hermes 拥有）
> - 向前端泄露内部 OpenClaw API（必须通过 Hermes 内核）
> - React / Next / 前端 UI 依赖项

来源：[packages/agent-os/src/adapter/index.ts](../../packages/agent-os/src/adapter/index.ts)。

## 顶级导出

|出口|描述 |
|--------|-------------|
| `createOpenClawAdapter()` / `ExecutionAdapter` |主工厂+接口（调度/订阅/获取状态）|
| `validateSkillConfig`、`executeSkillTest` |技能配置验证器+测试执行器 |
| `createExecutionEvent` |单事件工厂；永远不要在其他地方构建内联事件 |
| `FeishuChannelAdapter`、`WecomChannelAdapter` + `MessageChannel`、`IncomingMessage`、`SendOpts` |多通道消息适配器|
| `OpenClawHttpClient`、`createGatewayClient` | HTTP网关客户端|
|事件流（`emitEvent`、`subscribeEvents` 等）|总线 + SSE 事件流 |
|Connector管理（`getConnectors`、`updateConnector`）|Connector立面|
|网页搜索（`searchWeb`、`searchWebBatch`、`isTavilyAvailable` 等）|泰利适配器 |
| `publishExecutionEvent`、`publishActionReceipt` | HTTP 发布者到 Hermes 内部回调 |
| `executeApprovedProposal`、`validateLease` |用于执行审批的 TaskEnvelope / ConnectorLease 的唯一入口 |

## 子模块

```
packages/agent-os/src/adapter/
  executor/                Core executor + skill + node executors
    skill-executor.ts      Skill config validator
    event-factory.ts       createExecutionEvent (single source of truth)
    ...                     helpers + executor types
  channel/                 Channel adapters (Feishu, WeCom)
  gateway/                 HTTP gateway client
    client.ts              OpenClawHttpClient class
  browser/                 Browser automation engines (Playwright + patchright)
    engines/               Pluggable engines (patchright-stealth, etc.)
  event-stream/            Unified event bus + SSE flow ticks
  client/                  openclaw-client (BFF for connector management)
  artifacts/               Artifact persistence (search evidence, research snapshots)
  web-search.ts            Tavily adapter
  execute-approved-proposal.ts   Sole execution entry
  execution-event-publisher.ts   HTTP publisher for ExecutionEvent
  action-receipt-publisher.ts    HTTP publisher for ActionReceipt
  mock.ts                  Mock implementation for tests
  types.ts                 Internal type aliases
```

## 执行边界 (v3.44.x)

`executeApprovedProposal` 是物理副作用贯穿的唯一条目。它接受包含经过验证的 `TaskEnvelope` + `ConnectorLease` 的 `ExecuteApprovedProposalParams`，通过 CapabilityRegistry 执行功能查找，运行Connector，发布 `ExecutionEvent` 和 `ActionReceipt`，并返回 `ExecuteApprovedProposalResult`。

来源：[packages/agent-os/src/adapter/execute-approved-proposal.ts](../../packages/agent-os/src/adapter/execute-approved-proposal.ts)。

强制执行的先决条件：

1. `ConnectorLease` 必须有效 (`validateLease`)。
2. `TaskEnvelope.actionType` 必须映射到已注册的 `Capability`。
3. `automationLevel` 必须满足 `automationGate` 所要求的风险。
4. 对于高风险/批量Connector（例如电子邮件批量发送 > 10 个收件人），leaseToken 必须由已审批的 `ApprovalCheckpoint` 颁发（请参阅AGENTS §3.3.1 节）。

## 频道

v3 中提供了两个通道：

- `FeishuChannelAdapter` - 飞书/Lark 入站+出站（通过webhook + Bot）。
- `WecomChannelAdapter` - WeCom 入站 + 出站。

两者均实现 `MessageChannel`（`send`、`verify`、`start`）。通过 `FeishuCredentials` 和 `WecomCredentials` 配置。它们是从 v3.44.11-dev 中的 `apps/web/src/lib/server/adapters/openclaw/channels/` 中提取的。

## 事件流

`event-stream/index.ts` 暴露：- `emitEvent`、`subscribeEvents`、`unsubscribeEvents`、`getSubscriberCount` - 核心总线。
- `sendHeartbeat` - SSE 消费者的活跃度。
- `registerEventPublisher` - 可插入的发布者。
- `emitOpenClawEvent`、`emitWorkflowEvent` - 传统兼容垫片。
- `subscribeExecutionEvents`、`emitBusEvent`、`dispatchTask` - 执行总线。
- `subscribeIntelStream`、`unsubscribeIntelStream`、`getIntelSubscriberCount`、`emitIntelEvent`、`sendIntelHeartbeat` - 英特尔 SSE。
- `sendFlowTickCompensation`、`getRecentFlowTicks` - 流量刻度补偿器助手。
- `startIntelMockGenerator`、`stopIntelMockGenerator`、`isIntelMockRunning` - 开发模拟生成器。

## 网页搜索（泰维利）

来源：[packages/agent-os/src/adapter/web-search.ts](../../packages/agent-os/src/adapter/web-search.ts)。

|出口|目的|
|--------|---------|
| `searchWeb(TavilySearchOptions)` |单身塔维利搜索|
| `searchWebBatch(...)` |批量并行搜索|
| `isTavilyAvailable()` |快速 API 密钥检查 |
| `classifyTavilyError(...)` |规范化错误类别 |
| `clearTavilyCache()`、`getTavilyCacheStats()`、`getTavilyUsageStats()` |缓存和使用情况可观察性 |
| `TavilySearchResult` / `TavilySearchResultItem` / `TavilyErrorInfo` |结果类型 |

## 工件持久性

`packages/agent-os/src/adapter/artifacts/` 存储从研究运行中收获的文物（屏幕截图、html 片段、证据记录）。适配器根据配置写入本地 Prisma `Artifact` 表或上游 OpenClaw 存储。

## 浏览器引擎

`packages/agent-os/src/adapter/browser/engines/` 可插拔浏览器引擎：

- 默认 `playwright-core`（硬依赖）。
- 可选 `playwright-extra` + `playwright-extra-plugin-stealth` 用于隐身。
- 可选 `patchright` 用于修补 Playwright。

引擎通过子路径 `./browser/engines` 导出（请参阅 [package.json](../../packages/agent-os/package.json)）。

## 构建/测试

```bash
pnpm --filter @orrix/agent-os/adapter build
pnpm --filter @orrix/agent-os/adapter test
# postinstall auto-runs npx playwright-core install chromium
```