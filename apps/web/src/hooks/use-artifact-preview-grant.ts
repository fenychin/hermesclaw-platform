"use client";

/**
 * PR-4C: useArtifactPreviewGrant —— 请求 artifact 预览 grant 的 hook。
 *
 * 安全设计（用户规范 §D + §L）：
 * - 把 fetch 逻辑从 ArtifactCard 中抽离，使 ArtifactCard 回归纯渲染组件
 * - grant token 仅保存在内存 state，不写入 localStorage / sessionStorage / URL query
 * - 请求失败时返回结构化错误，由调用方决定如何展示
 *
 * 使用方式：
 *   const { grantId, loading, error, requestPreview, resetPreview } =
 *     useArtifactPreviewGrant(artifactId);
 */
import { useCallback, useState } from "react";

export interface ArtifactPreviewGrantState {
  /** 已签发的 grantId（null 表示尚未签发或已被重置） */
  grantId: string | null;
  /** 是否正在请求 grant */
  loading: boolean;
  /** 请求失败原因（null 表示无错误） */
  error: string | null;
  /** 请求签发预览 grant */
  requestPreview: () => Promise<void>;
  /** 清除 grant 与错误状态（关闭预览时调用） */
  resetPreview: () => void;
}

/**
 * 请求 artifact 预览 grant。
 *
 * 后端响应结构（successResponse 包装）：
 *   { success, data: { allowed, grant?: { grantId }, denyReasonCode?, denyMessage? } }
 */
export function useArtifactPreviewGrant(
  artifactId: string,
): ArtifactPreviewGrantState {
  const [grantId, setGrantId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestPreview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/artifacts/${artifactId}/preview`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        },
      );
      const json = await response.json();
      const payload = json?.data ?? json;
      if (payload?.allowed && payload?.grant?.grantId) {
        setGrantId(payload.grant.grantId);
      } else {
        setError(payload?.denyMessage ?? "预览请求被拒绝");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "预览请求失败");
    } finally {
      setLoading(false);
    }
  }, [artifactId]);

  const resetPreview = useCallback(() => {
    setGrantId(null);
    setError(null);
  }, []);

  return { grantId, loading, error, requestPreview, resetPreview };
}
