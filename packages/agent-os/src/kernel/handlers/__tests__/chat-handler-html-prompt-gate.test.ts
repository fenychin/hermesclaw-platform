/**
 * HTML_GENERATION_SYSTEM_PROMPT 意图门控单测（FIND-02 修复验证）
 *
 * 覆盖：
 * 1. shouldInjectHtmlGenerationPrompt 纯函数判定：
 *    deliverableIntent 信号 / 请求自带 ```html|```svg 围栏 / HTML_PROMPT_ALWAYS_ON 回滚开关 /
 *    多模态数组 text part 提取 / 纯问答不注入
 * 2. executeChatStream 端到端装配：纯问答 system 不含 HTML 约束块；交付请求含。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  shouldInjectHtmlGenerationPrompt,
  createSseResponse,
  type ChatInput,
  type ChatHandlerDeps,
} from "../chat-handler";

const HTML_MARK = "HTML/演示文稿交付质量约束";

function makeDeps() {
  const openStreamCalls: Array<{ system: string; messages: unknown[] }> = [];
  const deps: ChatHandlerDeps = {
    openStream: vi.fn(async (params: any, onDelta: (t: string) => void) => {
      openStreamCalls.push({ system: params.system, messages: params.messages });
      await onDelta("好的", false);
    }) as any,
    loadPrompt: vi.fn(() => null),
    loadGovernance: vi.fn(async () => ""),
    selectModel: vi.fn(async () => ({ provider: "deepseek", model: "test-model", reason: "test" })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
  };
  return { deps, openStreamCalls };
}

async function runChat(input: ChatInput, deps: ChatHandlerDeps) {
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
    }
  } finally {
    spy.mockRestore();
  }
}

beforeEach(() => {
  delete process.env.HTML_PROMPT_ALWAYS_ON;
});

afterEach(() => {
  delete process.env.HTML_PROMPT_ALWAYS_ON;
});

describe("shouldInjectHtmlGenerationPrompt（FIND-02 门控）", () => {
  it("deliverableIntent=true 时注入", () => {
    expect(
      shouldInjectHtmlGenerationPrompt({
        messages: [{ role: "user", content: "把这份报告转成演示文稿" }],
        deliverableIntent: true,
      }),
    ).toBe(true);
  });

  it("请求自带 ```html 围栏时注入（多轮修图兜底）", () => {
    expect(
      shouldInjectHtmlGenerationPrompt({
        messages: [{ role: "user", content: "帮我把这个页面背景改成蓝色\n```html\n<div>hi</div>\n```" }],
      }),
    ).toBe(true);
  });

  it("请求自带 ```svg 围栏时注入", () => {
    expect(
      shouldInjectHtmlGenerationPrompt({
        messages: [{ role: "user", content: "```svg\n<svg></svg>\n```" }],
      }),
    ).toBe(true);
  });

  it("多模态数组 content 提取 text part 判定围栏", () => {
    expect(
      shouldInjectHtmlGenerationPrompt({
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "参考这张图\n```html\n<p>x</p>\n```" },
              { type: "image_url", image_url: { url: "data:image/png;base64,xxx" } },
            ],
          },
        ],
      }),
    ).toBe(true);
  });

  it("HTML_PROMPT_ALWAYS_ON=true 时无条件注入（回滚开关）", () => {
    process.env.HTML_PROMPT_ALWAYS_ON = "true";
    expect(
      shouldInjectHtmlGenerationPrompt({
        messages: [{ role: "user", content: "今天天气怎么样" }],
      }),
    ).toBe(true);
  });

  it("纯问答（无信号/无围栏）不注入", () => {
    expect(
      shouldInjectHtmlGenerationPrompt({
        messages: [{ role: "user", content: "今天天气怎么样" }],
      }),
    ).toBe(false);
  });

  it("普通代码块（```ts）不算 HTML 交付意图", () => {
    expect(
      shouldInjectHtmlGenerationPrompt({
        messages: [{ role: "user", content: "```ts\nconst a = 1;\n``` 这段代码什么意思" }],
      }),
    ).toBe(false);
  });

  it("deliverableIntent=false 且无消息时不注入", () => {
    expect(
      shouldInjectHtmlGenerationPrompt({ messages: [], deliverableIntent: false }),
    ).toBe(false);
  });
});

describe("executeChatStream effectiveSystem 装配（FIND-02 端到端）", () => {
  it("纯问答请求 system 不含 HTML 交付约束块", async () => {
    const { deps, openStreamCalls } = makeDeps();
    await runChat(
      {
        messages: [{ role: "user", content: "帮我解释一下什么是复利" }],
        workspaceId: "ws-1",
      },
      deps,
    );
    expect(openStreamCalls.length).toBeGreaterThan(0);
    expect(openStreamCalls[0].system).not.toContain(HTML_MARK);
  });

  it("deliverableIntent=true 的请求 system 含 HTML 交付约束块", async () => {
    const { deps, openStreamCalls } = makeDeps();
    await runChat(
      {
        messages: [{ role: "user", content: "把这份报告转成 PPT" }],
        workspaceId: "ws-1",
        deliverableIntent: true,
      },
      deps,
    );
    expect(openStreamCalls.length).toBeGreaterThan(0);
    expect(openStreamCalls[0].system).toContain(HTML_MARK);
  });

  it("请求自带 ```html 围栏时 system 含 HTML 交付约束块（kernel 兜底）", async () => {
    const { deps, openStreamCalls } = makeDeps();
    await runChat(
      {
        messages: [
          { role: "user", content: "修一下这个页面\n```html\n<p>x</p>\n```" },
        ],
        workspaceId: "ws-1",
      },
      deps,
    );
    expect(openStreamCalls.length).toBeGreaterThan(0);
    expect(openStreamCalls[0].system).toContain(HTML_MARK);
  });
});
