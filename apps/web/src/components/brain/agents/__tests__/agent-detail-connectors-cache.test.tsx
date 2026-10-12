// @vitest-environment jsdom
/**
 * 回归测试：/brain/agents/[id] 详情页整页崩溃（生产 2026-09-10 事故）
 *
 * 事故现象（生产 os.acadai.cn，agent-004/006/008/010 详情页）：
 *   打开即整页渲染 app/error.tsx「出现了一点问题」，客户端错误上报（/api/error-report）：
 *   TypeError: H?.find is not a function
 *     at AgentDetailClient 连接器面板 allConnectors?.find(...)
 *
 * 根因：`["brain-connectors"]` 这个 React Query key 被三个页面共用，但写入缓存的
 *   **形状不同**（React Query 只按 key 共享缓存，不校验形状，谁先写入谁定形状）：
 *     - /brain/connectors 页面：queryFn 直接 return getBrainConnectors() → 信封对象
 *       { connectors, grouped, totalCount }
 *     - 知识库上传视图：queryFn 直接 return getConnectors()（另一个端点）→ 信封对象
 *     - 本页：queryFn 归一化成裸数组
 *   于是「先访问过连接器页，再进任意智能体详情页」时，本页首帧把对象当数组用：
 *   `obj?.find` 不像 `undefined?.find` 那样被可选链短路，直接抛
 *   "?.find is not a function" → 错误边界接管 → 整页报错。
 *
 * 结论：与蓝绿发布版本无关（蓝/绿镜像该页面 chunk 字节完全一致，md5 相同），
 *   仅取决于同一浏览器会话里「哪个页面先写了这个缓存 key」。
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Agent } from "@/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    prefetch: vi.fn(),
    refresh: vi.fn(),
  }),
  useParams: () => ({ id: "default:agent-006" }),
  usePathname: () => "/brain/agents/default:agent-006",
  useSearchParams: () => new URLSearchParams(),
}));

import { AgentDetailClient } from "../AgentDetailClient";

const CONNECTOR = {
  id: "conn-real-email-smtp",
  name: "企业邮箱",
  iconEmoji: "📧",
  category: "email",
  status: "connected",
};

const AGENT = {
  id: "default:agent-006",
  name: "获客智能体",
  role: "acquisition",
  description: "测试用智能体",
  status: "active",
  source: "builtin",
  category: [],
  bindSkills: [],
  bindConnectors: [CONNECTOR.id], // 有绑定连接器才会渲染出问题的分支
  memoryPermission: "read",
  harnessVersion: "1.0",
  automationLevel: "L2",
  canDo: [],
  cannotDo: [],
  stats: { todayTasks: 0, successRate: 0, avgDuration: "0s" },
  lastActive: new Date().toISOString(),
  createdAt: new Date().toISOString(),
} as unknown as Agent;

const ENVELOPE = {
  connectors: [CONNECTOR],
  grouped: { email: [CONNECTOR] },
  totalCount: 1,
};

/** 捕获渲染期抛出的错误，等价于生产的 app/error.tsx 错误边界 */
class ErrorBoundary extends React.Component<
  { onError: (e: Error) => void; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? <div data-testid="crashed" /> : this.props.children;
  }
}

/** @param seed 预先写入缓存的内容，模拟「别的页面先写了这个 key」 */
function renderAgentDetail(seed?: { key: unknown[]; data: unknown }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  if (seed) queryClient.setQueryData(seed.key, seed.data);

  const errors: Error[] = [];
  render(
    <ErrorBoundary onError={(e) => errors.push(e)}>
      <QueryClientProvider client={queryClient}>
        <AgentDetailClient initialAgent={AGENT} />
      </QueryClientProvider>
    </ErrorBoundary>,
  );
  return errors;
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const payload = url.includes("/api/brain/connectors")
        ? { success: true, data: ENVELOPE }
        : { success: true, data: {} };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AgentDetailClient · 连接器缓存形状韧性", () => {
  it("无缓存（正常首访）：拉取自身数据并渲染绑定连接器", async () => {
    const errors = renderAgentDetail();
    expect(errors.map((e) => e.message)).toEqual([]);
    fireEvent.click(screen.getByRole("tab", { name: /连接器/ }));
    expect(await screen.findByText(/已绑定连接器/)).toBeTruthy();
    expect(await screen.findByText("企业邮箱")).toBeTruthy();
  });

  it("事故场景：别名 key [\"brain-connectors\"] 被写成信封对象时不得崩溃", async () => {
    const errors = renderAgentDetail({ key: ["brain-connectors"], data: ENVELOPE });
    expect(errors.map((e) => e.message)).toEqual([]);
    expect(screen.queryByTestId("crashed")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /连接器/ }));
    expect(await screen.findByText(/已绑定连接器/)).toBeTruthy();
    // 页面自己取数，绑定关系应解析出连接器名称，而不是退化成裸 ID
    expect(await screen.findByText("企业邮箱")).toBeTruthy();
  });

  it("兜底：本页自己的 key 若被写成信封对象也不得崩溃（渲染期做数组校验）", async () => {
    const errors = renderAgentDetail({
      key: ["brain-connectors", "agent-detail"],
      data: ENVELOPE,
    });
    expect(errors.map((e) => e.message)).toEqual([]);
    expect(screen.queryByTestId("crashed")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /连接器/ }));
    expect(await screen.findByText(/已绑定连接器/)).toBeTruthy();
  });
});

describe("AgentDetailClient · 审批→绑定即时反馈（生产 2026-10-12 验收反馈）", () => {
  it("[长期红线] 即使 [\"agent\"] 缓存仍新鲜，挂载本页也必须强制重校验（refetchOnMount: always）", async () => {
    // 场景：用户在 /approvals 批准连接器绑定提案（服务端已同步落盘）后返回详情页。
    // 缓存里还是审批前的旧数据（bindConnectors: []），且在 staleTime 窗口内「新鲜」；
    // 修复前：staleTime 内不 refetch → 旧绑定一直展示，须手动刷新两次才可见。
    const staleAgent = { ...AGENT, bindConnectors: [] };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    queryClient.setQueryData(["agent", AGENT.id], staleAgent);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const payload = url.includes(`/api/brain/agents/${AGENT.id}`)
        ? { success: true, data: { agent: AGENT } } // 服务端最新：已应用新绑定
        : url.includes("/api/brain/connectors")
          ? { success: true, data: ENVELOPE }
          : { success: true, data: {} };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const errors: Error[] = [];
    render(
      <ErrorBoundary onError={(e) => errors.push(e)}>
        <QueryClientProvider client={queryClient}>
          <AgentDetailClient initialAgent={staleAgent} />
        </QueryClientProvider>
      </ErrorBoundary>,
    );

    fireEvent.click(screen.getByRole("tab", { name: /连接器/ }));
    // 重校验完成后，审批通过的新绑定立即出现（无需手动刷新）
    expect(await screen.findByText("企业邮箱")).toBeTruthy();
    // 且挂载时确实发起了对 agent 端点的重校验（即使缓存未过期）
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(`/api/brain/agents/${AGENT.id}`),
    );
    expect(errors.map((e) => e.message)).toEqual([]);
  });
});
