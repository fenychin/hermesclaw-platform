/**
 * 外部技能安装工具（install_github_plugin）工具循环测试
 *
 * 覆盖：
 * 1. 注入 invokePluginTool（无 liveBrowserSessionId）→ tools 含 install_github_plugin，
 *    system prompt 追加外部技能安装工具说明
 * 2. LLM 返回 install_github_plugin tool_call → 分发到 invokePluginTool（而非 invokeBrowserTool），
 *    tool 结果消息追加 → 下一轮纯文本结束
 * 3. 外部技能安装工具执行不推送 browser_tool_start/end 帧（呼吸边框仅浏览器工具）
 * 4. 未注入 invokePluginTool 且无浏览器会话 → 不注入 tools（向后兼容）
 * 5. 浏览器 + 外部技能安装工具共存时按工具名正确分发
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  PLUGIN_TOOLS_DEFINITION,
  PLUGIN_TOOLS_SYSTEM_PROMPT,
  HTML_GENERATION_SYSTEM_PROMPT,
  isPluginToolCall,
  type ChatInput,
  type ChatHandlerDeps,
} from "../chat-handler";

interface MockCall {
  provider?: string;
  model?: string;
  system?: string;
  tools?: unknown;
  onToolCall?: (tc: any[]) => void | Promise<void>;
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
  invokeBrowserTool?: ChatHandlerDeps["invokeBrowserTool"];
  invokePluginTool?: ChatHandlerDeps["invokePluginTool"];
}) {
  const calls: MockCall[] = [];
  let idx = 0;

  const deps: ChatHandlerDeps = {
    openStream: vi.fn(async (params: any, onDelta: (t: string, r?: boolean) => void | Promise<void>) => {
      calls.push({
        provider: params.provider,
        model: params.model,
        system: params.system,
        tools: params.tools,
        onToolCall: params.onToolCall,
        messages: params.messages,
      });
      const b = opts.behaviors[Math.min(idx, opts.behaviors.length - 1)];
      idx++;
      if (b.type === "text" && b.text) {
        await onDelta(b.text, false);
      } else if (b.type === "tool_calls" && b.toolCalls && params.onToolCall) {
        await params.onToolCall(b.toolCalls);
      }
    }) as any,
    loadPrompt: vi.fn(() => null),
    loadGovernance: vi.fn(async () => ""),
    selectModel: vi.fn(async () => ({ provider: "deepseek", model: "deepseek-v4-flash-vision-exp", reason: "test-default" })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
    isProviderAvailable: vi.fn(() => false) as any, // minimax 不可用，避免多模态覆写干扰
    invokeBrowserTool: opts.invokeBrowserTool,
    invokePluginTool: opts.invokePluginTool,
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

const baseInput: ChatInput = {
  messages: [{ role: "user", content: "帮我安装这个外部技能 https://github.com/haris-musa/excel-mcp-server" }],
  workspaceId: "ws-1",
};

describe("外部技能安装工具（install_github_plugin）工具循环", () => {
  // 测试 1
  it("注入 invokePluginTool 时 tools 含 install_github_plugin，system 追加外部技能安装工具说明", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      invokePluginTool: vi.fn(async () => JSON.stringify({ ok: true })),
    });

    await collectSse(baseInput, deps);

    expect(calls.length).toBeGreaterThanOrEqual(1);
    const toolNames = (calls[0].tools as any[]).map((t) => t.function.name);
    expect(toolNames).toContain("install_github_plugin");
    expect(calls[0].system).toContain("外部技能安装工具");
    expect(calls[0].system).toContain("install_github_plugin(repoUrl, confirm?)");
  });

  // 测试 2
  it("LLM 返回 install_github_plugin tool_call → 分发到 invokePluginTool → tool 消息追加 → 下轮结束", async () => {
    const invokePluginTool = vi.fn(async () =>
      JSON.stringify({ ok: true, stage: "installed", skillId: "skill-1", pluginName: "Excel MCP" })
    );
    const invokeBrowserTool = vi.fn(async () => JSON.stringify({ ok: true }));

    const { deps, calls } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-1",
              name: "install_github_plugin",
              arguments: { repoUrl: "https://github.com/haris-musa/excel-mcp-server", confirm: true },
              rawArguments: '{"repoUrl":"https://github.com/haris-musa/excel-mcp-server","confirm":true}',
            },
          ],
        },
        { type: "text", text: "外部技能已安装成功" },
      ],
      invokePluginTool,
      invokeBrowserTool,
    });

    await collectSse(baseInput, deps);

    // 分发正确：外部技能安装工具被调用，浏览器工具未被调用
    expect(invokePluginTool).toHaveBeenCalledTimes(1);
    expect(invokePluginTool).toHaveBeenCalledWith({
      toolName: "install_github_plugin",
      args: { repoUrl: "https://github.com/haris-musa/excel-mcp-server", confirm: true },
    });
    expect(invokeBrowserTool).not.toHaveBeenCalled();

    // 第二轮 openStream：loopMessages 含 assistant(tool_calls) + tool(结果)
    expect(calls.length).toBe(2);
    const secondMessages = calls[1].messages;
    const assistantMsg = secondMessages.find((m) => m.role === "assistant");
    const toolMsg = secondMessages.find((m) => m.role === "tool");
    expect(assistantMsg).toBeTruthy();
    expect(toolMsg).toBeTruthy();
    expect(toolMsg!.tool_call_id).toBe("tc-1");
    expect(JSON.parse(toolMsg!.content as string)).toMatchObject({
      ok: true,
      stage: "installed",
      pluginName: "Excel MCP",
    });
  });

  // 测试 3
  it("外部技能安装工具执行不推送 browser_tool_start/end 帧", async () => {
    const { deps } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-1",
              name: "install_github_plugin",
              arguments: { repoUrl: "https://github.com/o/r", confirm: false },
              rawArguments: '{"repoUrl":"https://github.com/o/r"}',
            },
          ],
        },
        { type: "text", text: "预览完成" },
      ],
      invokePluginTool: vi.fn(async () => JSON.stringify({ ok: true, stage: "preview" })),
    });

    const chunks = await collectSse(baseInput, deps);
    const all = chunks.join("");
    expect(all).not.toContain("browser_tool_start");
    expect(all).not.toContain("browser_tool_end");
  });

  // 测试 4
  it("未注入 invokePluginTool 且无浏览器会话 → 不注入 tools（向后兼容）", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "普通回答" }],
    });

    await collectSse(baseInput, deps);

    expect(calls.length).toBe(1);
    expect(calls[0].tools).toBeUndefined();
    expect(calls[0].system).not.toContain("外部技能安装工具");
  });

  // 测试 5
  it("浏览器 + 外部技能安装工具共存时按工具名正确分发", async () => {
    const invokePluginTool = vi.fn(async () => JSON.stringify({ ok: true, stage: "preview" }));
    const invokeBrowserTool = vi.fn(async () => JSON.stringify({ ok: true, textSummary: "page" }));

    const { deps } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-p",
              name: "install_github_plugin",
              arguments: { repoUrl: "https://github.com/o/r" },
              rawArguments: '{"repoUrl":"https://github.com/o/r"}',
            },
            {
              id: "tc-b",
              name: "screenshot",
              arguments: {},
              rawArguments: "{}",
            },
          ],
        },
        { type: "text", text: "完成" },
      ],
      invokePluginTool,
      invokeBrowserTool,
    });

    const input: ChatInput = { ...baseInput, liveBrowserSessionId: "session-1" };
    const chunks = await collectSse(input, deps);
    const all = chunks.join("");

    expect(invokePluginTool).toHaveBeenCalledTimes(1);
    expect(invokeBrowserTool).toHaveBeenCalledTimes(1);
    expect(invokeBrowserTool).toHaveBeenCalledWith({
      sessionId: "session-1",
      toolName: "screenshot",
      args: {},
    });
    // 浏览器工具帧只出现一次（screenshot 那一次），外部技能安装工具不产生帧
    expect(all.match(/browser_tool_start/g)?.length).toBe(1);
    expect(all.match(/browser_tool_end/g)?.length).toBe(1);
  });

  // 常量与工具函数
  it("PLUGIN_TOOLS_DEFINITION / isPluginToolCall 基础契约", () => {
    expect(PLUGIN_TOOLS_DEFINITION[0].function.name).toBe("install_github_plugin");
    expect(PLUGIN_TOOLS_DEFINITION[0].function.parameters.required).toEqual(["repoUrl"]);
    expect(PLUGIN_TOOLS_SYSTEM_PROMPT).toContain("两段式");
    expect(isPluginToolCall("install_github_plugin")).toBe(true);
    expect(isPluginToolCall("navigate")).toBe(false);
  });

  // HTML 生成质量约束契约（与前端代码块眼睛预览沙箱配套）
  it("HTML_GENERATION_SYSTEM_PROMPT 包含单块交付/自检清单/无脚本可用性/自动修复闭环四要素", () => {
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("单块交付规则");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("```html");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("文档完整性自检清单");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("无脚本可用性");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("自动修复闭环");
    // 修复闭环要求重出完整文档而非 diff/片段
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("禁止只给 diff 或代码片段");
  });

  // 默认视觉风格契约：未指定技能或风格时默认 guizang-ppt-skill Style A 电子杂志风
  it("HTML_GENERATION_SYSTEM_PROMPT 包含 Style A 电子杂志风默认风格约束", () => {
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("默认风格：电子杂志 × 电子墨水");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("guizang-ppt-skill");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("Noto Serif SC");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("墨水经典");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("#0a0a0b");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("#f1efea");
    // 优先级铁律：显式指定的技能或风格 > 预装默认风格（完全让位、禁止叠加）
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("优先级铁律");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("用户显式指定的技能或风格 > 本默认风格");
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("一律让位");
    // 默认规则不覆盖用户的显式风格选择
    expect(HTML_GENERATION_SYSTEM_PROMPT).toContain("禁止叠加或覆盖");
  });
});
