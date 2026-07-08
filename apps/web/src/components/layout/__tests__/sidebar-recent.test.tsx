import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
      {children}
    </QueryClientProvider>
  );
}

vi.mock("next/navigation", () => ({
  usePathname: () => "/recent",
}));

describe("SidebarRecent", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("折叠态仅渲染最近图标", () => {
    render(<SidebarRecent collapsed isActive={false} />, {
      wrapper: Wrapper,
    });

    expect(screen.getByTitle("最近")).toBeInTheDocument();
    expect(screen.queryByText("定时任务")).not.toBeInTheDocument();
  });

  it("展开态渲染定时任务分组与最近记录", async () => {
    global.fetch = vi.fn((url: string) => {
      if (url === "/api/recent?type=all") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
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
        });
      }
      if (url === "/api/schedules") {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: [
              { id: "s1", name: "日报", cronExpression: "0 9 * * *", enabled: true, nextRunAt: null },
            ],
          }),
        });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });

    render(<SidebarRecent collapsed={false} isActive />, {
      wrapper: Wrapper,
    });

    // 定时任务分组应出现
    await waitFor(() => {
      expect(screen.getByText("定时任务")).toBeInTheDocument();
    });

    // 最近记录应出现
    await waitFor(() => {
      expect(screen.getByText("测试对话")).toBeInTheDocument();
    });

    // 查看全部链接
    expect(screen.getByText("查看全部")).toBeInTheDocument();
  });
});
