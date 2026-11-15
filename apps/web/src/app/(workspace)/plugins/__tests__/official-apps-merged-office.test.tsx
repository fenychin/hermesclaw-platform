// @vitest-environment jsdom
/**
 * 回归测试：官方办公应用并入「办公应用」分类（2026-11-09 用户验收反馈）
 *
 * 事故现象：插件市场把飞书 / 企微 / Slack 三个官方 MCP 应用单独列为「官方办公应用」
 *   分区（自带描边卡片 + 安装/卸载按钮），与下方「办公应用」分类的简约卡片风格割裂。
 *
 * 修复契约（[长期红线]）：
 *   1. 不再有独立的「官方办公应用」分区标题与副标题
 *   2. 三个官方 MCP 应用作为普通条目出现在「办公应用」分类分区内
 *   3. 与市场其他条目同风格：未安装 → 「安装」按钮；安装成功 → 开关（激活态）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";

const fetchWithWorkspaceMock = vi.fn();
vi.mock("@/lib/api-client", () => ({
  fetchWithWorkspace: (...args: unknown[]) => fetchWithWorkspaceMock(...(args as [])),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { role: "admin" } }, status: "authenticated" }),
}));
// next/link 在 app router 之外渲染需要 Router context，测试里降级为普通 <a>
vi.mock("next/link", async () => {
  const ReactModule = await import("react");
  return {
    default: ({ href, children, ...rest }: { href?: unknown; children?: React.ReactNode }) =>
      ReactModule.createElement(
        "a",
        { href: typeof href === "string" ? href : "#", ...rest },
        children,
      ),
  };
});

import PluginsPage from "../page";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

const NOTION = {
  id: "notion-mcp",
  name: "Notion MCP",
  description: "通过 MCP 让 AI 直接读写 Notion 工作区",
  repo: "makenotion/notion-mcp-server",
  repoUrl: "https://github.com/makenotion/notion-mcp-server",
  stars: 18000,
  category: "office",
  tags: ["notion"],
  icon: "📝",
  installed: false,
};

beforeEach(() => {
  fetchWithWorkspaceMock.mockReset();
  // 2026-11-15：安装成功后会回读 GET 确认服务端状态（防「假安装」），
  // 因此 mock 需要有状态：POST install 后 GET 必须返回 installed=true。
  const installedOfficial = new Set<string>();
  fetchWithWorkspaceMock.mockImplementation(
    async (input: unknown, init?: { method?: string; body?: string }) => {
      const url = String(input);
      if (url.startsWith("/api/plugins/official/")) {
        const pluginId = url.split("/")[4] ?? "";
        if (init?.method === "POST") {
          const body = init.body ? (JSON.parse(init.body) as { action?: string }) : {};
          if (body.action === "install") installedOfficial.add(pluginId);
          else installedOfficial.delete(pluginId);
          return jsonResponse({ success: true, data: { installed: body.action === "install" } });
        }
        return jsonResponse({ success: true, data: { installed: installedOfficial.has(pluginId) } });
      }
      if (url === "/api/plugins/external") {
        return jsonResponse({ success: true, data: { plugins: [NOTION] } });
      }
      if (url === "/api/plugins/clawhub") {
        return jsonResponse({ success: true, data: { skills: [], degraded: false } });
      }
      if (url === "/api/plugins/dev-marketplace") {
        return jsonResponse({ success: true, data: { plugins: [] } });
      }
      throw new Error(`unexpected fetch: ${url}`);
    },
  );
});

afterEach(() => {
  cleanup();
});

describe("插件市场 · 官方办公应用并入办公应用分类", () => {
  it("三个官方 MCP 应用归入「办公应用」分区，且不再有独立分区标题", async () => {
    render(<PluginsPage />);

    // 分区标题渲染出来（等三源清单 + 官方状态都落地）
    const sectionHeading = await screen.findByText("办公应用");
    expect(sectionHeading).toBeTruthy();

    // 独立分区标题与副标题必须消失（精确匹配，不会命中「飞书官方办公应用」卡片名）
    expect(screen.queryByText("官方办公应用")).toBeNull();
    expect(screen.queryByText(/渠道授权即平台能力/)).toBeNull();

    const officeSection = document.querySelector('[data-category="办公应用"]') as HTMLElement;
    expect(officeSection).toBeTruthy();

    for (const name of ["飞书官方办公应用", "企业微信官方办公应用", "Slack 官方办公应用"]) {
      expect(within(officeSection).getByText(name)).toBeTruthy();
    }
    // 与既有办公应用条目同区并列（不是被替换掉）
    expect(within(officeSection).getByText("Notion MCP")).toBeTruthy();
  });

  it("官方应用沿用简约安装风格：点击安装 → POST install，成功后卡片翻转为开关", async () => {
    render(<PluginsPage />);

    const card = await screen.findByTestId("plugin-card-official:feishu-mcp");
    fireEvent.click(within(card).getByRole("button", { name: "安装" }));

    await waitFor(() =>
      expect(fetchWithWorkspaceMock).toHaveBeenCalledWith(
        "/api/plugins/official/feishu-mcp/install",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "install" }),
        }),
      ),
    );

    // 安装成功即本地翻转：同一张卡片出现激活开关（与「办公应用」其他条目一致）
    await waitFor(() =>
      expect(
        within(screen.getByTestId("plugin-card-official:feishu-mcp")).getByRole("switch"),
      ).toBeTruthy(),
    );
  });

  it("Slack 未配置渠道凭据：409 → 就地弹出 Bot Token 输入框，提交后带 credentials 安装成功（2026-11-15）", async () => {
    let slackInstalled = false;
    fetchWithWorkspaceMock.mockImplementation(
      async (input: unknown, init?: { method?: string; body?: string }) => {
        const url = String(input);
        if (url === "/api/plugins/official/slack-mcp/install") {
          if (init?.method === "POST") {
            const body = init.body
              ? (JSON.parse(init.body) as { credentials?: { botToken?: string } })
              : {};
            if (!body.credentials?.botToken) {
              return jsonResponse(
                {
                  success: false,
                  error: "工作区尚未配置该渠道凭据：请在安装弹窗填写 Slack Bot Token（xoxb-…）",
                },
                409,
              );
            }
            slackInstalled = true;
            return jsonResponse({ success: true, data: { installed: true } });
          }
          return jsonResponse({ success: true, data: { installed: slackInstalled } });
        }
        if (url.startsWith("/api/plugins/official/")) {
          return jsonResponse({ success: true, data: { installed: false } });
        }
        if (url === "/api/plugins/external") {
          return jsonResponse({ success: true, data: { plugins: [NOTION] } });
        }
        if (url === "/api/plugins/clawhub") {
          return jsonResponse({ success: true, data: { skills: [], degraded: false } });
        }
        if (url === "/api/plugins/dev-marketplace") {
          return jsonResponse({ success: true, data: { plugins: [] } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      },
    );

    render(<PluginsPage />);

    const card = await screen.findByTestId("plugin-card-official:slack-mcp");
    fireEvent.click(within(card).getByRole("button", { name: "安装" }));

    // 409 → 弹出 Bot Token 输入框（不再只显示错误提示）
    const modal = await screen.findByTestId("slack-token-modal");
    fireEvent.change(within(modal).getByPlaceholderText("xoxb-..."), {
      target: { value: "xoxb-test-token" },
    });
    fireEvent.click(within(modal).getByRole("button", { name: "安装" }));

    await waitFor(() =>
      expect(fetchWithWorkspaceMock).toHaveBeenCalledWith(
        "/api/plugins/official/slack-mcp/install",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ action: "install", credentials: { botToken: "xoxb-test-token" } }),
        }),
      ),
    );
    await waitFor(() =>
      expect(
        within(screen.getByTestId("plugin-card-official:slack-mcp")).getByRole("switch"),
      ).toBeTruthy(),
    );
    expect(screen.queryByTestId("slack-token-modal")).toBeNull();
  });
});
