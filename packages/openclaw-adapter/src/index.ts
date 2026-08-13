/**
 * @hermesclaw/openclaw-adapter
 * OpenClaw Execution Runtime Adapter — 三域原则第二域
 *
 * 此包是 OpenClaw 上游服务的唯一适配层。
 * 禁止在此包中：
 * - 修改 TaskEnvelope 的 intent/plan 字段（Hermes 权限）
 * - 实现记忆管理或工作流编排（Hermes 权限）
 * - 直接暴露 OpenClaw 内部 API 给前端（必须经过 hermes-kernel 调度）
 * - 含 React/Next/前端 UI 依赖
 *
 * 导出：
 * - createOpenClawAdapter() — 主要的执行适配器工厂函数
 * - ExecutionAdapter 接口 — dispatch / subscribe / getStatus
 * - createGatewayClient() — 轻量级 gateway 客户端（通道消息发送）
 * - OpenClawHttpClient — 完整 HTTP 客户端类（高级用法）
 * - getConnectors / updateConnector — 连接器管理（从主应用 API 路由调用）
 */

// 主执行适配器
export { createOpenClawAdapter } from './executor'
export type { ExecutionAdapter, LocalExecutor } from './executor'

// P1.2b-v3: web-search LocalExecutor —— OpenClaw 内置 connector 执行器
// 默认走真实 HTTP gateway；仅 OPENCLAW_WEB_SEARCH_MODE=mock 时走 localExecutor
export {
  webSearchLocalExecutor,
  createWebSearchAdapter,
  getWebSearchExecutionMode,
  WEB_SEARCH_EXECUTION_MODES,
} from './executors/web-search-local-executor'
export type { WebSearchExecutionMode } from './executors/web-search-local-executor'

// MVP: text-analysis LocalExecutor —— 本地纯算法要点总结执行器（demo 用）
// 执行模式固定为 "local"，禁止冒充真实外部执行
export {
  textAnalysisLocalExecutor,
  TEXT_ANALYSIS_EXECUTION_MODE,
} from './executors/text-analysis-local-executor'
export type { TextAnalysisExecutionMode } from './executors/text-analysis-local-executor'

// Skill Config Validator — 技能配置校验（P1-2 重命名：原 executeSkillTest → validateSkillConfig）
export { validateSkillConfig, executeSkillTest } from './executor/skill-executor'
export type {
  SkillRecord,
  SkillTestInput,
  SkillExecutorDeps,
  SkillTestResult,
} from './executor/skill-executor'

// ExecutionEvent 统一构造工厂（唯一的事件构造点，禁止外部直接字面量构造）
export { createExecutionEvent } from './executor/event-factory'
export type { CreateExecutionEventParams } from './executor/event-factory'

// Channel — 多渠道消息适配器（飞书/企业微信，纯逻辑实现）
// v3.44.11-dev：从 apps/web/src/lib/server/adapters/openclaw/channels/ 下沉
export { FeishuChannelAdapter, WecomChannelAdapter } from './channel'
export type {
  MessageChannel,
  IncomingMessage,
  SendOpts,
  FeishuCredentials,
  WecomCredentials,
} from './channel'

// Gateway HTTP 客户端
export { OpenClawHttpClient } from './gateway/client'
export { createGatewayClient } from './gateway'

// Event Stream — 事件发射器 + 执行总线 + Intel SSE 流 + Mock 发生器
// v3.44.11-dev：从 4 个顶层文件重组为 event-stream/ 子目录
export {
  emitEvent,
  subscribeEvents,
  unsubscribeEvents,
  getSubscriberCount,
  sendHeartbeat,
  registerEventPublisher,
  // 兼容层：旧枚举事件 → 标准 ExecutionEvent 转换
  emitOpenClawEvent,
  emitWorkflowEvent,
  // 执行总线
  subscribeExecutionEvents,
  emitBusEvent,
  dispatchTask,
  // Intel SSE 事件流
  subscribeIntelStream,
  unsubscribeIntelStream,
  getIntelSubscriberCount,
  emitIntelEvent,
  sendIntelHeartbeat,
  sendFlowTickCompensation,
  getRecentFlowTicks,
  // Intel SSE Mock 事件发生器（仅开发/测试）
  startIntelMockGenerator,
  stopIntelMockGenerator,
  isIntelMockRunning,
} from './event-stream'
export type {
  EventPublisher,
  EventSubscriptionFilter,
  ExecutorCallback,
  IntelStreamFilter,
} from './event-stream'

// 连接器管理
export { getConnectors, updateConnector } from './client/openclaw-client'

// Tavily Web Search 适配器（全网真实搜索数据采集）
export {
  searchWeb,
  searchWebBatch,
  isTavilyAvailable,
  classifyTavilyError,
  clearTavilyCache,
  getTavilyCacheStats,
  getTavilyUsageStats,
} from './web-search'
export type {
  TavilySearchOptions,
  TavilySearchResult,
  TavilySearchResultItem,
  TavilyErrorInfo,
} from './web-search'

// ─── 第 4 批-4.2：OpenClaw 执行边界 ──────────────────────────────────
// ExecutionEvent / ActionReceipt Publisher（HTTP → Hermes internal callback）
export { publishExecutionEvent } from "./execution-event-publisher"
export type { PublishEventResult, PublishEventParams } from "./execution-event-publisher"

