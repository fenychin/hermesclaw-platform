/**
 * notifyTaskResult 工作区渠道联动测试（v3.00.27 WhatsApp 投递闭环修复）
 *
 * 闭环缺口：自动化页「通知渠道」条是工作区级连接（弹窗承诺"任务结果将推送到你的
 * 账号"），但分发此前只看每个 schedule 自己的 notifyChannels（模板默认 ["email"]，
 * 连接动作不回写存量任务）→ 连接了 WhatsApp/飞书后存量任务永远不分发。
 * 修复语义：显式通道 ∪ 工作区已连接渠道；schedule 显式 [] 视为完全禁用。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  dispatchToChannels: vi.fn(),
  createDispatcher: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspaceSettings: {
      findUnique: vi.fn().mockResolvedValue(null),
      upsert: vi.fn().mockResolvedValue({}),
    },
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/server/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/server/llm-provider", () => ({ callDeepSeekText: vi.fn() }));
vi.mock("@orrix/agent-os/adapter", () => ({
  searchWeb: vi.fn(),
  isTavilyAvailable: vi.fn().mockReturnValue(false),
}));
vi.mock("@/lib/server/search/multi-search-engine", () => ({
  multiSearch: vi.fn(),
  formatMultiSearchResult: vi.fn(),
}));
vi.mock("@/lib/server/connectors/github-connector", () => ({
  searchDuckDuckGo: vi.fn(),
}));
vi.mock("@/lib/env", () => ({
  env: { researchServiceUrl: "http://localhost:8100", researchServiceTimeoutMs: 1000 },
}));

// 只替换 createWebhookAlarmDispatcher 以捕获分发通道列表；parseNotifyChannels 保持真实实现
vi.mock("@/lib/server/webhook-alarm-dispatcher", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/server/webhook-alarm-dispatcher")>();
  return {
    ...actual,
    createWebhookAlarmDispatcher: mocks.createDispatcher,
  };
});

import { notifyTaskResult } from "../user-cron-runner";
import { saveOpenClaw } from "@/lib/server/notification-channels/store";

const WORKSPACE_ID = "ws-notify-union-test";

describe("notifyTaskResult — 显式通道 ∪ 工作区已连接渠道（v3.00.27 闭环）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dispatchToChannels.mockResolvedValue([
      { channel: "email", delivered: true },
      { channel: "openclaw", delivered: true },
    ]);
    mocks.createDispatcher.mockReturnValue({
      dispatchToChannels: mocks.dispatchToChannels,
      dispatch: vi.fn(),
      dispatchToWebhook: vi.fn(),
    });
  });

  it("[长期红线] 工作区已连接 openclaw 时，即使 schedule 只显式选了 email 也并入分发", async () => {
    // 模拟用户在自动化页连接了 WhatsApp（openclaw 绑定）——存量任务 notifyChannels=["email"]
    saveOpenClaw(WORKSPACE_ID, "whatsapp", "+8618578793222");

    await notifyTaskResult({
      workspaceId: WORKSPACE_ID,
      taskName: "每日新闻简报",
      status: "success",
      output: "……",
      scheduleId: "sch-1",
      executionId: "exec-1",
      notifyChannels: ["email"],
    });

    expect(mocks.dispatchToChannels).toHaveBeenCalledTimes(1);
    const [, channels] = mocks.dispatchToChannels.mock.calls[0];
    expect(channels).toContain("email");
    expect(channels).toContain("openclaw");
  });

  it("工作区无已连接渠道时保持显式通道", async () => {
    await notifyTaskResult({
      workspaceId: "ws-notify-union-fresh",
      taskName: "t",
      status: "success",
      output: "o",
      scheduleId: "sch-2",
      executionId: "exec-2",
      notifyChannels: ["email"],
    });

    const [, channels] = mocks.dispatchToChannels.mock.calls[0];
    expect(channels).toEqual(["email"]);
  });

  it("显式 []（用户完全禁用通知）→ 尊重不分发", async () => {
    await notifyTaskResult({
      workspaceId: WORKSPACE_ID,
      taskName: "t",
      status: "success",
      output: "o",
      scheduleId: "sch-3",
      executionId: "exec-3",
      notifyChannels: [],
    });

    expect(mocks.dispatchToChannels).not.toHaveBeenCalled();
  });

  it("notifyChannels 缺省（旧数据 null）→ 默认 email 并入已连接渠道", async () => {
    await notifyTaskResult({
      workspaceId: WORKSPACE_ID,
      taskName: "t",
      status: "failed",
      errorMessage: "boom",
      scheduleId: "sch-4",
      executionId: "exec-4",
      notifyChannels: null,
    });

    const [, channels] = mocks.dispatchToChannels.mock.calls[0];
    expect(channels).toContain("email");
    expect(channels).toContain("openclaw");
  });
});
