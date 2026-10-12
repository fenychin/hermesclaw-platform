/**
 * 动态浏览器工具循环冒烟测试（2026-08-06 重构）
 *
 * 彻底修复（creao.ai browser-use 设计）：LLM 通过纯文本（textSummary）理解页面，
 * 不再向 LLM 注入 image_url 多模态消息。截图仅供用户通过 screencast 面板查看。
 *
 * 覆盖：
 * 1. 动态浏览器场景强制覆写 routing 为 minimax/MiniMax-M3（优先于客户端 modelId）
 * 2. 非动态浏览器场景保持客户端 modelId 覆写
 * 3. screenshot 工具执行后只追加 tool 消息（含 textSummary），不追加多模态 user 消息
 * 4. navigate 工具不追加多模态消息
 * 5. screenshot 工具结果解析失败时不影响主流程
 * 6. MiniMax provider 不可用时降级到默认路由（不阻塞流程）
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  BROWSER_TOOLS_DEFINITION,
  type ChatInput,
  type ChatHandlerDeps,
} from "../chat-handler";

interface MockCall {
  provider?: string;
  model?: string;
  tools?: unknown;
  onToolCall?: (tc: any[]) => void | Promise<void>;
  messages: Array<{ role: string; content: unknown; tool_call_id?: string }>;
}

interface Behavior {
  type: "text" | "tool_calls" | "text_then_tool";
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
  isProviderAvailable?: (p: string) => boolean;
}) {
  const calls: MockCall[] = [];
  let idx = 0;

  const deps: ChatHandlerDeps = {
    openStream: vi.fn(async (params: any, onDelta: (t: string, r?: boolean) => void | Promise<void>) => {
      calls.push({
        provider: params.provider,
        model: params.model,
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
      } else if (b.type === "text_then_tool" && b.text && b.toolCalls) {
        await onDelta(b.text, false);
        if (params.onToolCall) await params.onToolCall(b.toolCalls);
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
    isProviderAvailable: opts.isProviderAvailable
      ? (vi.fn((p: string) => opts.isProviderAvailable!(p)) as any)
      : (vi.fn(() => true) as any),
    invokeBrowserTool: opts.invokeBrowserTool,
  } as unknown as ChatHandlerDeps;

  return { deps, calls };
}

/** 收集 SSE 流的所有 data 块 */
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

