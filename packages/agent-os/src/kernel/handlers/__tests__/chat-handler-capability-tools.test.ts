/**
 * 技能 / 插件 / 连接器能力工具闭环测试（2026-10-30 能力调用闭环）
 *
 * 背景：对话中勾选技能/插件、选择连接器时，旧实现只在 system prompt 注入
 * 名称/描述或裸 ID，没有把「怎么调用」写进 prompt，模型无法真正执行。
 *
 * 覆盖：
 * 1. 注入 loadSkill / invokeConnector + 能力目录 → tools 含 load_skill / invoke_connector，
 *    system prompt 追加「技能 / 插件 / 连接器 能力调用协议」（含 id、动作、调用方式）
 * 2. load_skill tool_call → 分发到 loadSkill，tool 结果追加 → 下轮结束
 * 3. invoke_connector tool_call → 分发到 invokeConnector（含 params 透传）
 * 4. 能力工具执行不推送 browser_tool_start/end 帧（呼吸边框仅浏览器工具）
 * 5. 无能力目录 / 无依赖注入 → 不注入能力工具（向后兼容）
 * 6. 已挂载技能在协议中标注「已挂载」，提示无需重复 load_skill
 * 7. [回归] 未传 industryId 时仍调用 loadPrompt —— 防止 route 侧 systemContextAppend
 *    （已挂载 SKILL.md / 能力目录上下文）被丢弃
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  buildCapabilityToolsDefinition,
  buildCapabilityToolsSystemPrompt,
  type ChatInput,
  type ChatHandlerDeps,
  type ChatCapabilityCatalog,
} from "../chat-handler";

interface MockCall {
  system?: string;
  tools?: unknown;
  messages: Array<{ role: string; content: unknown; tool_call_id?: string }>;
}

interface Behavior {
  type: "text" | "tool_calls";
  text?: string;
  toolCalls?: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
    rawArguments: string;
  }>;
}

function makeDeps(opts: {
  behaviors: Behavior[];
  loadPrompt?: ChatHandlerDeps["loadPrompt"];
  loadSkill?: ChatHandlerDeps["loadSkill"];
  invokeConnector?: ChatHandlerDeps["invokeConnector"];
  invokeBrowserTool?: ChatHandlerDeps["invokeBrowserTool"];
  invokePluginTool?: ChatHandlerDeps["invokePluginTool"];
  invokeMcpTool?: ChatHandlerDeps["invokeMcpTool"];
}) {
  const calls: MockCall[] = [];
  let idx = 0;

  const deps: ChatHandlerDeps = {
    openStream: vi.fn(async (params: any, onDelta: (t: string, r?: boolean) => void | Promise<void>) => {
      calls.push({ system: params.system, tools: params.tools, messages: params.messages });
      const b = opts.behaviors[Math.min(idx, opts.behaviors.length - 1)];
      idx++;
      if (b.type === "text" && b.text) {
        await onDelta(b.text, false);
      } else if (b.type === "tool_calls" && b.toolCalls && params.onToolCall) {
        await params.onToolCall(b.toolCalls);
      }
    }) as any,
    loadPrompt: opts.loadPrompt ?? vi.fn(() => null),
    loadGovernance: vi.fn(async () => ""),
    selectModel: vi.fn(async () => ({ provider: "deepseek", model: "deepseek-flash", reason: "test-default" })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
    isProviderAvailable: vi.fn(() => false) as any,
    loadSkill: opts.loadSkill,
    invokeConnector: opts.invokeConnector,
    invokeBrowserTool: opts.invokeBrowserTool,
    invokePluginTool: opts.invokePluginTool,
    invokeMcpTool: opts.invokeMcpTool,
  } as unknown as ChatHandlerDeps;

  return { deps, calls };
}

async function collectSse(input: ChatInput, deps: ChatHandlerDeps): Promise<string[]> {
  const chunks: string[] = [];
  const response = await createSseResponse(input, deps);
  const reader = (response as Response).body!.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(decoder.decode(value, { stream: true }));
  }
  return chunks;
}

const CATALOG: ChatCapabilityCatalog = {
  skills: [
    {
      id: "skill-ft-inquiry-grading",
      name: "inquiry-grading",
      description: "询盘 A/B/C 三级评级",
      source: "EXTERNAL",
    },
    {
      id: "skill-ft-quote-generator",
      name: "quote-generator",
      description: "外贸报价方案生成",
      source: "EXTERNAL",
      mounted: true,
    },
  ],
  connectors: [
    {
      id: "conn-real-email-smtp",
      name: "Email (SMTP)",
      description: "SMTP 邮件发送连接器",
      category: "email",
      automationLevel: "L2",
      actions: [{ name: "email.send", description: "通过 SMTP 发送邮件" }],
    },
    {
      id: "conn-real-zoho-crm",
      name: "Zoho CRM",
      description: "Zoho CRM 读写",
      category: "crm",
      automationLevel: "L3",
      actions: [],
    },
  ],
};

const baseInput: ChatInput = {
  messages: [{ role: "user", content: "帮我给客户发一封报价邮件" }],
  workspaceId: "ws-1",
  capabilityCatalog: CATALOG,
};

describe("技能/插件/连接器能力工具闭环", () => {
  it("[长期红线] 能力目录 + 依赖注入 → tools 含 load_skill / invoke_connector，system 写入调用协议", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      loadSkill: vi.fn(async () => "{}"),
      invokeConnector: vi.fn(async () => "{}"),
    });

    await collectSse(baseInput, deps);

    const toolNames = (calls[0].tools as any[]).map((t) => t.function.name);
    expect(toolNames).toContain("load_skill");
    expect(toolNames).toContain("invoke_connector");

    const system = calls[0].system ?? "";
    expect(system).toContain("能力调用协议");
    // 技能清单 + id
    expect(system).toContain("inquiry-grading");
    expect(system).toContain("skill-ft-inquiry-grading");
    // 已挂载标注
    expect(system).toContain("已挂载");
    // 连接器可执行动作 + 调用方式
    expect(system).toContain("Email (SMTP)");
    expect(system).toContain("email.send");
    expect(system).toContain("invoke_connector({ connectorId, action, params })");
    // L3 pending_approval 说明
    expect(system).toContain("pending_approval");
  });

  it("[长期红线] load_skill tool_call → 分发到 loadSkill，tool 结果追加 → 下轮结束", async () => {
    const loadSkill = vi.fn(async () =>
      JSON.stringify({ ok: true, content: "# 询盘分级\n输出 JSON" }),
    );
    const invokeConnector = vi.fn(async () => "{}");
    const invokeBrowserTool = vi.fn(async () => "{}");

    const { deps, calls } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-skill-1",
              name: "load_skill",
              arguments: { skillId: "skill-ft-inquiry-grading" },
              rawArguments: '{"skillId":"skill-ft-inquiry-grading"}',
            },
          ],
        },
        { type: "text", text: "已按询盘分级技能完成评级" },
      ],
      loadSkill,
      invokeConnector,
      invokeBrowserTool,
    });

    await collectSse(baseInput, deps);

    expect(loadSkill).toHaveBeenCalledTimes(1);
    expect(loadSkill).toHaveBeenCalledWith({ skillId: "skill-ft-inquiry-grading" });
    expect(invokeConnector).not.toHaveBeenCalled();
    expect(invokeBrowserTool).not.toHaveBeenCalled();

    expect(calls.length).toBe(2);
    const toolMsg = calls[1].messages.find((m) => m.role === "tool");
    expect(toolMsg).toBeTruthy();
    expect(toolMsg!.tool_call_id).toBe("tc-skill-1");
    expect(JSON.parse(toolMsg!.content as string)).toMatchObject({
      ok: true,
      content: expect.stringContaining("询盘分级"),
    });
  });

  it("[长期红线] invoke_connector tool_call → 分发到 invokeConnector 且透传 params", async () => {
    const invokeConnector = vi.fn(async () =>
      JSON.stringify({ ok: true, status: "executed", receiptId: "rc-1" }),
    );
    const loadSkill = vi.fn(async () => "{}");

    const { deps, calls } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-conn-1",
              name: "invoke_connector",
              arguments: {
                connectorId: "conn-real-email-smtp",
                action: "email.send",
                params: { to: "buyer@example.com", subject: "报价", bodyHtml: "<p>hi</p>" },
              },
              rawArguments:
                '{"connectorId":"conn-real-email-smtp","action":"email.send","params":{"to":"buyer@example.com","subject":"报价","bodyHtml":"<p>hi</p>"}}',
            },
          ],
        },
        { type: "text", text: "邮件已发送" },
      ],
      invokeConnector,
      loadSkill,
    });

    await collectSse(baseInput, deps);

    expect(invokeConnector).toHaveBeenCalledTimes(1);
    expect(invokeConnector).toHaveBeenCalledWith({
      connectorId: "conn-real-email-smtp",
      action: "email.send",
      params: { to: "buyer@example.com", subject: "报价", bodyHtml: "<p>hi</p>" },
    });

    const toolMsg = calls[1].messages.find((m) => m.role === "tool");
    expect(toolMsg).toBeTruthy();
    expect(JSON.parse(toolMsg!.content as string)).toMatchObject({
      ok: true,
      status: "executed",
      receiptId: "rc-1",
    });
  });

  it("能力工具执行不推送 browser_tool_start/end 帧", async () => {
    const { deps } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-skill-2",
              name: "load_skill",
              arguments: { skillId: "skill-ft-inquiry-grading" },
              rawArguments: '{"skillId":"skill-ft-inquiry-grading"}',
            },
          ],
        },
        { type: "text", text: "完成" },
      ],
      loadSkill: vi.fn(async () => "{}"),
      invokeConnector: vi.fn(async () => "{}"),
    });

    const frames = (await collectSse(baseInput, deps)).join("");
    expect(frames).not.toContain("browser_tool_start");
    expect(frames).not.toContain("browser_tool_end");
  });

  it("缺能力目录 / 缺依赖 → 不注入能力工具与协议（向后兼容）", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      loadSkill: vi.fn(async () => "{}"),
      invokeConnector: vi.fn(async () => "{}"),
    });

    await collectSse(
      { messages: [{ role: "user", content: "hi" }], workspaceId: "ws-1" },
      deps,
    );

    expect(calls[0].tools).toBeUndefined();
    expect(calls[0].system ?? "").not.toContain("能力调用协议");
  });

  it("[回归] 未传 industryId 时仍调用 loadPrompt，避免技能/上下文注入被丢弃", async () => {
    const loadPrompt = vi.fn(() => "INDUSTRY_PROMPT_WITH_MOUNTED_SKILL");
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      loadPrompt,
    });

    await collectSse(
      { messages: [{ role: "user", content: "hi" }], workspaceId: "ws-1" },
      deps,
    );

    expect(loadPrompt).toHaveBeenCalledTimes(1);
    expect(loadPrompt).toHaveBeenCalledWith("default", "hermes");
    expect(calls[0].system).toContain("INDUSTRY_PROMPT_WITH_MOUNTED_SKILL");
  });
});

describe("buildCapabilityToolsDefinition", () => {
  it("按启用状态筛选工具定义", () => {
    const both = buildCapabilityToolsDefinition({
      enableSkillTool: true,
      enableConnectorTool: true,
    }) as any[];
    expect(both.map((d) => d.function.name)).toEqual(["load_skill", "invoke_connector"]);

    const onlySkill = buildCapabilityToolsDefinition({
      enableSkillTool: true,
      enableConnectorTool: false,
    }) as any[];
    expect(onlySkill.map((d) => d.function.name)).toEqual(["load_skill"]);
  });
});

describe("buildCapabilityToolsSystemPrompt", () => {
  it("无技能且无连接器 → 空字符串", () => {
    expect(
      buildCapabilityToolsSystemPrompt(
        { skills: [], connectors: [] },
        { enableSkillTool: true, enableConnectorTool: true },
      ),
    ).toBe("");
  });

  it("连接器无执行动作时明确告知暂无通道（禁止编造调用，且不得误导为未授权）", () => {
    const prompt = buildCapabilityToolsSystemPrompt(
      { skills: [], connectors: [CATALOG.connectors[1]] },
      { enableSkillTool: true, enableConnectorTool: true },
    );
    // 2026-10-30（UIRR #028）：能进目录的连接器必然 status=connected（已授权），
    // 空动作只意味着「暂无执行器」——文案必须禁止模型宣称未授权/引导重新授权
    expect(prompt).toContain("暂未接入对话内执行器");
    expect(prompt).toContain("已授权");
    expect(prompt).not.toContain("完成授权");
  });

  it("unavailableReason：即使 actions 非空也标注不可用并禁止调用", () => {
    const prompt = buildCapabilityToolsSystemPrompt(
      {
        skills: [],
        connectors: [
          {
            id: "c-logistics",
            name: "外贸物流运费跟踪器",
            description: "查询物流",
            actions: [
              { name: "logistics.verify", description: "验证端点" },
              { name: "logistics.call", description: "调用端点" },
            ],
            unavailableReason: "服务端点或鉴权未配置，请先在连接器页完成配置",
          },
        ],
      },
      { enableSkillTool: true, enableConnectorTool: true },
    );
    expect(prompt).toContain("可执行动作：不可用（服务端点或鉴权未配置");
    expect(prompt).toContain("禁止调用 invoke_connector");
    expect(prompt).not.toContain("FLEXPORT");
  });

  it("用户勾选的连接器在协议中标注「用户已勾选，优先使用」", () => {
    const prompt = buildCapabilityToolsSystemPrompt(
      {
        skills: [],
        connectors: [{ ...CATALOG.connectors[0], selected: true }],
      },
      { enableSkillTool: true, enableConnectorTool: true },
    );
    expect(prompt).toContain("用户已勾选，优先使用");
    expect(prompt).toContain("优先用于本次请求");
  });
});

describe("dev_marketplace 本地 dev 市场工具（2026-11-02 对话内插件/技能开发闭环）", () => {
  it("[长期红线] 注入 invokePluginTool → tools 含 dev_marketplace，system 写入五操作协议与两段式规则", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      invokePluginTool: vi.fn(async () => "{}"),
    });

    await collectSse(baseInput, deps);

    const toolNames = (calls[0].tools as any[]).map((t) => t.function.name);
    expect(toolNames).toContain("dev_marketplace");

    const system = calls[0].system ?? "";
    expect(system).toContain("dev_marketplace");
    // 五操作
    expect(system).toContain("list");
    expect(system).toContain("validate");
    expect(system).toContain("scaffold");
    expect(system).toContain("install");
    expect(system).toContain("uninstall");
    // 两段式确认 + fail-closed 规则
    expect(system).toContain("两段式");
    expect(system).toContain("fail-closed");
  });

  it("[长期红线] dev_marketplace tool_call → 分发到 invokePluginTool（不落入浏览器兜底），tool 结果追加", async () => {
    const invokePluginTool = vi.fn(async () =>
      JSON.stringify({ ok: true, stage: "installed", skillId: "skill-dev-demo" }),
    );
    const invokeBrowserTool = vi.fn(async () => "{}");

    const { deps, calls } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-dev-1",
              name: "dev_marketplace",
              arguments: { operation: "validate", id: "plugin-creator" },
              rawArguments: '{"operation":"validate","id":"plugin-creator"}',
            },
          ],
        },
        { type: "text", text: "校验通过" },
      ],
      invokePluginTool,
      invokeBrowserTool,
    });

    await collectSse(baseInput, deps);

    expect(invokePluginTool).toHaveBeenCalledTimes(1);
    expect(invokePluginTool).toHaveBeenCalledWith({
      toolName: "dev_marketplace",
      args: { operation: "validate", id: "plugin-creator" },
    });
    // 绝不落入浏览器工具兜底
    expect(invokeBrowserTool).not.toHaveBeenCalled();

    const toolMsg = calls[1].messages.find((m) => m.role === "tool");
    expect(toolMsg).toBeTruthy();
    expect(JSON.parse(toolMsg!.content as string)).toMatchObject({
      ok: true,
      stage: "installed",
    });
  });
});
