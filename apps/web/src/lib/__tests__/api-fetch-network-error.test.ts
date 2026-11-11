import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * apiFetch 网络层失败翻译（2026-10-24 P1 修复）
 *
 * 背景：/brain/skills 创建自定义技能上传时，若 dev server 未运行/连接中断，
 * 浏览器原生 TypeError（Failed to fetch / Load failed）原样冒泡到 toast，
 * 用户只看到英文报错无法自诊（用户反馈"failed to upload skill"根因链）。
 *
 * 修复：apiFetch 捕获 TypeError 网络失败，翻译为携带请求路径的中文可诊断错误。
 * 本测试为 [长期红线]：禁止弱化断言。
 */

// useUser store 依赖zustand，在 jsdom 下直接导入模块即可（store 初始 workspaceId 为空）
import { apiClient } from "../api-client";

describe("apiFetch 网络层失败翻译 [长期红线]", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("fetch TypeError（Failed to fetch）→ 抛出含路径的中文可诊断错误", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(apiClient.installSkill(new FormData())).rejects.toThrow(
      /网络请求失败.*\/api\/brain\/skills\/install/,
    );
  });

  it("fetch TypeError（Load failed，Safari/WebKit 文案）→ 同样翻译且不泄漏原始英文为主消息", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Load failed"));

    await expect(apiClient.getSkills()).rejects.toThrow(/网络请求失败/);
  });

  it("非 TypeError 的AbortError 等异常 → 保持原样上抛（不误翻译）", async () => {
    const abortErr = Object.assign(new Error("The user aborted a request"), {
      name: "AbortError",
    });
    globalThis.fetch = vi.fn().mockRejectedValue(abortErr);

    await expect(apiClient.getSkills()).rejects.toThrow("The user aborted a request");
  });

  it("服务端正常响应时不受影响（201 + success:true 透传 data）", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: { skill: { id: "s1" } } }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );

    const res = await apiClient.installSkill(new FormData());
    expect(res).toEqual({ skill: { id: "s1" } });
  });
});
