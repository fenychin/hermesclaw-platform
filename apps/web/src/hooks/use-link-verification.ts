"use client";

import { useCallback } from "react";

export type LinkVerificationResult =
  | { ok: true; url: string }
  | { ok: false; reason: "invalid-protocol" | "invalid-url"; url: string };

/**
 * 前端轻量链接安全校验（方案 A）。
 *
 * - 仅放行显式以 http:// / https:// 开头的外部链接
 * - 拒绝 javascript: / data: / file: / vbscript: / about: / blob: 等危险协议
 * - 拒绝空字符串、相对路径、畸形 URL
 */
export function verifyLink(url: string): LinkVerificationResult {
  const trimmed = url.trim();

  if (!trimmed) {
    return { ok: false, reason: "invalid-url", url };
  }

  // 必须是显式 http/https 绝对 URL，避免 new URL(relative, base) 误解析
  if (!/^https?:\/\//i.test(trimmed)) {
    const protocolMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
    return {
      ok: false,
      reason: protocolMatch ? "invalid-protocol" : "invalid-url",
      url,
    };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, reason: "invalid-protocol", url };
    }
    return { ok: true, url: parsed.href };
  } catch {
    return { ok: false, reason: "invalid-url", url };
  }
}

/**
 * Hook 包装，方便组件内直接调用校验。
 */
export function useLinkVerification() {
  const check = useCallback((url: string) => verifyLink(url), []);
  return { check, verifyLink };
}
