// @vitest-environment jsdom
/**
 * 对话框「+」菜单与智慧大脑数据一致性回归（2026-11-12）
 *
 * 根因背景：对话框下拉菜单与【智慧大脑】的连接器/插件列表接入不同数据视图：
 *  1. 连接器子菜单裸 fetch 不带 x-workspace-id（服务端回退 findFirst，多工作空间
 *     用户解析到别的区）→ 必须走 fetchWithWorkspace（同 2026-11-03 插件菜单修复）
 *  2. 连接器子菜单硬过滤 status==="connected"（种子连接器默认 available，首启后
 *     菜单恒为空，与大脑页 13 张卡对不上）→ 全量展示 + 未连接置灰
 *  3. 官方办公应用插件（MCP，capabilityType=mcp）只写 CapabilityRegistry 不落
 *     Skill 表，而插件子菜单数据源 /api/plugins/external 曾只查 Skill 表 →
 *     装好的官方插件菜单里永远不可见。现由 API 合并 official: 条目（skillId=null），
 *     菜单展示「对话自动可用」且点击不产生挂载勾选。
 *
 * 红线（禁止弱化断言）：
 *  - /api/connectors 必须经 fetchWithWorkspace（带 x-workspace-id）
 *  - available 连接器必须出现在菜单中（带「未激活」标签）
 *  - available 连接器点击不得产生勾选（onToggleConnector 不被调用）
 *  - skillId=null 的已安装插件必须出现在菜单中（「对话自动可用」）
 *  - skillId=null 插件点击不得写入 selectedPluginIds（onTogglePlugin 不被调用）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react";
import React, { createRef } from "react";

import { AddMenuDropdown } from "../add-menu-popover";

// ── mock：next/navigation ──
const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, prefetch: vi.fn(), replace: vi.fn() }),
}));

// ── mock：sonner toast ──
const toastInfoMock = vi.fn();
vi.mock("sonner", () => ({
  toast: { info: (...args: unknown[]) => toastInfoMock(...args) },
}));

// ── mock：fetchWithWorkspace（按 URL 分发假响应） ──
const connectorsFixture = [
  {
    id: "conn-1",
    name: "邮件连接器",
    iconEmoji: "📧",
    status: "connected",
  },
  {
    id: "conn-2",
    name: "Zoho CRM",
    iconEmoji: "🧿",
    status: "available",
  },
];
const pluginsFixture = [
  {
    id: "ppt-monogpt",
    name: "PPT 插件",
    description: "PPT 生成",
    icon: "📊",
    installed: true,
    skillId: "skill-ppt-1",
    trust: { trust: "trusted", curated: true, label: "精选", hint: "" },
  },
  {
    id: "official:mcp:orrix-feishu",
    name: "飞书官方办公应用（MCP）",
    description: "会话/消息/云文档/任务读写",
    icon: "🛰️",
    installed: true,
    skillId: null,
    trust: {
      trust: "trusted",
      curated: true,
      label: "官方办公应用",
      hint: "官方 MCP 插件：工具在对话中自动可用，无需勾选挂载。",
    },
  },
];

const fetchWithWorkspaceMock = vi.fn(async (input: string) => {
  const url = String(input);
  if (url.includes("/api/connectors")) {
    return {
      ok: true,
      json: async () => ({ success: true, data: { connectors: connectorsFixture } }),
    };
  }
  if (url.includes("/api/plugins/external")) {
    return {
      ok: true,
      json: async () => ({ success: true, data: { plugins: pluginsFixture } }),
    };
  }
  // 技能 / 浏览器画像子菜单未展开则不应被调用；兜底空数据
  return { ok: true, json: async () => ({ success: true, data: {} }) };
});

vi.mock("@/lib/api-client", () => ({
  fetchWithWorkspace: (...args: unknown[]) => fetchWithWorkspaceMock(args[0] as string),
}));

function renderMenu(overrides: Partial<Parameters<typeof AddMenuDropdown>[0]> = {}) {
  const anchorRef = createRef<HTMLElement>();
  const props: Parameters<typeof AddMenuDropdown>[0] = {
    anchorRef,
    onPickFile: vi.fn(),
    onClose: vi.fn(),
    selectedConnectorIds: [],
    onToggleConnector: vi.fn(),
    selectedPluginIds: [],
    onTogglePlugin: vi.fn(),
    selectedSkillIds: [],
    onToggleSkill: vi.fn(),
    onOpenLiveBrowser: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<AddMenuDropdown {...props} />) };
}

beforeEach(() => {
  vi.clearAllMocks();
  // 全局 fetch 若被调用即失败信号（所有子菜单必须走 fetchWithWorkspace）
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    throw new Error(`裸 fetch 被调用: ${String(input)}（必须使用 fetchWithWorkspace）`);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("[长期红线] 对话框 + 菜单与智慧大脑数据一致性", () => {
  it("连接器列表必须经 fetchWithWorkspace 请求（带 workspace 头）", async () => {
    const { props } = renderMenu();
    fireEvent.click(screen.getByTestId("add-menu-connectors"));
    await waitFor(() => {
      expect(screen.getByText("邮件连接器")).toBeTruthy();
    });
    expect(fetchWithWorkspaceMock).toHaveBeenCalledWith("/api/connectors");
    expect(props.onToggleConnector).not.toHaveBeenCalled();
  });

  it("未激活（available）连接器必须展示（带未激活标签），不得被硬过滤", async () => {
    renderMenu();
    fireEvent.click(screen.getByTestId("add-menu-connectors"));
    await waitFor(() => {
      expect(screen.getByText("Zoho CRM")).toBeTruthy();
    });
    expect(screen.getByText("未激活")).toBeTruthy();
    // 已连接行保持可勾选语义（menuitemcheckbox），未连接行为 aria-disabled 展示行
    const connectedRow = screen.getByTestId("add-menu-connector-conn-1");
    expect(connectedRow.getAttribute("role")).toBe("menuitemcheckbox");
    expect(screen.getByTestId("add-menu-connector-conn-2").getAttribute("aria-disabled")).toBe("true");
  });

  it("点击未激活连接器不得产生勾选，引导跳转管理页", async () => {
    const { props } = renderMenu();
    fireEvent.click(screen.getByTestId("add-menu-connectors"));
    await waitFor(() => {
      expect(screen.getByText("Zoho CRM")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("add-menu-connector-conn-2"));
    expect(props.onToggleConnector).not.toHaveBeenCalled();
    // 引导去 /brain/connectors 管理激活
    expect(pushMock).toHaveBeenCalledWith("/brain/connectors");
  });

  it("已连接连接器点击正常勾选", async () => {
    const { props } = renderMenu();
    fireEvent.click(screen.getByTestId("add-menu-connectors"));
    await waitFor(() => {
      expect(screen.getByText("邮件连接器")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("add-menu-connector-conn-1"));
    expect(props.onToggleConnector).toHaveBeenCalledWith("conn-1");
  });

  it("skillId=null 的官方 MCP 插件必须展示（对话自动可用），不得消失", async () => {
    renderMenu();
    fireEvent.click(screen.getByTestId("add-menu-plugins"));
    await waitFor(() => {
      expect(screen.getByText("飞书官方办公应用（MCP）")).toBeTruthy();
    });
    expect(screen.getByText("对话自动可用")).toBeTruthy();
  });

  it("点击官方 MCP 插件不得写入挂载列表（仅提示自动可用）", async () => {
    const { props } = renderMenu();
    fireEvent.click(screen.getByTestId("add-menu-plugins"));
    await waitFor(() => {
      expect(screen.getByText("飞书官方办公应用（MCP）")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("add-menu-plugin-official:mcp:orrix-feishu"));
    expect(props.onTogglePlugin).not.toHaveBeenCalled();
    expect(toastInfoMock).toHaveBeenCalled();
  });

  it("可挂载插件（有 skillId）点击正常勾选", async () => {
    const { props } = renderMenu();
    fireEvent.click(screen.getByTestId("add-menu-plugins"));
    await waitFor(() => {
      expect(screen.getByText("PPT 插件")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("add-menu-plugin-ppt-monogpt"));
    expect(props.onTogglePlugin).toHaveBeenCalledWith("skill-ppt-1");
  });
});
