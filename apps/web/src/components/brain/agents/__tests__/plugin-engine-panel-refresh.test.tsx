// @vitest-environment jsdom
/**
 * 回归测试：插件外挂面板 · 挂载状态审批后即时反馈（生产 2026-10-12 验收反馈）
 *
 * 事故现象：连接器/技能绑定治理审批在 /approvals 通过后，插件 tab 的卡片仍显示
 *   「挂载待审批」，须手动刷新（且旧版「刷新」按钮只拉插件列表不拉挂载状态，
 *   点了也不翻转）才能看到「已挂载」。
 *
 * 修复契约（[长期红线]）：
 *   1. 「刷新」按钮必须同时重拉 SkillBinding 挂载状态（SkillBinding 表为权威）
 *   2. agent 对象引用变化（父页 ["agent"] 查询重校验注入）时必须重拉挂载状态
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import type { Agent } from "@/types";

const fetchWithWorkspaceMock = vi.fn();
vi.mock("@/lib/api-client", () => ({
  fetchWithWorkspace: (...args: unknown[]) => fetchWithWorkspaceMock(...(args as [])),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}));

import { PluginEnginePanel } from "../PluginEnginePanel";

const PLUGIN = {
  id: "ext-plugin-1",
  name: "网页摘要插件",
  description: "测试用外部插件",
  repo: "example/summary",
  repoUrl: "https://github.com/example/summary",
  stars: 10,
  category: "tools",
  tags: ["摘要"],
  icon: "🧩",
  installed: true,
  skillId: "skill-ext-1",
  trust: { trust: "trusted", curated: true, label: "可信", hint: "官方精选" },
};

const AGENT = {
  id: "default:agent-006",
  name: "获客智能体",
  role: "acquisition",
  description: "测试用智能体",
  status: "active",
  source: "builtin",
  category: [],
  bindSkills: ["skill-ext-1"],
  bindConnectors: [],
  externalPluginHooks: [],
  memoryPermission: "read",
  harnessVersion: "1.0",
  automationLevel: "L2",
  canDo: [],
  cannotDo: [],
  stats: { todayTasks: 0, successRate: 0, avgDuration: "0s" },
  lastActive: new Date().toISOString(),
  createdAt: new Date().toISOString(),
} as unknown as Agent;

function mockBackend(bindingStatus: "pending" | "approved") {
  fetchWithWorkspaceMock.mockImplementation(async (url: string) => {
    if (String(url).includes("/api/plugins/external")) {
      return {
        ok: true,
        json: async () => ({ data: { plugins: [PLUGIN] } }),
      };
    }
    // skill-bindings
    return {
      ok: true,
      json: async () => ({
        data: [{ id: "sb-1", skillId: "skill-ext-1", approvalStatus: bindingStatus }],
      }),
    };
  });
}

beforeEach(() => {
  fetchWithWorkspaceMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("PluginEnginePanel · 挂载状态审批后即时反馈", () => {
  it("[长期红线] 「刷新」按钮必须同时重拉 SkillBinding 挂载状态（pending → approved 翻转可见）", async () => {
    mockBackend("pending");
    const { rerender } = render(<PluginEnginePanel agent={AGENT} />);
    expect(await screen.findByText("挂载待审批")).toBeTruthy();

    // 审批已通过（服务端 SkillBinding → approved），用户点「刷新」
    mockBackend("approved");
    // fetchPlugins 内部 setLoading(true) → loading 骨架屏 → 用 rerender 保持挂载
    fireEvent.click(screen.getByRole("button", { name: /刷新/ }));
    rerender(<PluginEnginePanel agent={AGENT} />);

    await waitFor(() => {
      expect(screen.getByText("已挂载")).toBeTruthy();
    });
    // 挂载状态端点被再次调用（旧实现只拉插件列表，不拉 bindings）
    const bindingsCalls = fetchWithWorkspaceMock.mock.calls.filter((c) =>
      String(c[0]).includes("skill-bindings"),
    );
    expect(bindingsCalls.length).toBeGreaterThanOrEqual(2);
  });

  it("[长期红线] agent 对象引用更新（父页查询重校验）时必须重拉挂载状态", async () => {
    mockBackend("pending");
    const { rerender } = render(<PluginEnginePanel agent={AGENT} />);
    expect(await screen.findByText("挂载待审批")).toBeTruthy();

    // 模拟父页 ["agent"] refetchOnMount:"always" 完成 → 新 agent 对象注入
    mockBackend("approved");
    const nextAgent = { ...AGENT } as Agent;
    rerender(<PluginEnginePanel agent={nextAgent} />);

    await waitFor(() => {
      expect(screen.getByText("已挂载")).toBeTruthy();
    });
  });
});