export { publishActionReceipt } from "./action-receipt-publisher"
export type { PublishReceiptResult, PublishReceiptParams } from "./action-receipt-publisher"

// Execute Approved Proposal —— OpenClaw 唯一执行入口
export {
  executeApprovedProposal,
  validateLease,
} from "./execute-approved-proposal"
export type {
  ConnectorExecutionResult,
  EventCallback,
  ReceiptCallback,
  ConnectorExecutor,
  ExecuteApprovedProposalParams,
  ExecuteApprovedProposalResult,
} from "./execute-approved-proposal"

// Browser Runtime — 联网搜索 B+ 双引擎浏览器执行层（SEARCH-P1-01）
export {
  createBrowserRuntime,
  createSessionManager,
  createProxyRouter,
  createCaptchaHandoff,
  createEntityExtractor,
  createReceiptWriter,
  createEvidencePackBuilder,
  createPlaywrightStealthEngine,
  createPatchrightEngine,
  createStaticEngine,
  createPlaywrightBrowser,
  createPlaywrightSession,
} from './browser'
export type {
  BrowserRuntime,
  BrowserRuntimeDeps,
  BrowserRuntimeResult,
  BrowserEngine,
  BrowserSession,
  EngineResult,
  BrowserPageContent,
  SearchResultItem,
  ReceiptWriter,
  EvidencePackBuilder,
  PlaywrightStealthEngineDeps,
  PatchrightEngineDeps,
  StaticEngineDeps,
  HandoffEvidence,
  HandoffResult,
} from './browser'

// Browser Engines 工厂封装（P0-#1 修复）
// - installBrowserEngines: 安装三引擎；peer deps 缺失时优雅降级
// - hasFullBrowserStack: 检查双引擎可用性
export { installBrowserEngines, hasFullBrowserStack } from './browser/engines'
export type { InstalledEngines } from './browser/engines'

// SSRF Guard — OpenClaw 执行安全边界（apps/web 与内部模块均可复用）
// - checkSsrf: URL 字面值校验
// - checkSsrfWithDns: 含 DNS 解析校验（防 DNS rebinding）
// - fetchWithSsrfGuard: 带 SSRF 防护的 fetch 高阶函数（逐跳校验重定向）
export {
  checkSsrf,
  checkRedirectSsrf,
  checkSsrfBatch,
  checkSsrfWithDns,
  fetchWithSsrfGuard,
} from './browser/ssrf-guard'
export type {
  SsrfCheckResult,
  FetchWithSsrfGuardOptions,
  FetchSsrfFailure,
  FetchSsrfSuccess,
} from './browser/ssrf-guard'

// Search URL Builder（P2 #10）：把 SearchTarget 翻译为可访问 URL
export { buildSearchUrl, isHttpUrl } from './browser/search-url-builder'

// ─── PR-4A: Artifact 生成与持久化执行层 ────────────────────────────
// OpenClaw 是唯一文件生成与存储执行层。
// Hermes 负责任务、策略、审批、审计与提案治理；UI 只读取投影。
//
// 安全约束：
// - storageRef 是不透明内部引用，绝不向客户端返回 bucket key / filesystem path / presigned URL
// - 完整 sha256 仅在运行时事件中传递，对话投影只暴露前 12 位
// - 没有 artifact.created Event 与完整 ActionReceipt 的文件，不能存在 ready 状态
export {
  writeArtifact,
  createLocalFilesystemAdapter,
  isValidStorageRef,
  STORAGE_PROVIDER,
  computeSha256,
  validateMagicBytes,
  inferPreviewKind,
  // PR-4C: 安全预览 renderer
  renderPreview,
  renderImagePreview,
  renderCsvPreview,
  renderHtmlSandboxPreview,
  renderPdfPreview,
  renderMetadataOnlyPreview,
  PreviewRenderError,
  PREVIEW_SECURITY_POLICY,
  HTML_SANDBOX_CSP,
  HTML_SANDBOX_IFRAME_ATTRS,
  HTML_SANDBOX_SRCDOC_CSP_META,
  isPreviewable,
  inferPreviewRenderKind,
  isOfficeDocument,
  isDangerousMime,
} from './artifacts'
export type {
  WriteArtifactParams,
  WriteArtifactResult,
  ArtifactWriterDeps,
  ArtifactEventCallback,
  ArtifactReceiptCallback,
  ArtifactStorageAdapter,
  LocalFilesystemAdapterOptions,
  MagicByteValidationResult,
  // PR-4C: 安全预览 renderer 类型
  PreviewRendererInput,
  PreviewRenderResult,
  PreviewRenderKind,
  PreviewContentType,
  CsvTablePayload,
} from './artifacts'

// 类型
export type {
  OpenClawAdapterConfig,
  OpenClawExecuteTaskRequest,
  OpenClawTaskResult,
  OpenClawTaskStatus,
  OpenClawConnectorStatus,
  OpenClawConnectorHealth,
  OpenClawSyncDataRequest,
  OpenClawSyncResult,
  OpenClawSyncStatus,
  // Cron 调度
  OpenClawCronJob,
  OpenClawCronCreateRequest,
  OpenClawCronListRequest,
  OpenClawCronListResult,
  OpenClawCronJobResult,
  OpenClawCronDeleteResult,
} from './types'
