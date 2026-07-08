// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TodoPanel } from "../todo-panel";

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

vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props}>{children}</a>
  ),
}));

describe("TodoPanel", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  function mockFetchWithData() {
    global.fetch = vi.fn((url: string) => {
      if (url.startsWith("/api/approvals")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: {
              checkpoints: [
                {
                  id: "acp-1",
                  checkpointId: "acp-1",
                  actionSummary: "发送营销邮件",
                  riskLevel: "high",
                  remainingMs: 3_600_000,
                },
              ],
              total: 1,
            },
          }),
        } as Response);
      }
      if (url.startsWith("/api/workflow-runs")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: [
              {
                id: "run-1",
                runId: "run-001",
                status: "running",
                createdAt: new Date().toISOString(),
              },
              {
                id: "run-2",
                runId: "run-002",
                status: "completed",
                createdAt: new Date().toISOString(),
              },
            ],
          }),
        } as Response);
      }
      if (url.startsWith("/api/schedules")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: [
              {
                id: "sch-1",
                name: "日报",
                cronExpression: "0 9 * * *",
                enabled: true,
                nextRunAt: new Date(Date.now() + 86_400_000).toISOString(),
              },
            ],
          }),
        } as Response);
      }
      return Promise.resolve({ ok: false, status: 404 } as Response);
    });
  }

  it("默认展开并渲染三类待办", async () => {
    mockFetchWithData();
    render(<TodoPanel />, { wrapper: Wrapper });

    await waitFor(() => {
      expect(screen.getByText("发送营销邮件")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText("run-001")).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByText("日报")).toBeInTheDocument();
    });

    // 已完成的运行不应出现在运行中/失败分组
    expect(screen.queryByText("run-002")).not.toBeInTheDocument();
  });

  it("点击 toggle 可折叠并持久化到 localStorage", async () => {
    mockFetchWithData();
    render(<TodoPanel />, { wrapper: Wrapper });

    await waitFor(() => {
      expect(screen.getByText("发送营销邮件")).toBeInTheDocument();
    });

    const toggle = screen.getByRole("button", { name: /待办事项/i });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(screen.queryByText("发送营销邮件")).not.toBeInTheDocument();
    });

    expect(localStorage.getItem("hermesclaw:dashboard:todoExpanded")).toBe("false");
  });

  it("读取 localStorage 中的折叠偏好", async () => {
    localStorage.setItem("hermesclaw:dashboard:todoExpanded", "false");
    mockFetchWithData();
    render(<TodoPanel />, { wrapper: Wrapper });

    // 折叠态不应渲染展开内容，但仍应显示标题与计数
    await waitFor(() => {
      expect(screen.getByText("3 项待处理")).toBeInTheDocument();
    });
    expect(screen.queryByText("发送营销邮件")).not.toBeInTheDocument();
  });

  it("无待办时展示空状态", async () => {
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({ success: true, data: { checkpoints: [], total: 0 } }),
      } as Response),
    );
    render(<TodoPanel />, { wrapper: Wrapper });

    await waitFor(() => {
      expect(
        screen.getByText(
          "当前没有需要关注的高危审批、运行中任务或即将执行的定时任务。",
        ),
      ).toBeInTheDocument();
    });
  });
});
