/**
 * llm-provider 多模态 content 序列化冒烟测试（2026-07-24）
 *
 * 覆盖 streamOpenAICompatShared 中多模态 content 数组的透传：
 * 1. content 为数组（含 image_url）时直接透传给 API
 * 2. content 为空字符串时兜底为 "."
 * 3. tool 消息 content 始终为 string
 * 4. DEFAULT_MINIMAX_MODEL 已切换为 MiniMax-M3
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/anthropic", () => ({ default: {} }));
vi.mock("@/lib/server/harness-llm", () => ({
  parseJsonLoose: (s: string) => JSON.parse(s),
}));

import { DEFAULT_MINIMAX_MODEL } from "@/lib/server/llm-provider";

function makeSseStream() {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'),
      );
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

describe("llm-provider 多模态 content 序列化", () => {
  beforeEach(() => {
    // 单测环境无真实密钥：stub 测试 key，确保 openChatStream 走真实 API 分支而非 mock 回显
    vi.stubEnv("MINIMAX_API_KEY", "test-minimax-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it("DEFAULT_MINIMAX_MODEL 应为 MiniMax-M3（多模态模型）", () => {
    expect(DEFAULT_MINIMAX_MODEL).toBe("MiniMax-M3");
  });

  it("content 为多模态数组时透传 image_url 给 API", async () => {
    const fetchCalls: Array<{ body: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any) => {
        fetchCalls.push({ body: JSON.parse(init.body) });
        return { ok: true, status: 200, body: makeSseStream() } as any;
      }),
    );

    const { openChatStream } = await import("@/lib/server/llm-provider");
    const fakeBase64 = "iVBORw0KGgoAAAANSUhEUg==";
    const dataUrl = `data:image/png;base64,${fakeBase64}`;

    await openChatStream(
      {
        provider: "minimax",
        model: "MiniMax-M3",
        system: "你是助手",
        messages: [
          { role: "user", content: "看看这张截图" },
          {
            role: "user",
            content: [
              { type: "text", text: "这是浏览器截图" },
              { type: "image_url", image_url: { url: dataUrl, detail: "high" } },
            ],
          },
        ],
        maxTokens: 1024,
      },
      () => {},
    );

    expect(fetchCalls.length).toBe(1);
    const body = fetchCalls[0].body;
    expect(body.model).toBe("MiniMax-M3");
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toBe("你是助手");
    expect(body.messages[1].role).toBe("user");
    expect(typeof body.messages[1].content).toBe("string");
    expect(body.messages[2].role).toBe("user");
    expect(Array.isArray(body.messages[2].content)).toBe(true);
    expect(body.messages[2].content.length).toBe(2);
    expect(body.messages[2].content[0].type).toBe("text");
    expect(body.messages[2].content[1].type).toBe("image_url");
    expect(body.messages[2].content[1].image_url.url).toBe(dataUrl);
    expect(body.messages[2].content[1].image_url.detail).toBe("high");

    vi.unstubAllGlobals();
  });

  it("tool 消息 content 为空字符串时兜底为非空", async () => {
    const fetchCalls: Array<{ body: any }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: any) => {
        fetchCalls.push({ body: JSON.parse(init.body) });
        return { ok: true, status: 200, body: makeSseStream() } as any;
      }),
    );

    const { openChatStream } = await import("@/lib/server/llm-provider");

    await openChatStream(
      {
        provider: "minimax",
        model: "MiniMax-M3",
        system: "你是助手",
        messages: [
          {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "tc-1",
                type: "function" as const,
                function: { name: "screenshot", arguments: "{}" },
              },
            ],
          },
          { role: "tool", content: "", tool_call_id: "tc-1" } as any,
        ],
        maxTokens: 1024,
      },
      () => {},
    );

    expect(fetchCalls.length).toBe(1);
    const body = fetchCalls[0].body;
    // assistant + tool_calls 消息 content 兜底为非空
    const assistantMsg = body.messages.find(
      (m: any) => m.role === "assistant" && m.tool_calls,
    );
    expect(assistantMsg.content).toBe(".");

    // tool 消息 content 兜底为非空
    const toolMsg = body.messages.find((m: any) => m.role === "tool");
    expect(toolMsg.content).toBe(".");

    vi.unstubAllGlobals();
  });
});
