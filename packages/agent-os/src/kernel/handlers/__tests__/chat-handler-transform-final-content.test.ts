/**
 * transformFinalContent 终稿内容变换钩子单测（2026-11-04）
 *
 * 覆盖：
 * 1. 变换返回新内容 → kernel 推送 {type:"content"} 替换帧，且先于 trace/DONE
 * 2. 变换返回 null / 原文 → 不推送替换帧，保留原文
 * 3. 变换抛异常 → Fail-safe 保留原文，对话不中断
 * 4. 替换后的内容作为 detectContentType 的输入（基于终稿判定）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSseResponse, type ChatInput, type ChatHandlerDeps } from "../chat-handler";

const DELTA_TEXT = "模型原始输出";

function makeDeps(transformFinalContent?: ChatHandlerDeps["transformFinalContent"]) {
  const deps: ChatHandlerDeps = {
    openStream: vi.fn(async (_params: any, onDelta: (t: string) => void) => {
      await onDelta(DELTA_TEXT, false);
    }) as any,
    loadPrompt: vi.fn(() => null),
    loadGovernance: vi.fn(async () => ""),
    selectModel: vi.fn(async () => ({ provider: "deepseek", model: "test-model", reason: "test" })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
    detectContentType: vi.fn((content: string) => (content.includes("终稿") ? "delivery-report" : null)),
    ...(transformFinalContent ? { transformFinalContent } : {}),
  };
  return deps;
}

async function collectFrames(input: ChatInput, deps: ChatHandlerDeps): Promise<string[]> {
  const spy = vi.spyOn(console, "log").mockImplementation(() => {});
  const frames: string[] = [];
  try {
    const response = createSseResponse(input, deps);
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        frames.push(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 2);
      }
    }
    // 流末尾最后一帧可能没有尾随空行，冲出残余 buffer
    if (buffer.trim()) frames.push(buffer.trim());
  } finally {
    spy.mockRestore();
  }
  return frames;
}

let warnSpy: ReturnType<typeof vi.spyOn> | undefined;

beforeEach(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy?.mockRestore();
});

describe("transformFinalContent 终稿内容变换", () => {
  const input: ChatInput = { messages: [{ role: "user", content: "生成 PPT" }] };

  it("返回新内容时推送 {type:content} 替换帧，且先于终局 trace 与 DONE", async () => {
    const frames = await collectFrames(input, makeDeps((c) => c.replace(DELTA_TEXT, "终稿内容")));
    const contentIdx = frames.findIndex((f) => f.includes('"type":"content"'));
    // 流开始（genStep 创建）与流结束各有一条 trace 帧；终局 trace 是最后一条
    let traceIdx = -1;
    frames.forEach((f, i) => {
      if (f.includes('"type":"trace"')) traceIdx = i;
    });
    const doneIdx = frames.findIndex((f) => f.includes("[DONE]"));
    expect(contentIdx).toBeGreaterThanOrEqual(0);
    expect(traceIdx).toBeGreaterThanOrEqual(0);
    expect(doneIdx).toBeGreaterThanOrEqual(0);
    expect(contentIdx).toBeLessThan(traceIdx);
    expect(contentIdx).toBeLessThan(doneIdx);
    const payload = JSON.parse(frames[contentIdx].replace(/^data: /, ""));
    expect(payload.text).toBe("终稿内容");
  });

  it("替换后的内容作为 detectContentType 输入（基于终稿判定）", async () => {
    const deps = makeDeps((c) => c.replace(DELTA_TEXT, "终稿内容"));
    const spy = deps.detectContentType as unknown as ReturnType<typeof vi.fn>;
    await collectFrames(input, deps);
    expect(spy).toHaveBeenCalledWith("终稿内容");
  });

  it("异步变换（Promise 返回）同样生效：await 后推送替换帧", async () => {
    const frames = await collectFrames(
      input,
      makeDeps(async (c) => {
        await new Promise((r) => setTimeout(r, 10));
        return c.replace(DELTA_TEXT, "异步终稿");
      }),
    );
    const contentIdx = frames.findIndex((f) => f.includes('"type":"content"'));
    expect(contentIdx).toBeGreaterThanOrEqual(0);
    const payload = JSON.parse(frames[contentIdx].replace(/^data: /, ""));
    expect(payload.text).toBe("异步终稿");
  });

  it("异步变换 Reject 时 Fail-safe：保留原文，对话正常收尾", async () => {
    const frames = await collectFrames(
      input,
      makeDeps(async () => {
        throw new Error("async stitch exploded");
      }),
    );
    expect(frames.some((f) => f.includes('"type":"content"'))).toBe(false);
    expect(frames.some((f) => f.includes("[DONE]"))).toBe(true);
    expect(frames.some((f) => f.includes(DELTA_TEXT))).toBe(true);
  });

  it("返回 null 时保留原文，不推送替换帧", async () => {
    const frames = await collectFrames(input, makeDeps(() => null));
    expect(frames.some((f) => f.includes('"type":"content"'))).toBe(false);
    expect(frames.some((f) => f.includes(DELTA_TEXT))).toBe(true);
  });

  it("返回原文时等价于不变换，不推送替换帧", async () => {
    const frames = await collectFrames(input, makeDeps((c) => c));
    expect(frames.some((f) => f.includes('"type":"content"'))).toBe(false);
  });

  it("变换抛异常时 Fail-safe：保留原文，对话正常收尾", async () => {
    const frames = await collectFrames(
      input,
      makeDeps(() => {
        throw new Error("stitch exploded");
      }),
    );
    expect(frames.some((f) => f.includes('"type":"content"'))).toBe(false);
    expect(frames.some((f) => f.includes("[DONE]"))).toBe(true);
    expect(frames.some((f) => f.includes(DELTA_TEXT))).toBe(true);
  });
});

// ── SSE 心跳助手（2026-11-05 视觉 QA 静默窗口防断连）──
import { awaitWithSseHeartbeat, SSE_HEARTBEAT_INTERVAL_MS } from "../chat-handler";

describe("awaitWithSseHeartbeat", () => {
  it("等待期间按间隔触发心跳，结束后清理定时器", async () => {
    const emit = vi.fn();
    const result = await awaitWithSseHeartbeat(
      (async () => {
        await new Promise((r) => setTimeout(r, 60));
        return "终稿";
      })(),
      emit,
      15,
    );
    expect(result).toBe("终稿");
    expect(emit.mock.calls.length).toBeGreaterThanOrEqual(2);
    // 定时器已清理：静置 40ms 不再触发
    const countAfter = emit.mock.calls.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(emit.mock.calls.length).toBe(countAfter);
  });

  it("同步值与异常路径同样清理定时器", async () => {
    const emit = vi.fn();
    const v = await awaitWithSseHeartbeat("x", emit, 1000);
    expect(v).toBe("x");
    await expect(
      awaitWithSseHeartbeat(Promise.reject(new Error("boom")), emit, 1000),
    ).rejects.toThrow("boom");
    await new Promise((r) => setTimeout(r, 30));
    expect(emit).not.toHaveBeenCalled();
  });

  it("默认间隔为 15s 常量（与视觉 QA 静默窗口匹配）", () => {
    expect(SSE_HEARTBEAT_INTERVAL_MS).toBe(15_000);
  });
});

// ── 装配阶段进度帧（2026-11-05 notify 参数）──
describe("transformFinalContent 进度上报（notify）", () => {
  const input: ChatInput = { messages: [{ role: "user", content: "生成 PPT" }] };

  it("变换内调用 notify → 逐条推送 {type:progress} 帧，先于终稿替换帧", async () => {
    const frames = await collectFrames(
      input,
      makeDeps((c, notify) => {
        notify?.({ label: "装配演示文稿", detail: "正在拼接官方模板" });
        notify?.({ label: "视觉自检", detail: "正在逐页测量版式" });
        return c.replace(DELTA_TEXT, "终稿内容");
      }),
    );
    const progressFrames = frames
      .filter((f) => f.includes('"type":"progress"'))
      .map((f) => JSON.parse(f.replace(/^data: /, "")));
    expect(progressFrames).toHaveLength(2);
    expect(progressFrames[0]).toMatchObject({ label: "装配演示文稿", detail: "正在拼接官方模板" });
    expect(progressFrames[1].label).toBe("视觉自检");
    // 进度帧先于 content 替换帧
    const firstProgress = frames.findIndex((f) => f.includes('"type":"progress"'));
    const contentIdx = frames.findIndex((f) => f.includes('"type":"content"'));
    expect(firstProgress).toBeGreaterThanOrEqual(0);
    expect(firstProgress).toBeLessThan(contentIdx);
  });

  it("notify 抛错被吞掉：装配继续、替换帧照常推送", async () => {
    const frames = await collectFrames(
      input,
      makeDeps((c, notify) => {
        try {
          notify?.({ label: "boom" });
        } catch {
          /* kernel 包装层吞错 */
        }
        return c.replace(DELTA_TEXT, "终稿内容");
      }),
    );
    expect(frames.some((f) => f.includes('"type":"content"'))).toBe(true);
    expect(frames.some((f) => f.includes("[DONE]"))).toBe(true);
  });

  it("不调用 notify 的变换（旧签名单参函数）兼容不受影响", async () => {
    const frames = await collectFrames(input, makeDeps((c) => c.replace(DELTA_TEXT, "终稿内容")));
    expect(frames.some((f) => f.includes('"type":"progress"'))).toBe(false);
    expect(frames.some((f) => f.includes('"type":"content"'))).toBe(true);
  });
});
