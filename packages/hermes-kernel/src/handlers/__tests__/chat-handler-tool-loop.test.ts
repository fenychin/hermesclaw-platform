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
    selectModel: vi.fn(async () => ({ provider: "deepseek", model: "deepseek-chat", reason: "test" })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
  };
