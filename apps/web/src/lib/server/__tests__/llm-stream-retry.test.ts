// @vitest-environment node
// 流式上游 429/5xx 自动退避重试单测（2026-11-04）
//
// 背景：交付型生成连发大请求触发 z.ai 429（"AI 服务暂时繁忙"），此前直接抛给用户。
// 修复后：请求阶段（首字节前）的 429/5xx 自动退避重试（最多 2 次，尊重 Retry-After），
// 非可重试状态码（400/404 等）不重试；流已开始后的错误绝不重试（不在本测试范围）。
//
// 用 fetch stub 模拟上游：先 429 两次 → 第三次返回正常 SSE 流，断言重试生效、增量送达。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("openChatStream 上游限流自动重试", () => {
  beforeEach(() => {
    process.env.ZHIPU_API_KEY = "test-key";
    process.env.DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://test:test@localhost:5432/test";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** 构造一条最小 SSE 响应（上游 OpenAI 兼容格式：choices[0].delta.content + [DONE]） */
  function sseResponse(): Response {
    const body = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "hello" } }] })}`,
      "data: [DONE]",
      "",
      "",
    ].join("\n");
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }

  it("429 连续两次后第三次成功：自动重试并送达增量", async () => {
    const { openChatStream } = await import("../llm-provider");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":"rate"}', { status: 429, headers: { "Retry-After": "1" } }))
      .mockResolvedValueOnce(new Response('{"error":"rate"}', { status: 429 }))
      .mockResolvedValueOnce(sseResponse());
    vi.stubGlobal("fetch", fetchMock);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const deltas: string[] = [];
    await openChatStream(
      {
        provider: "zai",
        model: "glm-5.3",
        system: "s",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 1024,
      },
      (text: string) => { deltas.push(text); },
    );

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(deltas.join("")).toBe("hello");
    expect(warnSpy).toHaveBeenCalledTimes(2); // 两次退避告警
    errSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("不可重试状态码（400）直接抛出，仅请求一次", async () => {
    const { openChatStream } = await import("../llm-provider");
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"message":"bad request"}}', { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      openChatStream(
        {
          provider: "zai",
          model: "glm-5.3",
          system: "s",
          messages: [{ role: "user", content: "hi" }],
          maxTokens: 1024,
        },
        () => {},
      ),
    ).rejects.toThrow(/400/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });

  it("重试预算耗尽仍失败：抛出携带 classified 的错误", async () => {
    const { openChatStream } = await import("../llm-provider");
    const fetchMock = vi.fn()
      .mockResolvedValue(new Response('{"error":"rate"}', { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      openChatStream(
        {
          provider: "zai",
          model: "glm-5.3",
          system: "s",
          messages: [{ role: "user", content: "hi" }],
          maxTokens: 1024,
        },
        () => {},
      ),
    ).rejects.toThrow(/429/);
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 次原始 + 2 次重试
    warnSpy.mockRestore();
    errSpy.mockRestore();
  });
});

// ── 上游流 idle 看门狗（2026-11-05 僵死流 fast-fail）──
describe("上游流 idle 看门狗", () => {
  it("上游 stall（120s 阈值经 env 调短）→ 主动断开并抛错", async () => {
    process.env.LLM_STREAM_IDLE_TIMEOUT_MS = "300";
    try {
      // 动态 import：让模块级读取的超时 env 生效
      const { openChatStream } = await import("../llm-provider");
      // 构造一个永远不出数据的 SSE 响应体（stall 模拟）
      const stalled = new Response(
        new ReadableStream({
          start() { /* 永不 enqueue，也永不 close */ },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stalled));
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const t0 = Date.now();
      await expect(
        openChatStream(
          { provider: "zai", model: "glm-5.3", system: "s", messages: [{ role: "user", content: "hi" }], maxTokens: 128 },
          () => {},
        ),
      ).rejects.toThrow(/无任何帧/);
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThan(5000); // 300ms 阈值 + 余量，证明是 idle 看门狗触发
      errSpy.mockRestore();
      warnSpy.mockRestore();
    } finally {
      delete process.env.LLM_STREAM_IDLE_TIMEOUT_MS;
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
