"use client";

import { Component, memo, useState, useCallback, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { AlertTriangle, RotateCw } from "lucide-react";

/**
 * AI 消息 Markdown 渲染组件（懒加载包装 + 错误边界）
 *
 * 方案 B 止血：Streamdown 作为唯一渲染器，移除自研 react-markdown 链路。
 * —— Streamdown 内置 remend（未闭合语法修复）、Shiki 高亮、GFM 表格、KaTeX、CJK 优化，
 *    不再需要自研的 normalize → reconstruct → repair → fallback 链路。
 *
 * 真正的渲染逻辑在 streamdown-renderer.tsx，
 * 这里用 next/dynamic(ssr:false) 将其拆为独立块、按需加载。
 * 外层包裹 MarkdownErrorBoundary，确保渲染异常不会导致整条消息白屏。
 * 对外仍导出同名 MarkdownRenderer，调用方无需改动。
 *
 * R5 修复：
 * - 错误边界增加 `content` prop：降级时直接读取，无需从 children 反推 props
 * - 内容变化时重置 hasError：允许 next/dynamic chunk 加载失败后随内容更新自动重试
 *   （旧实现一旦 hasError=true 永久降级，即使 chunk 后续可加载也无法恢复）
 * - 写审计日志 `conversation.render.fallback_used`（dev console.warn，生产可接入批量上报）
 *
 * v3.00.18.04-beta 修复:
 * - ChunkLoadError 自动重试: Turbopack 热更新后 chunk 路径变化, 浏览器缓存旧引用导致加载失败
 * - 增加手动重试按钮: 自动重试 3 次仍失败时, 提供用户手动触发重试的入口
 * - retryKey state: 手动重试时递增, 强制 dynamic 重新加载 chunk
 */

// ChunkLoadError 自动重试包装器
// Turbopack dev 环境下, 热更新后 chunk 文件名带新 hash, 旧引用失效导致 ChunkLoadError
// 策略: 捕获加载错误, 重试 import (带 cache-busting), 最多重试 3 次
//
// 超时保护: 为 import() 添加 10s 超时, 防止 Promise 永久 pending
// (Turbopack dev + strict-dynamic CSP 在某些 Chrome 版本下会让 import() 挂起,
//  导致 MarkdownRenderer 永久卡在 "渲染中…", 触发降级路径让用户看到原始文本)
let chunkLoadRetryCount = 0;
const MAX_CHUNK_RETRIES = 3;
// 8s 超时：3 次重试 + 500ms delay × 3 ≈ 25.5s 总计（仍 < Playwright 默认 30s toBeVisible 红线）。
// —— 原 5s 预算实测不足：streamdown chunk 拖着 react-markdown/remark/rehype/katex/highlight
//    共 1.1MB+ 图谱，Turbopack dev 首访按需冷编译在内存紧张的机器上可超 16.5s（旧 5s×3 预算），
//    聊天历史首次渲染即触发加载 → 必然降级为纯文本。2026-10-29 放宽到 8s×3 并配合下方空闲预取。
const CHUNK_LOAD_TIMEOUT_MS = 8_000;

// 空闲预取（2026-10-29）：页面模块求值期即发起 streamdown chunk 编译（先于任何消息渲染的
// 数据拉取窗口），消除「首次懒加载 = 冷编译」竞态。仅浏览器端执行一次，失败静默
// （失败时由 loadStreamdownRendererWithRetry 的重试 + 降级兜底）。
if (typeof window !== "undefined") {
  const idleApi = (window as Window & { requestIdleCallback?: (cb: () => void) => void })
    .requestIdleCallback;
  const kick = () => {
    void import("./streamdown-renderer").catch(() => {});
  };
  if (typeof idleApi === "function") idleApi(kick);
  else setTimeout(kick, 1_500);
}

/** 从 unknown 错误中读取常用字段（name/message/code），避免显式 any */
function readErrorField(err: unknown, field: "name" | "message" | "code"): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const value = (err as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
}

async function loadStreamdownRendererWithRetry() {
  // 超时保护: 防止 import() Promise 永久 pending (CSP strict-dynamic 兼容性问题)。
  // 用 resolve 哨兵而非 reject：组件/测试卸载后定时器才到期时不会产生 unhandled rejection。
  const CHUNK_TIMEOUT = Symbol("streamdown-chunk-timeout");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<typeof CHUNK_TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(CHUNK_TIMEOUT), CHUNK_LOAD_TIMEOUT_MS);
    });
    const mod = await Promise.race([import("./streamdown-renderer"), timeoutPromise]);
    if (mod === CHUNK_TIMEOUT) {
      throw new Error("Loading chunk timeout (streamdown-renderer)");
    }
    chunkLoadRetryCount = 0; // 成功后重置计数
    return { default: mod.StreamdownRenderer };
  } catch (err) {
    // 检测 ChunkLoadError 或动态 import 失败（err 为 unknown，按字段守卫读取）
    const errorName = readErrorField(err, "name");
    const errorMessage = readErrorField(err, "message");
    const errorCode = readErrorField(err, "code");
    const isChunkError =
      errorName === "ChunkLoadError" ||
      errorMessage?.includes("Failed to load chunk") ||
      errorMessage?.includes("Loading chunk") ||
      errorMessage?.includes("Loading chunk timeout") ||
      errorCode === "MODULE_NOT_FOUND";

    if (isChunkError && chunkLoadRetryCount < MAX_CHUNK_RETRIES) {
      chunkLoadRetryCount++;
      console.warn(
        `[MarkdownRenderer] ChunkLoadError, 自动重试 ${chunkLoadRetryCount}/${MAX_CHUNK_RETRIES}...`,
        { error: errorMessage },
      );
      // 等待 500ms 后重试, 给 Turbopack 时间完成热更新
      await new Promise((resolve) => setTimeout(resolve, 500));
      return loadStreamdownRendererWithRetry();
    }

    // 重试耗尽或非 chunk 错误, 抛出让 ErrorBoundary 捕获
    console.error("[MarkdownRenderer] chunk 加载失败, 降级为纯文本", {
      error: errorMessage,
      retries: chunkLoadRetryCount,
    });
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const StreamdownRendererImpl = dynamic(
  loadStreamdownRendererWithRetry,
  {
    ssr: false,
    loading: () => (
      <p className="text-sm leading-relaxed text-muted-foreground/70">
        渲染中…
      </p>
    ),
  },
);

interface MarkdownErrorBoundaryProps {
  /** 渲染内容（降级时展示 + 作为 resetKey） */
  content: string;
  /** 流式推理过程（reasoning_content，可选） */
  reasoning?: string;
  children: ReactNode;
  /** v3.00.18.04-beta: 手动重试回调 */
  onRetry?: () => void;
}

interface MarkdownErrorBoundaryState {
  hasError: boolean;
  /** 上次降级时的 content，用于内容变化时重置 */
  erroredContent: string | null;
}

class MarkdownErrorBoundary extends Component<
  MarkdownErrorBoundaryProps,
  MarkdownErrorBoundaryState
> {
  constructor(props: MarkdownErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, erroredContent: null };
  }

  static getDerivedStateFromError(): MarkdownErrorBoundaryState {
    return { hasError: true, erroredContent: null };
  }

  componentDidCatch(error: Error) {
    // R5：写审计日志（dev 直接 console.warn，生产可接入批量上报通道）
    // —— 不记录正文内容，仅记录错误信息 + 内容长度（避免泄露用户输入）
    const auditPayload = {
      action: "conversation.render.fallback_used" as const,
      reason: error?.message ?? "unknown",
      contentLength: this.props.content?.length ?? 0,
      timestamp: new Date().toISOString(),
    };
    if (process.env.NODE_ENV !== "production") {
      console.warn("[MarkdownRenderer] 渲染异常，降级为纯文本:", auditPayload);
    }
    // 生产环境：可接入批量上报通道（window.fetch / Sentry / 自建日志管线）
    // 当前仅 console.warn，不记录正文内容（隐私 + 不阻塞渲染）

    // 锁定 erroredContent，避免后续 componentDidUpdate 把它当成"内容变化"触发重置
    this.setState((prev) => ({
      ...prev,
      erroredContent: this.props.content,
    }));
  }

  componentDidUpdate(prevProps: MarkdownErrorBoundaryProps) {
    // R5：内容变化时重置 hasError，允许 next/dynamic chunk 加载失败后自动重试
    // —— 旧实现 hasError=true 后永久降级，即使 chunk 后续可加载也无法恢复
    if (
      this.state.hasError &&
      this.state.erroredContent !== null &&
      prevProps.content !== this.props.content &&
      this.state.erroredContent !== this.props.content
    ) {
      this.setState({ hasError: false, erroredContent: null });
    }
  }

  render() {
    if (this.state.hasError) {
      // 降级：安全纯文本展示，保留原文内容，不丢数据
      // —— 项目 memory 规则：MarkdownRenderer 失败时降级为 <pre> + 黄色警告条 + 审计日志
      // v3.00.18.04-beta: 增加"重新渲染"按钮, 允许用户手动触发 chunk 重载
      return (
        <div className="rounded-md border border-warning/30 bg-warning/5 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-xs text-warning">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              Markdown 渲染失败，以下为原始文本
            </p>
            {this.props.onRetry && (
              <button
                type="button"
                onClick={this.props.onRetry}
                className="inline-flex items-center gap-1 rounded-md border border-warning/30 bg-warning/10 px-2 py-1 text-[11px] text-warning hover:bg-warning/20 transition-colors"
                title="重新加载渲染器组件"
              >
                <RotateCw className="h-3 w-3" aria-hidden="true" />
                重新渲染
              </button>
            )}
          </div>
          {this.props.reasoning && (
            <pre className="mb-2 text-xs leading-6 text-muted-foreground/80 whitespace-pre-wrap break-words border-l-2 border-warning/30 pl-2">
              {this.props.reasoning}
            </pre>
          )}
          <pre className="text-sm leading-7 text-foreground/90 whitespace-pre-wrap break-words">
            {this.props.content}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * React.memo 边界（2026-09-01 流式渲染性能）：
 * 流式输出经 RAF 节流后每帧 setState 一次，若无 memo 边界，父组件
 * （ConversationArea 消息列表）会带动全部历史消息的 MarkdownRenderer
 * 逐帧重渲染（props 未变但组件函数重执行 + 内部 useMemo 链路重查）。
 * memo 后 props（content/isStreaming/reasoning）不变的历史消息直接跳过，
 * CPU 占用与掉帧不再随消息数线性恶化。
 */
export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  isStreaming = false,
  reasoning,
}: {
  content: string;
  isStreaming?: boolean;
  reasoning?: string;
}) {
  // v3.00.18.04-beta: retryKey 用于强制 dynamic 组件重新挂载
  // 当用户点击"重新渲染"时, retryKey 递增, React key 变化导致组件完全重建
  // 这会触发 next/dynamic 重新执行 import(), 给 chunk 加载第二次机会
  const [retryKey, setRetryKey] = useState(0);
  const handleRetry = useCallback(() => {
    setRetryKey((prev) => prev + 1);
  }, []);

  return (
    <MarkdownErrorBoundary content={content} reasoning={reasoning} onRetry={handleRetry}>
      <StreamdownRendererImpl
        key={retryKey}
        content={content}
        isStreaming={isStreaming}
        reasoning={reasoning}
      />
    </MarkdownErrorBoundary>
  );
});
