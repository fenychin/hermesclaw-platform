/**
 * Artifacts 子模块统一导出 —— OpenClaw artifact 生成与持久化执行层
 *
 * 三层职责（用户规范 §I PR-4A）：
 * - artifact-writer：主编排器（SHA-256 + magic-byte + 持久化 + 事件回传）
 * - storage-adapter：本地文件系统适配器（开发环境，生产环境替换为 S3/OSS）
 * - integrity：SHA-256 计算与 magic-byte 校验
 *
 * 安全边界：
 * - storageRef 是不透明内部引用，不向客户端返回 bucket key / filesystem path / presigned URL
 * - 完整 sha256 仅在运行时事件中传递，对话投影只暴露前 12 位
 * - 没有 artifact.created Event 与完整 ActionReceipt 的文件，不能存在 ready 状态
 */
export {
  writeArtifact,
} from "./artifact-writer"
export type {
  WriteArtifactParams,
  WriteArtifactResult,
  ArtifactWriterDeps,
  ArtifactEventCallback,
  ArtifactReceiptCallback,
} from "./artifact-writer"

export {
  createLocalFilesystemAdapter,
  isValidStorageRef,
  STORAGE_PROVIDER,
} from "./storage-adapter"
export type {
  ArtifactStorageAdapter,
  LocalFilesystemAdapterOptions,
} from "./storage-adapter"

export {
  computeSha256,
  validateMagicBytes,
  inferPreviewKind,
} from "./integrity"
export type {
  MagicByteValidationResult,
} from "./integrity"

// PR-4C: 安全预览 renderer
export {
  renderPreview,
  renderImagePreview,
  renderCsvPreview,
  renderHtmlSandboxPreview,
  renderPdfPreview,
  renderMetadataOnlyPreview,
  PreviewRenderError,
} from "./preview-renderer"
export type {
  PreviewRendererInput,
  PreviewRenderResult,
  PreviewRenderKind,
  PreviewContentType,
  CsvTablePayload,
} from "./preview-contract"
export {
  PREVIEW_SECURITY_POLICY,
  HTML_SANDBOX_CSP,
  HTML_SANDBOX_IFRAME_ATTRS,
  HTML_SANDBOX_SRCDOC_CSP_META,
  isPreviewable,
  inferPreviewRenderKind,
  isOfficeDocument,
  isDangerousMime,
} from "./preview-contract"
