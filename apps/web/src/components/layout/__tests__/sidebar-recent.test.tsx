import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import zhCN from "../../../../messages/zh-CN.json";
import { SidebarRecent } from "@/components/layout/sidebar-recent";

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 0,
      },
    },
  });
}

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <NextIntlClientProvider locale="zh-CN" messages={zhCN}>
        {children}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

vi.mock("next/navigation", () => ({
  usePathname: () => "/recent",
}));

vi.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

// ============================================================
// v0.2 — mock 响应辅助函数
// apiFetch 使用 res.text() + res.headers.get("content-type") 而非 res.json()
// 因此 mock 必须提供完整的 Response-like 对象，否则会走入"非 JSON 响应"错误路径
// ============================================================
function mockJsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: {
      get: (name: string) =>
        name.toLowerCase() === "content-type" ? "application/json" : null,
    },
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

describe("SidebarRecent", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("折叠态仅渲染最近图标", () => {
    render(<SidebarRecent collapsed isActive={false} />, {
      wrapper: Wrapper,
    });

    expect(screen.getByTitle("最近")).toBeInTheDocument();
    // v0.2 — 定时任务已迁移至 /recent 完整页，侧栏不再渲染
    expect(screen.queryByText("定时任务")).not.toBeInTheDocument();
  });

  it("展开态渲染最近记录与查看全部链接", async () => {
    global.fetch = vi.fn((url: string) => {
      if (url.startsWith("/api/recent")) {
        return Promise.resolve(
          mockJsonResponse({
            success: true,
            data: {
              records: [
                {
                  id: "r1",
                  type: "conversation",
                  title: "测试对话",
                  href: "/workspace/chat?load=r1",
                  timestamp: new Date().toISOString(),
                  action: "conversation.message",
                  traceId: "trace-1",
                  targetId: "conv-1",
                },
              ],
            },
          }),
        );
      }
      return Promise.resolve(mockJsonResponse({ data: [] }, 200));
    });

    render(<SidebarRecent collapsed={false} isActive />, {
      wrapper: Wrapper,
    });

    // v0.2 — 定时任务已迁移至 /recent，侧栏不再渲染该分组
    // 最近记录应出现
    await waitFor(() => {
      expect(screen.getByText("测试对话")).toBeInTheDocument();
    });

    // 查看全部链接（v0.2 文案含箭头）
    expect(screen.getByText(/查看全部/)).toBeInTheDocument();
  });

  // ============================================================
  // v0.2 — 新增测试：搜索按钮 + 30 条截断 + 空态
  // ============================================================

  it("v0.2: 展开态应渲染搜索按钮（放大镜图标，跳转 /recent）", async () => {
    global.fetch = vi.fn((url: string) => {
      if (url.startsWith("/api/recent")) {
        return Promise.resolve(
          mockJsonResponse({ success: true, data: { records: [] } }),
        );
      }
      return Promise.resolve(mockJsonResponse({ data: [] }, 200));
    });

    render(<SidebarRecent collapsed={false} isActive />, {
      wrapper: Wrapper,
    });

    // 搜索按钮应渲染（title 与 aria-label 均匹配"搜索历史对话"）
    const searchButton = await screen.findByLabelText("搜索历史对话");
    expect(searchButton).toBeInTheDocument();
    // 链接 href 应为 /recent
    expect(searchButton.closest("a")).toHaveAttribute("href", "/recent");
  });

  it("v0.2: 展开态最多显示 30 条记录（MAX_EXPANDED_COUNT=30）", async () => {
    // 构造 35 条 conversation 记录（超过 30 条上限）
    const records = Array.from({ length: 35 }, (_, i) => ({
      id: `r${i}`,
      type: "conversation",
      title: `测试对话 ${i + 1}`,
      href: `/workspace/chat?load=r${i}`,
      timestamp: new Date(Date.now() - i * 60000).toISOString(),
      action: "conversation.message",
      traceId: `trace-${i}`,
      targetId: `conv-${i}`,
    }));

    global.fetch = vi.fn((url: string) => {
      if (url.startsWith("/api/recent")) {
        return Promise.resolve(
          mockJsonResponse({ success: true, data: { records } }),
        );
      }
      return Promise.resolve(mockJsonResponse({ data: [] }, 200));
    });

    render(<SidebarRecent collapsed={false} isActive />, {
      wrapper: Wrapper,
    });

    // 等待数据加载完成（"加载中…"消失）
    await waitFor(() => {
      expect(screen.getByText("测试对话 1")).toBeInTheDocument();
    });

    // 默认折叠态仅显示 20 条，需点击"最近"按钮展开才能看到 30 条
    // "最近"按钮的 toggle 控制展开/收起状态
    const recentButton = screen.getByText("最近").closest("button");
    expect(recentButton).not.toBeNull();
    fireEvent.click(recentButton!);

    // 展开后应仅渲染前 30 条（conversation 1-30），第 31-35 条不应出现
    await waitFor(() => {
      expect(screen.getByText("测试对话 30")).toBeInTheDocument();
    });
    expect(screen.queryByText("测试对话 31")).not.toBeInTheDocument();
    expect(screen.queryByText("测试对话 35")).not.toBeInTheDocument();
  });

  it("v0.2: 无记录时应渲染空态提示", async () => {
    global.fetch = vi.fn((url: string) => {
      if (url.startsWith("/api/recent")) {
        return Promise.resolve(
          mockJsonResponse({ success: true, data: { records: [] } }),
        );
      }
      return Promise.resolve(mockJsonResponse({ data: [] }, 200));
    });

    render(<SidebarRecent collapsed={false} isActive />, {
      wrapper: Wrapper,
    });

    // 默认 activeChips = ["conversation", "project"]（size=2）
    // 组件逻辑：activeChips.size === 0 ? "暂无可显示的记录" : "无匹配记录"
    // 因此默认应渲染"无匹配记录"
    await waitFor(() => {
      expect(screen.getByText("无匹配记录")).toBeInTheDocument();
    });
  });
});