describe("动态浏览器工具循环冒烟测试", () => {
  // ============================================================
  // 测试 1：动态浏览器场景强制覆写 routing 为 minimax/MiniMax-M3
  // ============================================================
  it("liveBrowserSessionId 存在时强制使用 MiniMax-M3（优先于客户端 modelId）", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "done" }],
      isProviderAvailable: (p) => p === "minimax",
      // 必须注入 invokeBrowserTool 回调，否则 enableBrowserTools=false 不触发覆写
      invokeBrowserTool: vi.fn(async () => JSON.stringify({ ok: true })) as any,
    });

    const input: ChatInput = {
      messages: [{ role: "user", content: "看看浏览器里有什么" }],
      workspaceId: "ws-1",
      modelId: "deepseek-v4-pro", // 客户端指定 deepseek，但应被覆写
      liveBrowserSessionId: "session-123",
    };

    await collectSse(input, deps);

    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[0].provider).toBe("minimax");
    expect(calls[0].model).toBe("MiniMax-M3");
  });

  // ============================================================
  // 测试 2：非动态浏览器场景保持客户端 modelId 覆写
  // ============================================================
  it("无 liveBrowserSessionId 时保持客户端 modelId 覆写（向后兼容）", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "done" }],
      isProviderAvailable: (p) => p === "deepseek",
    });

    const input: ChatInput = {
      messages: [{ role: "user", content: "普通对话" }],
      workspaceId: "ws-1",
      modelId: "deepseek-v4-pro",
      // 无 liveBrowserSessionId
    };

    await collectSse(input, deps);

    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[0].provider).toBe("deepseek");
    // 2026-08-27：deepseek-v4-pro → deepseek-v4-pro（官方小写 API ID）
    expect(calls[0].model).toBe("deepseek-v4-pro");
  });

  // ============================================================
  // 测试 3：screenshot 工具执行后只追加 tool 消息（含 textSummary），
  //         不追加多模态 user 消息（creao.ai 纯文本设计）
  // ============================================================
  it("screenshot 工具执行后追加 tool 消息含 textSummary，不追加多模态 user 消息", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [
        // 第一轮：LLM 返回 screenshot tool_call
        { type: "tool_calls", toolCalls: [{ id: "tc-1", name: "screenshot", arguments: {}, rawArguments: "{}" }] },
        // 第二轮：LLM 返回文本（基于 textSummary 分析）
        { type: "text", text: "我从页面文本中看到这是 YouTube 首页" },
      ],
      invokeBrowserTool: vi.fn(async () =>
        JSON.stringify({
          ok: true,
          url: "https://www.youtube.com",
          title: "YouTube",
          textSummary: "YouTube 首页推荐视频列表",
          isLoginPage: false,
          isCaptchaPage: false,
          isCloudflarePage: false,
          isPaywallPage: false,
        }),
      ) as any,
    });

    const input: ChatInput = {
      messages: [{ role: "user", content: "分析当前浏览器页面的内容" }],
      workspaceId: "ws-1",
      liveBrowserSessionId: "session-456",
    };

    await collectSse(input, deps);

    // 第二轮 openStream 调用的 messages 应包含 tool 消息但无多模态 user 消息
    expect(calls.length).toBe(2);
    const secondCallMessages = calls[1].messages;

    // 应有一条 role="tool" 的消息（screenshot 结果，content 是 JSON 字符串）
    const toolMsg = secondCallMessages.find((m) => m.role === "tool" && m.tool_call_id === "tc-1");
    expect(toolMsg).toBeDefined();
    expect(typeof toolMsg!.content).toBe("string");
    expect(toolMsg!.content).toContain("textSummary");
    // tool 消息内容不应包含 base64 截图数据
    expect(toolMsg!.content).not.toContain("screenshotBase64");

    // 不应有 role="user" 的多模态消息（纯文本设计，不注入 image_url）
    const multimodalMsg = secondCallMessages.find(
      (m) => m.role === "user" && Array.isArray(m.content),
    );
    expect(multimodalMsg).toBeUndefined();
  });

  // ============================================================
  // 测试 4：navigate 工具不追加多模态消息
  // ============================================================
  it("navigate 工具执行后不追加多模态 user 消息", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [
        { type: "tool_calls", toolCalls: [{ id: "tc-1", name: "navigate", arguments: { url: "https://example.com" }, rawArguments: '{"url":"https://example.com"}' }] },
        { type: "text", text: "已打开页面" },
      ],
      invokeBrowserTool: vi.fn(async () =>
        JSON.stringify({
          ok: true,
          statusCode: 200,
          finalUrl: "https://example.com",
          title: "Example",
          textSummary: "示例页面内容",
        }),
      ) as any,
    });

    const input: ChatInput = {
      messages: [{ role: "user", content: "打开 example.com" }],
      workspaceId: "ws-1",
      liveBrowserSessionId: "session-789",
    };

    await collectSse(input, deps);

    expect(calls.length).toBe(2);
    const secondCallMessages = calls[1].messages;

    // 不应有 role="user" 的多模态消息
    const multimodalMsg = secondCallMessages.find(
      (m) => m.role === "user" && Array.isArray(m.content),
    );
    expect(multimodalMsg).toBeUndefined();
  });

  // ============================================================
  // 测试 5：screenshot 工具结果解析失败时不影响主流程（降级到纯 tool 消息）
  // ============================================================
  it("screenshot 结果非合法 JSON 时降级，不追加多模态消息但保留 tool 消息", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [
        { type: "tool_calls", toolCalls: [{ id: "tc-1", name: "screenshot", arguments: {}, rawArguments: "{}" }] },
        { type: "text", text: "降级回答" },
      ],
      invokeBrowserTool: vi.fn(async () => "not-valid-json{{") as any,
    });

    const input: ChatInput = {
      messages: [{ role: "user", content: "截图看看" }],
      workspaceId: "ws-1",
      liveBrowserSessionId: "session-broken",
    };

    await collectSse(input, deps);

    expect(calls.length).toBe(2);
    const secondCallMessages = calls[1].messages;

    // tool 消息仍存在（content 是原始字符串）
    const toolMsg = secondCallMessages.find((m) => m.role === "tool" && m.tool_call_id === "tc-1");
    expect(toolMsg).toBeDefined();

    // 不应有多模态 user 消息
    const multimodalMsg = secondCallMessages.find(
      (m) => m.role === "user" && Array.isArray(m.content),
    );
    expect(multimodalMsg).toBeUndefined();
  });

  // ============================================================
  // 测试 6：MiniMax provider 不可用时降级到默认路由（不阻塞流程）
  // ============================================================
  it("MiniMax provider 不可用时降级到默认路由，仍执行工具循环", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [
        { type: "tool_calls", toolCalls: [{ id: "tc-1", name: "screenshot", arguments: {}, rawArguments: "{}" }] },
        { type: "text", text: "降级回答" },
      ],
      isProviderAvailable: (p) => p !== "minimax", // minimax 不可用
      invokeBrowserTool: vi.fn(async () =>
        JSON.stringify({ ok: true, textSummary: "summary" }),
      ) as any,
    });

    const input: ChatInput = {
      messages: [{ role: "user", content: "看看页面" }],
      workspaceId: "ws-1",
      liveBrowserSessionId: "session-fallback",
    };

    await collectSse(input, deps);

    // 应降级到默认路由（deepseek），不阻塞
    expect(calls[0].provider).toBe("deepseek");
    expect(calls[0].model).toBe("deepseek-v4-flash-vision-exp");
  });
});
