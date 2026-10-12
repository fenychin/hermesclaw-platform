// @vitest-environment jsdom
/**
 * 回归测试：MCP 数据接入配置卡（2026-10-12 用户反馈 —— 管理页直接配置，不要绕行 /brain/mcp）
 *
 * 覆盖：
 * 1. 命中模板的 MCP 插件（notion-mcp）→ 渲染「MCP 数据接入」卡 + 未接入徽标 + 凭据表单
 * 2. 保存并接入 → POST /api/openclaw/mcp 携带模板命令与凭据 → 成功后「已接入」
 * 3. 未命中模板的插件（firecrawl 无模板... 注意 firecrawl 有模板；用 browser-use 验证不渲染）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

const fetchWithWorkspaceMock = vi.fn();
vi.mock("@/lib/api-client", () => ({
  fetchWithWorkspace: (...args: unknown[]) => fetchWithWorkspaceMock(...(args as [])),
}));

let mockIsAdmin = true;
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: mockIsAdmin ? "admin" : "member" } } }),
}));

import { McpConnectCard } from "../mcp-connect-card";

function mockBackend(opts: { registered: boolean; postOk?: boolean; postStatus?: number }) {
  fetchWithWorkspaceMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u === "/api/openclaw/mcp" && (!init?.method || init.method === "GET")) {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          data: { servers: opts.registered ? [{ name: "notion" }] : [], count: opts.registered ? 1 : 0 },
        }),
      };
    }
    if (u === "/api/openclaw/mcp" && init?.method === "POST") {
      return {
        ok: opts.postOk !== false,
        status: opts.postOk === false ? (opts.postStatus ?? 500) : 200,
        json: async () =>
          opts.postOk === false
            ? { ok: false, error: { message: "网关不可达" } }
            : { ok: true, data: { name: "notion" } },
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, data: {} }) };
  });
}

beforeEach(() => {
  fetchWithWorkspaceMock.mockReset();
  mockIsAdmin = true;
});

afterEach(() => {
  cleanup();
});

describe("McpConnectCard · 管理页直配 MCP 接入", () => {
  it("[长期红线] notion-mcp 渲染接入卡：未接入徽标 + 凭据表单；保存后 POST 注册并翻转「已接入」", async () => {
    mockBackend({ registered: false });
    render(<McpConnectCard pluginId="notion-mcp" pluginName="Notion MCP" />);

    expect(await screen.findByText("MCP 数据接入")).toBeTruthy();
    expect(await screen.findByText(/未接入/)).toBeTruthy();
    // 凭据表单存在（Notion 凭据头）
    expect(await screen.findByText(/Notion 凭据头/)).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/ntn_/), {
      target: { value: '{"Authorization":"Bearer ntn_test"}' },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存并接入/ }));

    await waitFor(() => {
      expect(screen.getByText(/已接入 · 对话可调用/)).toBeTruthy();
    });
    const postCall = fetchWithWorkspaceMock.mock.calls.find(
      (c) => c[0] === "/api/openclaw/mcp" && c[1]?.method === "POST",
    );
    expect(postCall).toBeTruthy();
    const body = JSON.parse(postCall![1].body);
    expect(body).toMatchObject({
      name: "notion",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@notionhq/notion-mcp-server"],
      autoStart: true,
    });
    expect(body.env.OPENAPI_MCP_HEADERS).toContain("ntn_test");
  });

  it("必填凭据缺失时不提交并提示", async () => {
    mockBackend({ registered: false });
    render(<McpConnectCard pluginId="notion-mcp" pluginName="Notion MCP" />);
    await screen.findByText(/未接入/);

    fireEvent.click(screen.getByRole("button", { name: /保存并接入/ }));
    await waitFor(() => {
      expect(screen.getByText(/请填写「Notion 凭据头/)).toBeTruthy();
    });
    expect(
      fetchWithWorkspaceMock.mock.calls.some((c) => c[1]?.method === "POST"),
    ).toBe(false);
  });

  it("非管理员显示权限提示，不渲染提交按钮", async () => {
    mockIsAdmin = false;
    mockBackend({ registered: false });
    render(<McpConnectCard pluginId="notion-mcp" pluginName="Notion MCP" />);
    await screen.findByText(/未接入/);
    expect(screen.queryByRole("button", { name: /保存并接入/ })).toBeNull();
    expect(screen.getByText(/需管理员账号/)).toBeTruthy();
  });

  it("未命中模板的插件不渲染接入卡", () => {
    const { container } = render(<McpConnectCard pluginId="browser-use" pluginName="Browser Use" />);
    expect(container.textContent).toBe("");
  });
});
