"use client";

/**
 * PR-4C: useArtifactPreviewGrant —— 请求 artifact 预览 grant + 内容的 hook。
 *
 * 安全设计（用户规范 §D + §L）：
 * - 把 fetch 逻辑从 ArtifactCard/ArtifactPreview 中抽离，使 ArtifactCard 回归纯渲染组件
 * - grant token 仅保存在内存 state，不写入 localStorage / sessionStorage / URL query
 * - grant 获取 + preview-content 获取均在事件处理器（requestPreview）中完成，
 *   不使用 useEffect 副作用——避免 React 19 StrictMode 双调用导致 async setState
 *   在"假卸载"窗口期内被丢弃的问题（参见 invite/redeem/page-client.tsx 同类修复）
 * - 请求失败时返回结构化错误，由调用方决定如何展示
 * - 两个 fetch（grant + content）均带 30s AbortController 超时，避免后端慢响应
 *   或 dev server 冷编译导致 UI 永久卡在"请求预览中…"（PR-4C §L 渲染失败拒绝）
 *
 * 使用方式：
 *   const { content, loading, error, requestPreview, resetPreview } =
 *     useArtifactPreviewGrant(artifactId);
 */
import { useCallback, useState } from "react";

/** 单次 fetch 超时（ms）：覆盖 grant 签发 + content 获取两个请求 */
const PREVIEW_FETCH_TIMEOUT_MS = 30_000;

/**
 * 带 AbortController 超时的 fetch 包装。
 * 超时后抛出 AbortError，由调用方 catch 并设置友好错误消息。
 */
async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs: number = PREVIEW_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** 预览内容（成功获取后由 hook 持有） */
export interface PreviewContent {
  kind: string;
  payload: ArrayBuffer | string;
  truncated?: boolean;
  rowCount?: number;
  columnCount?: number;
}

export interface ArtifactPreviewGrantState {
  /** 已获取的预览内容（null 表示尚未获取或已被重置） */
  content: PreviewContent | null;
  /** 是否正在请求 grant 或获取内容 */
  loading: boolean;
  /** 请求失败原因（null 表示无错误） */
  error: string | null;
  /** 请求签发预览 grant 并获取内容 */
  requestPreview: () => Promise<void>;
  /** 清除内容与错误状态（关闭预览时调用） */
  resetPreview: () => void;
}

/**
 * 请求 artifact 预览 grant 并获取预览内容。
 *
 * 后端响应结构（successResponse 包装）：
 *   { success, data: { allowed, grant?: { grantId }, denyReasonCode?, denyMessage? } }
 *
 * 关键设计：grant 请求 + content 获取均在事件处理器中完成（非 useEffect），
 * 避免 React 19 StrictMode 双调用导致 grant 被消费两次或 async setState 丢失。
 */
export function useArtifactPreviewGrant(
  artifactId: string,
): ArtifactPreviewGrantState {
  const [content, setContent] = useState<PreviewContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestPreview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 1. 请求 preview grant（30s 超时，避免 UI 永久卡住）
      const grantResp = await fetchWithTimeout(
        `/api/artifacts/${artifactId}/preview`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        },
      );
      const grantJson = await grantResp.json();
      const grantPayload = grantJson?.data ?? grantJson;

      if (!grantPayload?.allowed || !grantPayload?.grant?.grantId) {
        setError(grantPayload?.denyMessage ?? "预览请求被拒绝");
        return;
      }

      const grantId = grantPayload.grant.grantId;

      // 2. 使用 grant 获取 preview-content（安全核查 2：grant token 走请求头；30s 超时）
      const contentResp = await fetchWithTimeout(
        `/api/artifacts/${artifactId}/preview-content`,
        {
          method: "GET",
          headers: { "X-Preview-Grant": grantId },
        },
      );

      if (!contentResp.ok) {
        const errorText = await contentResp.text().catch(() => "Preview failed");
        setError(errorText);
        return;
      }

      const contentType = contentResp.headers.get("Content-Type") ?? "";
      const previewKind = contentResp.headers.get("X-Preview-Kind") ?? "none";
      const truncated = contentResp.headers.get("X-Preview-Truncated") === "true";
      const rowCount = contentResp.headers.get("X-Preview-Row-Count");
      const columnCount = contentResp.headers.get("X-Preview-Column-Count");

      // CSV table → JSON
      if (contentType.includes("application/json")) {
        const json = await contentResp.json();
        setContent({
          kind: previewKind,
          payload: JSON.stringify(json),
          truncated,
          rowCount: rowCount ? parseInt(rowCount, 10) : undefined,
          columnCount: columnCount ? parseInt(columnCount, 10) : undefined,
        });
        return;
      }

      // 图片 / PDF / HTML → ArrayBuffer
      const buffer = await contentResp.arrayBuffer();
      setContent({
        kind: previewKind,
        payload: buffer,
        truncated,
        rowCount: rowCount ? parseInt(rowCount, 10) : undefined,
        columnCount: columnCount ? parseInt(columnCount, 10) : undefined,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        setError("预览请求超时，请稍后重试");
      } else {
        setError(err instanceof Error ? err.message : "预览请求失败");
      }
    } finally {
      setLoading(false);
    }
  }, [artifactId]);

  const resetPreview = useCallback(() => {
    setContent(null);
    setError(null);
  }, []);

  return { content, loading, error, requestPreview, resetPreview };
}
