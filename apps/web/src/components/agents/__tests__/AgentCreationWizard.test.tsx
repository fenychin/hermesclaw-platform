import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AgentCreationWizard } from "../AgentCreationWizard";

const mockPatchNewAgent = vi.fn();
const mockPush = vi.fn();

vi.mock("@/stores/agent-config-store", () => ({
  useAgentConfigStore: (selector: (state: { actions: { patchNewAgent: typeof mockPatchNewAgent } }) => unknown) =>
    selector({
      actions: {
        patchNewAgent: mockPatchNewAgent,
      },
    }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 0;

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  close() {
    this.readyState = 2;
  }

  static mockMessage(eventType: string) {
    MockEventSource.instances.forEach((es) => {
      if (es.onmessage) {
        es.onmessage(
          new MessageEvent("message", {
            data: JSON.stringify({ eventType }),
          })
        );
      }
    });
  }
}

describe("AgentCreationWizard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    MockEventSource.instances = [];
    vi.stubGlobal("EventSource", MockEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ skills: [] }),
        } as Response)
      )
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderWizard(props = {}) {
    return render(
      <AgentCreationWizard
        workspaceId="ws-test-001"
        industryId="foreign-trade"
        requestedBy="user-001"
        open={true}
        onOpenChange={vi.fn()}
        {...props}
      />
    );
  }

  it("Step 1 渲染核心任务输入框", () => {
    renderWizard();
    expect(screen.getByText("创建 AI 数字员工")).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("每天自动整理展会需求，生成跟进优先级报告")
    ).toBeInTheDocument();
    expect(screen.getByText("你希望这个智能体完成什么核心任务？")).toBeInTheDocument();
  });

  it("未填写核心任务时下一步禁用", () => {
    renderWizard();
    const nextBtn = screen.getByRole("button", { name: "下一步" });
    expect(nextBtn).toBeDisabled();
  });

  it("填写核心任务后可进入 Step 2 并加载技能", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [
                  { id: "inquiry-grade", name: "询盘分级", description: "对询盘进行 A/B/C 分级" },
                  { id: "quote-gen", name: "方案生成", description: "根据询盘生成方案单" },
                ],
              }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    renderWizard();

    const user = userEvent.setup();
    const textarea = screen.getByPlaceholderText(
      "每天自动整理展会需求，生成跟进优先级报告"
    );
    await user.type(textarea, "自动整理展会询盘");

    const nextBtn = screen.getByRole("button", { name: "下一步" });
    expect(nextBtn).not.toBeDisabled();
    await user.click(nextBtn);

    await waitFor(() => {
      expect(screen.getByText("它需要自动执行哪些动作？")).toBeInTheDocument();
      expect(screen.getByText("询盘分级")).toBeInTheDocument();
      expect(screen.getByText("方案生成")).toBeInTheDocument();
    });
  });

  it("Step 3 展示人工控制点选项", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [{ id: "inquiry-grade", name: "询盘分级", description: "分级" }],
              }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    const user = userEvent.setup();
    renderWizard();

    const textarea = screen.getByPlaceholderText(
      "每天自动整理展会需求，生成跟进优先级报告"
    );
    await user.type(textarea, "自动整理展会询盘");
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => {
      expect(screen.getByText("它需要自动执行哪些动作？")).toBeInTheDocument();
    });

    const skillRow = screen.getByText("询盘分级")?.closest("label");
    if (skillRow) await user.click(skillRow);

    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => {
      expect(screen.getByText("哪些决定需要你最终拍板？")).toBeInTheDocument();
      expect(screen.getByText("发送邮件")).toBeInTheDocument();
      expect(screen.getByText("修改方案")).toBeInTheDocument();
      expect(screen.getByText("创建订单")).toBeInTheDocument();
      expect(screen.getByText("触发工作流")).toBeInTheDocument();
    });
  });

  it("提交中状态显示安全校验文案", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [{ id: "inquiry-grade", name: "询盘分级", description: "分级" }],
              }),
          } as Response);
        }
        if (url === "/api/agents/wizard-create") {
          return new Promise((resolve) => {
            setTimeout(() => {
              resolve({
                ok: true,
                json: () =>
                  Promise.resolve({
                    success: true,
                    data: {
                      agentId: "agent-123",
                      harnessId: "harness-456",
                      automationLevel: "L3",
                      riskLevel: "high",
                      harnessStatus: "draft",
                      approvalRequired: true,
                      approvalCheckpointId: "acp-789",
                      canaryStatus: "pending_approval",
                      auditTraceId: "trace-xyz",
                      executionSummary: null,
                    },
                  }),
              } as Response);
            }, 50);
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    const user = userEvent.setup();
    renderWizard();

    await user.type(
      screen.getByPlaceholderText("每天自动整理展会需求，生成跟进优先级报告"),
      "自动整理展会询盘"
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("询盘分级"));
    const skillRow = screen.getByText("询盘分级")?.closest("label");
    if (skillRow) await user.click(skillRow);
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("哪些决定需要你最终拍板？"));
    await user.click(screen.getByRole("button", { name: "创建智能体" }));

    expect(
      screen.getByText("ORRIX Core 正在生成 Harness 草案并进行安全校验...")
    ).toBeInTheDocument();
  });

  it("提交成功后展示 AgentCreatedSummary 并 patch store", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [{ id: "inquiry-grade", name: "询盘分级", description: "分级" }],
              }),
          } as Response);
        }
        if (url === "/api/agents/wizard-create") {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  agentId: "agent-123",
                  harnessId: "harness-456",
                  automationLevel: "L3",
                  riskLevel: "high",
                  harnessStatus: "draft",
                  approvalRequired: true,
                  approvalCheckpointId: "acp-789",
                  canaryStatus: "pending_approval",
                  auditTraceId: "trace-xyz",
                  executionSummary: null,
                },
              }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    const user = userEvent.setup();
    renderWizard();

    const textarea = screen.getByPlaceholderText(
      "每天自动整理展会需求，生成跟进优先级报告"
    );
    await user.type(textarea, "自动整理展会询盘");
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("询盘分级"));
    const skillRow = screen.getByText("询盘分级")?.closest("label");
    if (skillRow) await user.click(skillRow);
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("哪些决定需要你最终拍板？"));
    await user.click(screen.getByRole("button", { name: "创建智能体" }));

    await waitFor(() => {
      expect(screen.getByText("智能体构建成功")).toBeInTheDocument();
      expect(screen.getByText("agent-123")).toBeInTheDocument();
      expect(screen.getByText("L3")).toBeInTheDocument();
      expect(screen.getByText(/需管理员审批后才能激活，等待审批/)).toBeInTheDocument();
      expect(screen.getByText("草案审核中（24h Canary 观察期）")).toBeInTheDocument();
      expect(screen.getByText("trace-xyz")).toBeInTheDocument();
      expect(
        screen.getByText("暂无执行记录，将在首次任务完成后生成")
      ).toBeInTheDocument();
    });

    expect(mockPatchNewAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "agent-123",
        role: "AI 数字员工",
        description: "自动整理展会询盘",
      })
    );
  });

  it("审批通过前禁用立即对话按钮", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [{ id: "inquiry-grade", name: "询盘分级", description: "分级" }],
              }),
          } as Response);
        }
        if (url === "/api/agents/wizard-create") {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  agentId: "agent-123",
                  harnessId: "harness-456",
                  automationLevel: "L3",
                  riskLevel: "high",
                  harnessStatus: "draft",
                  approvalRequired: true,
                  approvalCheckpointId: "acp-789",
                  canaryStatus: "pending_approval",
                  auditTraceId: "trace-xyz",
                  executionSummary: null,
                },
              }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    const user = userEvent.setup();
    renderWizard();

    await user.type(
      screen.getByPlaceholderText("每天自动整理展会需求，生成跟进优先级报告"),
      "自动整理展会询盘"
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("询盘分级"));
    const skillRow = screen.getByText("询盘分级")?.closest("label");
    if (skillRow) await user.click(skillRow);
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("哪些决定需要你最终拍板？"));
    await user.click(screen.getByRole("button", { name: "创建智能体" }));

    await waitFor(() => {
      const chatBtn = screen.getByRole("button", { name: "立即对话" });
      expect(chatBtn).toBeDisabled();
    });
  });

  it("无需审批时立即对话按钮可点击", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [{ id: "inquiry-grade", name: "询盘分级", description: "分级" }],
              }),
          } as Response);
        }
        if (url === "/api/agents/wizard-create") {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  agentId: "agent-124",
                  harnessId: "harness-457",
                  automationLevel: "L2",
                  riskLevel: "medium",
                  harnessStatus: "draft",
                  approvalRequired: false,
                  approvalCheckpointId: null,
                  canaryStatus: "started",
                  auditTraceId: "trace-abc",
                  executionSummary: null,
                },
              }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    const user = userEvent.setup();
    renderWizard();

    await user.type(
      screen.getByPlaceholderText("每天自动整理展会需求，生成跟进优先级报告"),
      "自动整理展会询盘"
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("询盘分级"));
    const skillRow = screen.getByText("询盘分级")?.closest("label");
    if (skillRow) await user.click(skillRow);
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("哪些决定需要你最终拍板？"));
    await user.click(screen.getByRole("button", { name: "创建智能体" }));

    await waitFor(() => {
      const chatBtn = screen.getByRole("button", { name: "立即对话" });
      expect(chatBtn).not.toBeDisabled();
    });

    await user.click(screen.getByRole("button", { name: "立即对话" }));
    expect(mockPush).toHaveBeenCalledWith("/chat?agentId=agent-124");
  });

  it("canary.started 事件更新 Canary 状态为观察中", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [{ id: "inquiry-grade", name: "询盘分级", description: "分级" }],
              }),
          } as Response);
        }
        if (url === "/api/agents/wizard-create") {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  agentId: "agent-125",
                  harnessId: "harness-458",
                  automationLevel: "L2",
                  riskLevel: "medium",
                  harnessStatus: "draft",
                  approvalRequired: false,
                  approvalCheckpointId: null,
                  canaryStatus: "pending_approval",
                  auditTraceId: "trace-def",
                  executionSummary: null,
                },
              }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    const user = userEvent.setup();
    renderWizard();

    await user.type(
      screen.getByPlaceholderText("每天自动整理展会需求，生成跟进优先级报告"),
      "自动整理展会询盘"
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("询盘分级"));
    const skillRow = screen.getByText("询盘分级")?.closest("label");
    if (skillRow) await user.click(skillRow);
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("哪些决定需要你最终拍板？"));
    await user.click(screen.getByRole("button", { name: "创建智能体" }));

    await waitFor(() => {
      expect(screen.getByText("待审批")).toBeInTheDocument();
    });

    MockEventSource.mockMessage("canary.started");

    await waitFor(() => {
      expect(screen.getByText("观察中")).toBeInTheDocument();
    });
  });

  it("canary.promoted 事件更新 Harness 状态为已激活", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [{ id: "inquiry-grade", name: "询盘分级", description: "分级" }],
              }),
          } as Response);
        }
        if (url === "/api/agents/wizard-create") {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  agentId: "agent-126",
                  harnessId: "harness-459",
                  automationLevel: "L2",
                  riskLevel: "medium",
                  harnessStatus: "draft",
                  approvalRequired: false,
                  approvalCheckpointId: null,
                  canaryStatus: "started",
                  auditTraceId: "trace-ghi",
                  executionSummary: null,
                },
              }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    const user = userEvent.setup();
    renderWizard();

    await user.type(
      screen.getByPlaceholderText("每天自动整理展会需求，生成跟进优先级报告"),
      "自动整理展会询盘"
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("询盘分级"));
    const skillRow = screen.getByText("询盘分级")?.closest("label");
    if (skillRow) await user.click(skillRow);
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("哪些决定需要你最终拍板？"));
    await user.click(screen.getByRole("button", { name: "创建智能体" }));

    await waitFor(() => {
      expect(screen.getByText("草案审核中（24h Canary 观察期）")).toBeInTheDocument();
    });

    MockEventSource.mockMessage("canary.promoted");

    await waitFor(() => {
      expect(screen.getByText("已激活")).toBeInTheDocument();
    });
  });

  it("提交失败时展示错误原因", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("/capabilities")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                skills: [{ id: "inquiry-grade", name: "询盘分级", description: "分级" }],
              }),
          } as Response);
        }
        if (url === "/api/agents/wizard-create") {
          return Promise.resolve({
            ok: false,
            status: 500,
            json: () => Promise.resolve({ success: false, error: "服务器内部错误" }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as Response);
      })
    );

    const user = userEvent.setup();
    renderWizard();

    await user.type(
      screen.getByPlaceholderText("每天自动整理展会需求，生成跟进优先级报告"),
      "测试"
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("询盘分级"));
    const skillRow = screen.getByText("询盘分级")?.closest("label");
    if (skillRow) await user.click(skillRow);
    await user.click(screen.getByRole("button", { name: "下一步" }));

    await waitFor(() => screen.getByText("哪些决定需要你最终拍板？"));
    await user.click(screen.getByRole("button", { name: "创建智能体" }));

    await waitFor(() => {
      expect(screen.getByText("创建失败")).toBeInTheDocument();
      expect(screen.getByText("服务器内部错误")).toBeInTheDocument();
    });
  });
});
