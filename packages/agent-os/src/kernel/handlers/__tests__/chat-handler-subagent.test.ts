/**
 * 子代理工具闭环测试（2026-11-02）
 *
 * 覆盖：
 * 1. 注入 runSubagent → tools 含 `Agent` 定义，system 追子代理工具说明
 * 2. LLM 返回 Agent tool_call → 分发到 runSubagent（参数映射 prompt/description/
 *    subagent_type），tool 结果消息追加，下一轮纯文本结束
 * 3. 子代理调用不推送 browser_tool_start/end 帧（呼吸边框仅浏览器工具）
 * 4. 未注入 runSubagent → 不注入 Agent 工具（向后兼容）
 *
 * 工具名必须是 `Agent`：code-review 等上游 SKILL.md 明确要求
 * 「Send a single message with two Agent tool calls」。
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  type ChatInput,
  type ChatHandlerDeps,
} from "../chat-handler";

interface MockCall {
  system?: string;
  tools?: unknown;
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
  runSubagent?: ChatHandlerDeps["runSubagent"];
  invokeBrowserTool?: ChatHandlerDeps["invokeBrowserTool"];
}) {
  const calls: MockCall[] = [];
  let idx = 0;

  const deps: ChatHandlerDeps = {
    openStream: vi.fn(async (params: any, onDelta: (t: string, r?: boolean) => void | Promise<void>) => {
      calls.push({ system: params.system, tools: params.tools, messages: params.messages });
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
    selectModel: vi.fn(async () => ({ provider: "deepseek", model: "deepseek-flash", reason: "test-default" })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
    isProviderAvailable: vi.fn(() => false) as any,
    runSubagent: opts.runSubagent,
    invokeBrowserTool: opts.invokeBrowserTool,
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
  messages: [{ role: "user", content: "按规范轴和需求轴评审这次改动" }],
  workspaceId: "ws-1",
};

describe("子代理工具闭环（Agent）", () => {
  it("注入 runSubagent → tools 含 Agent 定义，system 追加子代理工具说明", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      runSubagent: vi.fn(async () => JSON.stringify({ ok: true, result: "评审结论" })),
    });

    await collectSse(baseInput, deps);

    expect(calls.length).toBeGreaterThanOrEqual(1);
    const toolNames = (calls[0].tools as any[]).map((t) => t.function.name);
    expect(toolNames).toContain("Agent");
    expect(calls[0].system).toContain("子代理工具");
    expect(calls[0].system).toContain("不能再次调用 Agent");
  });

  it("Agent tool_call → 分发到 runSubagent（参数映射 + tool 结果追加）", async () => {
    const runSubagent = vi.fn(async () => JSON.stringify({ ok: true, result: "规范轴：无违规" }));
    const invokeBrowserTool = vi.fn(async () => JSON.stringify({ ok: true }));

    const { deps, calls } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-agent-1",
              name: "Agent",
              arguments: {
                description: "规范轴评审",
                prompt: "评审 diff 是否符合仓库规范…",
                subagent_type: "general-purpose",
              },
              rawArguments:
                '{"description":"规范轴评审","prompt":"评审 diff 是否符合仓库规范…","subagent_type":"general-purpose"}',
            },
          ],
        },
        { type: "text", text: "评审完成" },
      ],
      runSubagent,
      invokeBrowserTool,
    });

    await collectSse(baseInput, deps);

    expect(runSubagent).toHaveBeenCalledTimes(1);
    expect(runSubagent).toHaveBeenCalledWith({
      description: "规范轴评审",
      prompt: "评审 diff 是否符合仓库规范…",
      subagentType: "general-purpose",
    });
    expect(invokeBrowserTool).not.toHaveBeenCalled();

    expect(calls.length).toBe(2);
    const toolMsg = calls[1].messages.find((m) => m.role === "tool");
    expect(toolMsg).toBeTruthy();
    expect(toolMsg!.tool_call_id).toBe("tc-agent-1");
    expect(JSON.parse(toolMsg!.content as string)).toMatchObject({
      ok: true,
      result: "规范轴：无违规",
    });
  });

  it("子代理调用不推送 browser_tool_start/end 帧", async () => {
    const { deps } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-agent-2",
              name: "Agent",
              arguments: { prompt: "评价这个方案" },
              rawArguments: '{"prompt":"评价这个方案"}',
            },
          ],
        },
        { type: "text", text: "完成" },
      ],
      runSubagent: vi.fn(async () => JSON.stringify({ ok: true, result: "可行" })),
    });

    const frames = (await collectSse(baseInput, deps)).join("");
    expect(frames).not.toContain("browser_tool_start");
    expect(frames).not.toContain("browser_tool_end");
  });

  it("未注入 runSubagent → 不注入 Agent 工具（向后兼容）", async () => {
    const { deps, calls } = makeDeps({ behaviors: [{ type: "text", text: "好的" }] });

    await collectSse(baseInput, deps);

    expect(calls[0].tools).toBeUndefined();
    expect(calls[0].system).not.toContain("子代理工具");
  });
});
