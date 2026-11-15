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

/** 从 SSE 缓冲中按序提取所有 reasoning 文本帧（写入层双缓冲会合并连续帧，断言须粒度无关） */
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
  it("上限内：reasoning delta 全部转发（帧粒度可能被双缓冲合并），不追加占位符", async () => {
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
    // 双缓冲（2026-11-03）会合并连续 reasoning 帧降低 write 次数，
    // 但内容必须完整且按序，不得追加占位符
    expect(extractReasoningFrames(buffer).join("")).toBe("思考A思考B");
    expect(buffer).not.toContain(PLACEHOLDER);
    expect(buffer).toContain("最终回答");
  });

  it("触顶：累计内容截断至 CAP，占位符恰好出现一次且位于末尾，后续 delta 全部丢弃", async () => {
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
    expect(frames.length).toBeGreaterThanOrEqual(1);
    // 合并后总内容（剔除占位符）= 6 条完整(60k) + 1 条截断(4k) = CAP；第 8 条 delta 丢弃
    const joined = frames.join("");
    const contentTotal = joined.split(PLACEHOLDER).join("").length;
    expect(contentTotal).toBe(CAP);

    // 占位符全文只出现一次，且是 reasoning 内容的末尾（后续 delta 全部丢弃）
    expect(buffer.split(PLACEHOLDER)).toHaveLength(2);
    expect(joined.endsWith(PLACEHOLDER)).toBe(true);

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
    const contentTotal = frames
      .join("")
      .split(PLACEHOLDER)
      .join("").length;
    // 60k（主循环）+ 4k（最终报告截断后）= 64k，证明两次调用共享同一预算
    expect(contentTotal).toBe(CAP);
    expect(frames.join("").endsWith(PLACEHOLDER)).toBe(true);
  });

  it("边界：空字符串 reasoning delta 不产生内容帧", async () => {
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
    expect(extractReasoningFrames(buffer).join("")).toBe("有内容");
    expect(buffer).not.toContain(PLACEHOLDER);
  });
});
