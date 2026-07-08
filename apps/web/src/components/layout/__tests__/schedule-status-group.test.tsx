import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ScheduleStatusGroup } from "@/components/layout/schedule-status-group";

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

describe("ScheduleStatusGroup", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("折叠态仅渲染图标", () => {
    render(<ScheduleStatusGroup href="/foreign-trade/schedules" collapsed />, {
      wrapper: Wrapper,
    });

    const link = screen.getByTitle("定时任务");
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute("href", "/foreign-trade/schedules");
    expect(screen.queryByText("定时任务")).not.toBeInTheDocument();
  });

  it("加载中显示加载文案", () => {
    render(<ScheduleStatusGroup href="/foreign-trade/schedules" />, {
      wrapper: Wrapper,
    });

    expect(screen.getByText("定时任务")).toBeInTheDocument();
    expect(screen.getByText("加载中…")).toBeInTheDocument();
  });

  it("无定时任务显示空状态", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [] }),
    });

    render(<ScheduleStatusGroup href="/foreign-trade/schedules" />, {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(screen.getByText("暂无定时任务")).toBeInTheDocument();
    });
  });

  it("展示任务数量与下次执行时间", async () => {
    const nextRun = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { id: "s1", name: "任务 A", cronExpression: "0 9 * * *", enabled: true, nextRunAt: nextRun },
          { id: "s2", name: "任务 B", cronExpression: "0 10 * * *", enabled: false, nextRunAt: null },
        ],
      }),
    });

    render(<ScheduleStatusGroup href="/foreign-trade/schedules" />, {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(screen.getByText("1/2")).toBeInTheDocument();
    });
    expect(screen.getByText(/下次：/)).toBeInTheDocument();
  });

  it("API 失败显示错误状态", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    });

    render(<ScheduleStatusGroup href="/foreign-trade/schedules" />, {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(screen.getByText("状态获取失败")).toBeInTheDocument();
    });
  });
});
