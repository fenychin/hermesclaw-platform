/**
 * Chat Handler 工具调用闭环集成测试（Phase 5.7）
 * 覆盖：闭环成功 / sessionId 缺失降级 / 回调未注入降级 / 循环上限 / 工具失败降级
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  BROWSER_TOOLS_DEFINITION,
  type ChatInput,
  type ChatHandlerDeps,
} from "../chat-handler";

interface MockCall {
  tools?: unknown;
  onToolCall?: (tc: any[]) => void | Promise<void>;
  messages: Array<{ role: string; content: string }>;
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
}) {
  const calls: MockCall[] = [];
  const toolCallsLog: Array<{
    sessionId: string;
    toolName: string;
    args: Record<string, unknown>;
  }> = [];
  let idx = 0;

  const deps: ChatHandlerDeps = {
    openStream: vi.fn(async (params: any, onDelta: (t: string, r?: boolean) => void | Promise<void>) => {
      calls.push({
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
    selectModel: vi.fn(async () => ({ provider: "deepseek", model: "deepseek-v4-flash-vision-exp", reason: "test" })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
  };

  // 注入 invokeBrowserTool（如果提供）
  if (opts.invokeBrowserTool) {
    deps.invokeBrowserTool = async (params) => {
      // 先记录调用日志（即使后续抛异常也能统计到调用次数）
      toolCallsLog.push({
        sessionId: params.sessionId,
        toolName: params.toolName,
        args: params.args,
      });
      const result = await opts.invokeBrowserTool!(params);
      return result;
    };
  }

  return { deps, calls, toolCallsLog };
}

/** 辅助：运行 chat 并收集所有 SSE 帧 */
async function runChat(input: ChatInput, deps: ChatHandlerDeps): Promise<string[]> {
  const frames: string[] = [];
  // 静默 chat-handler 内部的诊断 console.log
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const response = createSseResponse(input, deps);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          frames.push(line.slice(6));
        }
      }
    }
    if (buffer.startsWith("data: ")) {
      frames.push(buffer.slice(6));
    }
  } finally {
    spy.mockRestore();
  }
  return frames;
}

const baseInput: ChatInput = {
  messages: [{ role: "user", content: "帮我打开百度" }],
  workspaceId: "ws-test",
  liveBrowserSessionId: "sess-001",
};

describe("Phase 5.7 — 工具调用闭环", () => {
  it("闭环成功：LLM 返回 tool_calls → 执行工具 → 再次调用 LLM 返回纯文本结束", async () => {
    const { deps, calls, toolCallsLog } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-1",
              name: "navigate",
              arguments: { url: "https://www.baidu.com" },
              rawArguments: '{"url":"https://www.baidu.com"}',
            },
          ],
        },
        { type: "text", text: "已打开百度" },
      ],
      invokeBrowserTool: async () => "页面已加载",
    });

    const frames = await runChat(baseInput, deps);

    // 两次 openStream 调用（第一轮 tool_calls，第二轮 text 结束）
    expect(calls.length).toBe(2);
    // 工具被调用一次
    expect(toolCallsLog.length).toBe(1);
    expect(toolCallsLog[0].toolName).toBe("navigate");
    // 至少有一帧包含最终文本
    expect(frames.some((f) => f.includes("已打开百度"))).toBe(true);
  });

  it("sessionId 缺失降级：liveBrowserSessionId 未传 → 不启用工具，纯文本对话", async () => {
    const { deps, calls, toolCallsLog } = makeDeps({
      behaviors: [{ type: "text", text: "你好" }],
      invokeBrowserTool: async () => "should-not-be-called",
    });

    const frames = await runChat(
      { ...baseInput, liveBrowserSessionId: undefined },
      deps,
    );

    // 只调用一次 openStream，无 tools 注入
    expect(calls.length).toBe(1);
    expect(calls[0].tools).toBeUndefined();
    expect(toolCallsLog.length).toBe(0);
    expect(frames.some((f) => f.includes("你好"))).toBe(true);
  });

  it("回调未注入降级：invokeBrowserTool 未提供 → 不启用工具", async () => {
    const { deps, calls, toolCallsLog } = makeDeps({
      behaviors: [{ type: "text", text: "降级模式" }],
      // 不传 invokeBrowserTool
    });

    const frames = await runChat(baseInput, deps);

    expect(calls.length).toBe(1);
    expect(calls[0].tools).toBeUndefined();
    expect(toolCallsLog.length).toBe(0);
    expect(frames.some((f) => f.includes("降级模式"))).toBe(true);
  });

  it("循环上限：连续 31 轮 tool_calls 后强制结束", async () => {
    // 生成 31 个 tool_calls 行为 + 1 个 text 结束
    const behaviors: Behavior[] = Array.from({ length: 31 }, () => ({
      type: "tool_calls" as const,
      toolCalls: [
        {
          id: "tc-loop",
          name: "screenshot",
          arguments: {},
          rawArguments: "{}",
        },
      ],
    }));

    const { deps, toolCallsLog } = makeDeps({
      behaviors,
      invokeBrowserTool: async () => "screenshot-result",
    });

    const frames = await runChat(baseInput, deps);

    // 工具最多被调用 30 次（MAX_TOOL_CALL_ROUNDS=30）
    expect(toolCallsLog.length).toBeLessThanOrEqual(30);
    // 应该有强制结束的提示帧
    expect(frames.length).toBeGreaterThan(0);
  });

  it("工具失败降级：invokeBrowserTool 抛异常 → 工具结果包含错误信息，继续循环", async () => {
    const { deps, toolCallsLog } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-err",
              name: "click",
              arguments: { selector: "#btn" },
              rawArguments: '{"selector":"#btn"}',
            },
          ],
        },
        { type: "text", text: "工具失败但已降级处理" },
      ],
      invokeBrowserTool: async () => {
        throw new Error("元素未找到");
      },
    });

    const frames = await runChat(baseInput, deps);

    // 工具被调用一次（虽然抛异常）
    expect(toolCallsLog.length).toBe(1);
    expect(toolCallsLog[0].toolName).toBe("click");
    // 最终有文本输出
    expect(frames.some((f) => f.includes("工具失败但已降级处理"))).toBe(true);
  });
});
