// @vitest-environment jsdom
/**
 * G3 版本检测 hook（§9 蓝绿部署 · 前端版本更新提示）回归测试
 *
 * 验收标准：
 * - 本地开发（NEXT_PUBLIC_GIT_SHA=unknown）不触发横幅
 * - 运行时 /api/version 的 sha 与构建期 sha 相同 → 不提示
 * - 运行时 sha 与构建期 sha 不同 → 提示新版本
 * - 网络异常静默忽略，不抛错
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import {
  hasNewerVersion,
  useVersionCheck,
} from "@/hooks/use-version-check";

describe("hasNewerVersion（纯函数）", () => {
  it("本地开发（buildSha=unknown）永不提示", () => {
    expect(hasNewerVersion("unknown", "abc123")).toBe(false);
    expect(hasNewerVersion("unknown", "unknown")).toBe(false);
    expect(hasNewerVersion("", "abc123")).toBe(false);
  });

  it("运行时无 version.json（runtimeSha=unknown/空）不提示", () => {
    expect(hasNewerVersion("abc123", "unknown")).toBe(false);
    expect(hasNewerVersion("abc123", "")).toBe(false);
    expect(hasNewerVersion("", "")).toBe(false);
  });

  it("运行时 sha === 构建期 sha 不提示", () => {
    expect(hasNewerVersion("abc123", "abc123")).toBe(false);
  });

  it("运行时 sha ≠ 构建期 sha 提示", () => {
    expect(hasNewerVersion("abc123", "def456")).toBe(true);
  });
});

describe("useVersionCheck", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("构建期 unknown（本地开发）时即使运行时 sha 变化也不触发", async () => {
    // 测试环境未设置 NEXT_PUBLIC_GIT_SHA → BUILD_SHA="unknown"（静态导入即捕获）
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ sha: "abc123" }),
    } as Response);

    const { result } = renderHook(() => useVersionCheck());
    await waitFor(() => expect(result.current.runtimeSha).toBe("abc123"));
    expect(result.current.hasNewVersion).toBe(false);
    expect(result.current.buildSha).toBe("unknown");
  });

  it("运行时 sha ≠ 构建期 sha 时检测到新版本", async () => {
    vi.stubEnv("NEXT_PUBLIC_GIT_SHA", "build-aaa");
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ sha: "runtime-bbb" }),
    } as Response);

    // 重置模块注册表，让动态 import 重新读取被 stub 的 NEXT_PUBLIC_GIT_SHA 并捕获为 BUILD_SHA
    vi.resetModules();
    const { useVersionCheck: fresh } = await import(
      "@/hooks/use-version-check"
    );

    const { result } = renderHook(() => fresh());
    await waitFor(() => expect(result.current.runtimeSha).toBe("runtime-bbb"));
    expect(result.current.hasNewVersion).toBe(true);
    expect(result.current.buildSha).toBe("build-aaa");
  });

  it("运行时 sha === 构建期 sha 时不触发", async () => {
    vi.stubEnv("NEXT_PUBLIC_GIT_SHA", "build-aaa");
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ sha: "build-aaa" }),
    } as Response);

    let useVersionCheckFresh:
      | typeof import("@/hooks/use-version-check").useVersionCheck
      | undefined;
    vi.resetModules();
    const freshMod = await import("@/hooks/use-version-check");
    useVersionCheckFresh = freshMod.useVersionCheck;

    const { result } = renderHook(() => useVersionCheckFresh!());
    await waitFor(() => expect(result.current.runtimeSha).toBe("build-aaa"));
    expect(result.current.hasNewVersion).toBe(false);
  });

  it("fetch 失败时静默忽略，不抛错且不误报", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("network down"));
    const { result } = renderHook(() => useVersionCheck());
    // 等待一轮检查完成（fetch reject → 静默捕获）
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.hasNewVersion).toBe(false);
  });
});
