import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProjectTabs } from "@/app/(workspace)/projects/[id]/_components/project-tabs";

// R-04 修复说明：
// project-tabs.tsx 中的 Tab 切换器使用普通 <button> 元素（无 role="tab" 属性），
// 因此测试不能用 getByRole("tab", ...)。改用 getByText 定位 Tab 文本。
// 这是对历史技术债的修复（仅改测试，不动实现）。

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

// 2026-10-15 项目多用户协作：ProjectChat 内使用 useSession 获取当前用户 ID（多发送者渲染）
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { id: "test-user-id" } }, status: "authenticated" }),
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
      // 2026-10-15 项目多用户协作：成员条 / 讨论条数据源
      if (url === "/api/projects/proj-123/members") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { items: [], viewerRole: "OWNER" } }),
        });
      }
      if (url === "/api/projects/proj-123/discussions") {
        return Promise.resolve({
          ok: true,
          json: async () => ({ data: { session: null, messages: [] } }),
        });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
  });

  it("默认进入聊天 Tab", () => {
    render(<ProjectTabs />, { wrapper: Wrapper });

    // 实现使用 <button> + border-primary 标识激活态，无 data-active 属性
    // 改为断言"聊天"按钮存在且激活态 className 包含 border-primary
    const chatBtn = screen.getByText("聊天").closest("button");
    expect(chatBtn).toBeTruthy();
    expect(chatBtn?.className).toMatch(/border-primary/);
  });

  it("URL ?tab=tasks 时默认激活任务 Tab", () => {
    searchParamsString = "tab=tasks";
    render(<ProjectTabs />, { wrapper: Wrapper });

    const tasksBtn = screen.getByText("任务").closest("button");
    expect(tasksBtn).toBeTruthy();
    expect(tasksBtn?.className).toMatch(/border-primary/);
  });

  it("切换到任务 Tab 时更新 URL 为 ?tab=tasks", async () => {
    render(<ProjectTabs />, { wrapper: Wrapper });

    fireEvent.click(screen.getByText("任务"));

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

    fireEvent.click(screen.getByText("聊天"));

    await waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith("/projects/proj-123?", {
        scroll: false,
      });
    });
  });
});
