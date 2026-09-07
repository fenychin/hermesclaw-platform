/**
 * reasoning 流累计封顶单测（FIND-06 修复验证）
 *
 * 覆盖：
 * 1. 上限内：所有 reasoning delta 原样转发，不追加占位符
 * 2. 触顶：当前 delta 截断 + 追加一次性占位提示，后续 delta 全部丢弃
 * 3. 共享预算：主工具循环与最终报告两次 openStream 调用共享同一预算
 * 4. 边界：空字符串 delta 不产生空帧
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  type ChatInput,
  type ChatHandlerDeps,
} from "../chat-handler";

const CAP = 64_000;
const PLACEHOLDER = "[思考过程过长，已达单条消息上限，后续内容已省略]";

type OnDelta = (text: string, isReasoning: boolean) => void | Promise<void>;

function makeDeps() {
  const deps: ChatHandlerDeps = {
    openStream: vi.fn(async () => {}) as any,
    loadPrompt: vi.fn(() => null),
    loadGovernance: vi.fn(async () => ""),
    selectModel: vi.fn(async () => ({
      provider: "deepseek",
      model: "test-model",
      reason: "test",
    })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
  };
  return deps;
}

/** 从 SSE 缓冲中按序提取所有 reasoning 文本帧 */
function extractReasoningFrames(buffer: string): string[] {
  const frames: string[] = [];
  for (const line of buffer.split("\n\n")) {
    if (!line.startsWith("data: ")) continue;
    try {
      const parsed = JSON.parse(line.slice(6));
      if (typeof parsed.reasoning === "string") frames.push(parsed.reasoning);
    } catch {
      // 非JSON帧（如 [DONE]）跳过
    }
  }
  return frames;
}

async function runChat(input: ChatInput, deps: ChatHandlerDeps) {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const response = createSseResponse(input, deps);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    return buffer;
  } finally {
    logSpy.mockRestore();
    warnSpy.mockRestore();
  }
}

describe("reasoning 流累计封顶（FIND-06）", () => {
  it("上限内：reasoning delta 全部原样转发，不追加占位符", async () => {
    const deps = makeDeps();
    (deps.openStream as any).mockImplementation(
      async (_params: unknown, onDelta: OnDelta) => {
        await onDelta("思考A", true);
        await onDelta("思考B", true);
        await onDelta("最终回答", false);
      },
    );
    const buffer = await runChat(
      { messages: [{ role: "user", content: "hi" }], workspaceId: "ws-1" },
      deps,
    );
    expect(extractReasoningFrames(buffer)).toEqual(["思考A", "思考B"]);
    expect(buffer).not.toContain(PLACEHOLDER);
    expect(buffer).toContain("最终回答");
  });

  it("触顶：当前 delta 被截断，占位符恰好出现一次，后续 delta 全部丢弃", async () => {
    const deps = makeDeps();
    const chunk = "x".repeat(10_000);
    (deps.openStream as any).mockImplementation(
      async (_params: unknown, onDelta: OnDelta) => {
        for (let i = 0; i < 8; i++) {
          await onDelta(chunk, true);
        }
        await onDelta("final answer", false);
      },
    );
    const buffer = await runChat(
      { messages: [{ role: "user", content: "hi" }], workspaceId: "ws-1" },
      deps,
    );

    const frames = extractReasoningFrames(buffer);
    // 6 条完整(60k) + 1 条截断(4k) + 1 条占位符 = 8 帧；第 8 条 delta 丢弃
    expect(frames).toHaveLength(8);

    const contentFrames = frames.filter((f) => f !== PLACEHOLDER);
    expect(contentFrames).toHaveLength(7);
    const total = contentFrames.reduce((sum, f) => sum + f.length, 0);
    expect(total).toBe(CAP);
    // 第 7 条内容帧被截断为 4000 字符
    expect(contentFrames[6]).toHaveLength(4_000);

    // 占位符必须是最后一个 reasoning 帧，且全文只出现一次
    expect(frames[frames.length - 1]).toBe(PLACEHOLDER);
    expect(buffer.split(PLACEHOLDER)).toHaveLength(2);

    // reasoning 封顶不影响正文流转发
    expect(buffer).toContain("final answer");
  });

  it("共享预算：主工具循环与最终报告两次 openStream 调用共享同一预算", async () => {
    const deps = makeDeps();
    const toolCall = {
      id: "tc1",
      name: "browser_navigate",
      arguments: { url: "https://example.com" },
      rawArguments: '{"url":"https://example.com"}',
    };
    (deps.openStream as any).mockImplementation(
      async (params: any, onDelta: OnDelta) => {
        // 最终报告调用不注入 tools（chat-handler 强制纯文本输出）
        if (!params.tools) {
          // 主循环已累计 60k，此处 10k → 在剩余 4k 处触顶
          await onDelta("y".repeat(10_000), true);
          return;
        }
        // 主循环第 0 轮发射 60k reasoning；所有轮次返回 tool_calls
        // 以耗尽 MAX_TOOL_CALL_ROUNDS，触发"工具上限 → 最终报告"路径
        if (params.onToolCall) {
          await params.onToolCall([toolCall]);
        }
        if (params.messages.length === 1) {
          await onDelta("z".repeat(60_000), true);
        }
      },
    );
    deps.invokeBrowserTool = vi.fn(async () => "ok") as any;

    const buffer = await runChat(
      {
        messages: [{ role: "user", content: "研究一下" }],
        workspaceId: "ws-1",
        liveBrowserSessionId: "sess-1234",
      },
      deps,
    );

    // 走到了最终报告路径（工具上限提示 + 最终报告的 reasoning 触顶）
    expect(buffer).toContain("[已达到工具调用上限，停止工具循环]");

    const frames = extractReasoningFrames(buffer);
    const contentFrames = frames.filter((f) => f !== PLACEHOLDER);
    const total = contentFrames.reduce((sum, f) => sum + f.length, 0);
    // 60k（主循环）+ 4k（最终报告截断后）= 64k，证明两次调用共享同一预算
    expect(total).toBe(CAP);
    expect(frames[frames.length - 1]).toBe(PLACEHOLDER);
  });

  it("边界：空字符串 reasoning delta 不产生空帧", async () => {
    const deps = makeDeps();
    (deps.openStream as any).mockImplementation(
      async (_params: unknown, onDelta: OnDelta) => {
        await onDelta("", true);
        await onDelta("有内容", true);
        await onDelta("", true);
      },
    );
    const buffer = await runChat(
      { messages: [{ role: "user", content: "hi" }], workspaceId: "ws-1" },
      deps,
    );
    expect(extractReasoningFrames(buffer)).toEqual(["有内容"]);
    expect(buffer).not.toContain(PLACEHOLDER);
  });
});
