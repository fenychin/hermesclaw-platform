import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProjectTabs } from "@/app/(workspace)/projects/[id]/_components/project-tabs";

const pushMock = vi.fn();
const replaceMock = vi.fn();

let searchParamsString = "";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: pushMock,
    replace: replaceMock,
  }),
  useSearchParams: () => new URLSearchParams(searchParamsString),
  useParams: () => ({ id: "proj-123" }),
}));

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0 },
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

describe("ProjectTabs", () => {
  beforeEach(() => {
    searchParamsString = "";
    pushMock.mockClear();
    replaceMock.mockClear();

    global.fetch = vi.fn((url: string) => {
      if (url.startsWith("/api/tasks?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { tasks: [] } }),
        });
      }
      if (url === "/api/conversations") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { conversations: [] } }),
        });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
  });

  it("默认进入聊天 Tab", () => {
    render(<ProjectTabs />, { wrapper: Wrapper });

    expect(screen.getByRole("tab", { name: /聊天/ })).toHaveAttribute(
      "data-active",
    );
  });

  it("URL ?tab=tasks 时默认激活任务 Tab", () => {
    searchParamsString = "tab=tasks";
    render(<ProjectTabs />, { wrapper: Wrapper });

    expect(screen.getByRole("tab", { name: /任务/ })).toHaveAttribute(
      "data-active",
    );
  });

  it("切换到任务 Tab 时更新 URL 为 ?tab=tasks", async () => {
    render(<ProjectTabs />, { wrapper: Wrapper });

    fireEvent.click(screen.getByRole("tab", { name: /任务/ }));

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith(
        "/projects/proj-123?tab=tasks",
        { scroll: false },
      );
    });
  });

  it("从任务 Tab 切回聊天时移除 tab 参数", async () => {
    searchParamsString = "tab=tasks";
    render(<ProjectTabs />, { wrapper: Wrapper });

    fireEvent.click(screen.getByRole("tab", { name: /聊天/ }));

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith("/projects/proj-123?", {
        scroll: false,
      });
    });
  });
});
