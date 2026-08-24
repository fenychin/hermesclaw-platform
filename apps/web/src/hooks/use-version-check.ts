"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * 构建期内联的版本 SHA。
 * Dockerfile ARG NEXT_PUBLIC_GIT_SHA（与 /api/version 的 version.json 同一 GIT_SHA 来源）
 * 在 next build 时被内联进客户端 bundle；本地开发未传入时为 "unknown"（不触发横幅）。
 */
export const BUILD_SHA = process.env.NEXT_PUBLIC_GIT_SHA || "unknown";

/** 版本轮询间隔：5 分钟（配合部署文档 §9：promote 后 ≤6 分钟提示） */
export const VERSION_CHECK_INTERVAL_MS = 5 * 60 * 1000;

/** 纯函数：比对构建期与运行时 SHA，判断是否需要提示新版本 */
export function hasNewerVersion(buildSha: string, runtimeSha: string): boolean {
  if (!buildSha || buildSha === "unknown") return false; // 本地开发 / 未注入 → 不提示
  if (!runtimeSha || runtimeSha === "unknown") return false; // 运行时无 version.json → 不提示
  return runtimeSha !== buildSha;
}

export interface VersionCheckState {
  /** 是否检测到新版本（运行时 sha ≠ 构建期 sha） */
  hasNewVersion: boolean;
  /** 运行时 sha（调试展示用） */
  runtimeSha: string | null;
  /** 构建期 sha */
  buildSha: string;
}

const INITIAL_STATE: VersionCheckState = {
  hasNewVersion: false,
  runtimeSha: null,
  buildSha: BUILD_SHA,
};

/**
 * 轮询 /api/version，比对运行时版本与构建期版本，检测「新版本已就绪」。
 * - 挂载时立即检查 + 每 5 分钟轮询 + 页面重新可见（visibilitychange）时立即检查
 * - 网络异常静默忽略，交由下一轮轮询重试（横幅不可阻断主流程）
 */
export function useVersionCheck(): VersionCheckState {
  const [state, setState] = useState<VersionCheckState>(INITIAL_STATE);

  const checkVersion = useCallback(async () => {
    try {
      const res = await fetch("/api/version", { cache: "no-store" });
      if (!res.ok) return;
      const data: { sha?: string } = await res.json();
      const runtimeSha = data?.sha || "unknown";
      const hasNewVersion = hasNewerVersion(BUILD_SHA, runtimeSha);
      setState((prev) =>
        prev.runtimeSha === runtimeSha && prev.hasNewVersion === hasNewVersion
          ? prev
          : { hasNewVersion, runtimeSha, buildSha: BUILD_SHA },
      );
    } catch {
      // 静默忽略，下一轮轮询重试
    }
  }, []);

  useEffect(() => {
    void checkVersion();
    const timer = setInterval(checkVersion, VERSION_CHECK_INTERVAL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void checkVersion();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [checkVersion]);

  return state;
}
