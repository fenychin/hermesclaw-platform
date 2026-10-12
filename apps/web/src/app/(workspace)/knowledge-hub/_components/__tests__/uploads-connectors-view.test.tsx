/**
 * UploadsConnectorsView 测试（KB-2 补全 · 2026-08-21 重构）
 *
 * 覆盖：文本资产上传表单渲染、连接器选择式注册（对接智慧大脑数据链）与手动登记、
 * 上传/注册/同步按钮交互（mock apiClient）。
 *
 * 变更说明：表单已统一为设计系统 Input/Textarea/Select（修复深色主题白底白字）；
 * 连接器改为"选择式连接器为主"，下拉展示智慧大脑已注册连接器名称。
 */
// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UploadsConnectorsView } from "../uploads-connectors-view";

const getConnectors = vi.fn();
const uploadKnowledgeAsset = vi.fn();

vi.mock("@/lib/api-client", () => ({
  apiClient: {
    createKnowledgeAsset: vi.fn(() => Promise.resolve({ assetId: "a-1", assetVersionId: "av-1", status: "parsed" })),
    uploadKnowledgeAsset: (...args: unknown[]) => uploadKnowledgeAsset(...args),
    createKnowledgeConnector: vi.fn(() => Promise.resolve({ binding: { connectorId: "conn-1" } })),
    syncKnowledgeConnector: vi.fn(() =>
      Promise.resolve({ assetVersionIds: ["av-1"], eventIds: [], receiptIds: [], failureReason: null }),
    ),
    getConnectors: () => getConnectors(),
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { apiClient } from "@/lib/api-client";

function Wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  // 默认无智慧大脑连接器 -> 展示"手动登记"路径。
  getConnectors.mockResolvedValue({ connectors: [] });
  // 文件上传 mock：默认成功。
  uploadKnowledgeAsset.mockResolvedValue({
    assetId: "a-up",
    assetVersionId: "av-up",
    status: "parsed",
    sourceRef: "local/test.txt",
  });
});

/** 打开"手动登记源连接器"面板 */
function openManualConnector() {
  fireEvent.click(screen.getByText("手动登记源连接器"));
}

/**
 * 智慧大脑连接器数据链（/api/connectors）真实字段形状回归样本。
 * 字段与 @/types/connector 的 Connector 保持一致（id/name/iconEmoji/description/status/category/source/...）。
 */
const BRAIN_CONNECTORS_FIXTURE = [
  {
    id: "conn-sf",
    name: "Salesforce CRM",
    iconEmoji: "🤖",
    description: "客户关系管理",
    status: "connected",
    category: "crm",
    source: "industry-pack",
    permissions: ["crm:read", "crm:write"],
    usedByAgents: ["sales-agent"],
    lastSync: "2026-08-21T00:00:00+08:00",
  },
  {
    id: "conn-gm",
    name: "Gmail",
    iconEmoji: "📧",
    description: "邮件收发",
    status: "available",
    category: "email",
    source: "builtin",
    permissions: ["email:read"],
    usedByAgents: [],
  },
  {
    id: "conn-err",
    name: "ERP 订单中心",
    iconEmoji: "🏭",
    description: "订单同步",
    status: "error",
    category: "erp",
    source: "custom",
    permissions: [],
    usedByAgents: [],
  },
] as const;

/** base-ui 选项需先 pointerdown 再 click 才会提交选中。 */
function selectOption(option: HTMLElement) {
  fireEvent.pointerDown(option);
  fireEvent.click(option);
}

describe("UploadsConnectorsView", () => {
  it("渲染知识资产上传表单（含 kind 选择器 + 文件入口）", async () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    expect(screen.getByText("知识资产上传")).toBeTruthy();
    expect(screen.getByPlaceholderText(/知识内容/)).toBeTruthy();
    // 文件入口与内嵌文本登记按钮共存
    expect(screen.getByTestId("asset-file-input")).toBeTruthy();
    expect(screen.getByText("登记内嵌文本资产")).toBeTruthy();
    // kind 选择器默认 document；打开后展示 "文本/文档"。
    // 注：base-ui 关闭状态下 SelectValue 仅能解析已挂载项，故需展开下拉核验 label。
    fireEvent.click(screen.getByLabelText("资产类型"));
    await waitFor(() => {
      expect(screen.getByRole("option", { name: "文本/文档" })).toBeTruthy();
    });
  });

  it("渲染连接器注册与同步；无连接器时提供手动登记入口", () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    expect(screen.getByText("连接器注册与同步")).toBeTruthy();
    expect(screen.getByText(/智慧大脑暂无连接器/)).toBeTruthy();
    expect(screen.getByText("手动登记源连接器")).toBeTruthy();
    // 展开后可见注册按钮。
    openManualConnector();
    expect(screen.getByText("注册连接器")).toBeTruthy();
    expect(screen.getByText("手动同步")).toBeTruthy();
  });

  it("智慧大脑有连接器时，以选择式连接器展示连接器名称", async () => {
    getConnectors.mockResolvedValue({
      connectors: BRAIN_CONNECTORS_FIXTURE,
    });
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    // 默认选中首个已连接连接器 -> 下拉展示其名称。
    await waitFor(() => {
      expect(screen.getByText("Salesforce CRM")).toBeTruthy();
    });
    // 同步按钮可用（已选中连接器）。
    fireEvent.change(screen.getByPlaceholderText(/文档内容一行一条/), {
      target: { value: "外部内容" },
    });
    fireEvent.click(screen.getByText("手动同步"));
    await waitFor(() => {
      expect(apiClient.syncKnowledgeConnector).toHaveBeenCalledWith(
        "conn-sf",
        expect.objectContaining({ documents: [{ title: "外部文档 1", content: "外部内容" }] }),
      );
    });
  });

  it("数据链：默认选中首个已连接连接器，状态标签正确映射（connected→已连接）", async () => {
    getConnectors.mockResolvedValue({ connectors: BRAIN_CONNECTORS_FIXTURE });
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    // 关闭态 SelectValue 只能解析已挂载项，故展开下拉核验全部选项 + 状态标签。
    fireEvent.click(await screen.findByLabelText("选择连接器"));
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /Salesforce CRM/ })).toBeTruthy();
      expect(screen.getByRole("option", { name: /Gmail/ })).toBeTruthy();
      expect(screen.getByRole("option", { name: /ERP 订单中心/ })).toBeTruthy();
    });
    // 状态标签映射：connected → 已连接；available → 可用；error → 异常。
    expect(screen.getByRole("option", { name: /Salesforce CRM/ }).textContent).toContain("已连接");
    expect(screen.getByRole("option", { name: /Gmail/ }).textContent).toContain("可用");
    expect(screen.getByRole("option", { name: /ERP 订单中心/ }).textContent).toContain("异常");
  });

  it("数据链：无已连接连接器时回退选中首个可用连接器", async () => {
    getConnectors.mockResolvedValue({ connectors: [BRAIN_CONNECTORS_FIXTURE[1], BRAIN_CONNECTORS_FIXTURE[2]] });
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    // Gmail(available) 为列表中第一个可用且非 error 项，应作为默认选中。
    await waitFor(() => {
      expect(screen.getByText("Gmail")).toBeTruthy();
    });
    fireEvent.change(screen.getByPlaceholderText(/文档内容一行一条/), { target: { value: "内容A" } });
    fireEvent.click(screen.getByText("手动同步"));
    await waitFor(() => {
      expect(apiClient.syncKnowledgeConnector).toHaveBeenCalledWith("conn-gm", expect.anything());
    });
  });

  it("数据链：切换选择不同连接器后，同步按其 id 调用", async () => {
    getConnectors.mockResolvedValue({ connectors: BRAIN_CONNECTORS_FIXTURE });
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    fireEvent.click(await screen.findByLabelText("选择连接器"));
    const gmailOption = await screen.findByRole("option", { name: /Gmail/ });
    selectOption(gmailOption);
    fireEvent.change(screen.getByPlaceholderText(/文档内容一行一条/), { target: { value: "内容A" } });
    fireEvent.click(screen.getByText("手动同步"));
    await waitFor(() => {
      expect(apiClient.syncKnowledgeConnector).toHaveBeenCalledWith(
        "conn-gm",
        expect.objectContaining({ documents: expect.any(Array) }),
      );
    });
  });

  it("数据链：接口失败/异常时优雅降级为手动登记路径", async () => {
    getConnectors.mockRejectedValue(new Error("connector list unavailable"));
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    await waitFor(() => {
      expect(screen.getByText(/智慧大脑暂无连接器/)).toBeTruthy();
    });
    // 仍可手动登记。
    openManualConnector();
    expect(screen.getByText("注册连接器")).toBeTruthy();
  });

  it("填写内容后点击登记资产调用 createKnowledgeAsset（含 kind + metadata）", async () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    fireEvent.change(screen.getByPlaceholderText(/知识内容/), {
      target: { value: "测试内容" },
    });
    fireEvent.change(screen.getByPlaceholderText(/资产标题/), {
      target: { value: "测试标题" },
    });
    fireEvent.click(screen.getByText("登记内嵌文本资产"));

    await waitFor(() => {
      expect(apiClient.createKnowledgeAsset).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "document", title: "测试标题", content: "测试内容", metadata: {} }),
      );
    });
  });

  it("选择图像 kind 显示图像专属字段并组装 metadata", async () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    // 打开资产类型下拉，选择"图像"。base-ui 需要先 pointerdown 才能用 click 提交选中。
    fireEvent.click(screen.getByLabelText("资产类型"));
    const imageOption = await screen.findByRole("option", { name: "图像" });
    fireEvent.pointerDown(imageOption);
    fireEvent.click(imageOption);
    // 图像专属字段出现。
    expect(await screen.findByPlaceholderText("图像用途（如 产品主图）")).toBeTruthy();
    expect(screen.getByPlaceholderText("版权")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/知识内容/), { target: { value: "{}" } });
    fireEvent.change(screen.getByPlaceholderText("图像用途（如 产品主图）"), { target: { value: "产品主图" } });
    fireEvent.change(screen.getByPlaceholderText("版权"), { target: { value: "公司版权所有" } });
    fireEvent.click(screen.getByText("登记内嵌文本资产"));

    await waitFor(() => {
      expect(apiClient.createKnowledgeAsset).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "image",
          metadata: { usage: "产品主图", tags: "", copyright: "公司版权所有" },
        }),
      );
    });
  });

  it("手动登记源连接器后点击手动同步调用 syncKnowledgeConnector", async () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    openManualConnector();
    // 注册连接器（获得 lastConnectorId）。
    fireEvent.change(screen.getByPlaceholderText("连接器 ID（如 conn-sharepoint）"), {
      target: { value: "conn-x" },
    });
    fireEvent.click(screen.getByText("注册连接器"));
    await waitFor(() => {
      expect(apiClient.createKnowledgeConnector).toHaveBeenCalled();
    });
    // 输入同步文档。
    fireEvent.change(screen.getByPlaceholderText(/文档内容一行一条/), {
      target: { value: "外部内容" },
    });
    fireEvent.click(screen.getByText("手动同步"));

    await waitFor(() => {
      expect(apiClient.syncKnowledgeConnector).toHaveBeenCalledWith(
        "conn-x",
        expect.objectContaining({ documents: [{ title: "外部文档 1", content: "外部内容" }] }),
      );
    });
  });

  it("文件入口：选择文件后展示文件名/大小，按 kind 调 uploadKnowledgeAsset", async () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    const file = new File(["hello knowledge"], "test.txt", { type: "text/plain" });
    const input = screen.getByTestId("asset-file-input") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    // 文件名与体积展示
    expect(screen.getByText("test.txt")).toBeTruthy();
    // 上传按钮：未 pending 时文案为 "上传 1 个文件"
    const uploadBtn = screen.getByRole("button", { name: /上传 1 个文件/ });
    fireEvent.click(uploadBtn);

    await waitFor(() => {
      expect(uploadKnowledgeAsset).toHaveBeenCalledTimes(1);
    });
    const call = uploadKnowledgeAsset.mock.calls[0][0]
    expect(call.file).toBe(file)
    expect(call.kind).toBe("document")
    // 二次断言：上传成功后文件清空
    await waitFor(() => {
      expect(screen.queryByText("test.txt")).toBeNull();
    });
  });

  it("文件入口：选择图像 kind 时 accept 切换为 image/*", async () => {
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    const input = screen.getByTestId("asset-file-input") as HTMLInputElement;
    expect(input.accept).toContain(".txt")
    // 切到图像
    fireEvent.click(screen.getByLabelText("资产类型"));
    const imageOption = await screen.findByRole("option", { name: "图像" });
    selectOption(imageOption);
    await waitFor(() => {
      expect((screen.getByTestId("asset-file-input") as HTMLInputElement).accept).toBe("image/*")
    });
  });

  it("从连接器导入：智慧大脑已选连接器时按钮可见且调用 syncKnowledgeConnector", async () => {
    getConnectors.mockResolvedValue({ connectors: BRAIN_CONNECTORS_FIXTURE });
    render(<Wrapper><UploadsConnectorsView /></Wrapper>);
    // 等待默认选中 Salesforce CRM 后，"从连接器导入" 按钮可见
    const importBtn = await screen.findByTestId("import-from-connector");
    fireEvent.click(importBtn);
    await waitFor(() => {
      expect(apiClient.syncKnowledgeConnector).toHaveBeenCalledWith("conn-sf", expect.anything());
    });
  });
});