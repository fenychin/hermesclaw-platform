/**
 * 配置医生工具内核闭环（PR-1，2026-11-11）
 *
 * 覆盖：
 * 1. 注入 runConfigDoctor → tools 含 config_doctor，system 追加体检协议
 * 2. tool_call → 分发到执行器，结果写入 tool 消息供下一轮
 * 3. 未注入 → 工具不暴露；模型臆造调用返回 TOOL_DISABLED，且不落浏览器兜底
 * 4. disableTools（简单问答快路径）→ 即使注入也不暴露
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  CONFIG_DOCTOR_TOOL_NAME,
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
  runConfigDoctor?: ChatHandlerDeps["runConfigDoctor"];
  invokeBrowserTool?: ChatHandlerDeps["invokeBrowserTool"];
}) {
  const calls: MockCall[] = [];
  let idx = 0;

  const deps: ChatHandlerDeps = {
    openStream: vi.fn(
      async (params: any, onDelta: (t: string, r?: boolean) => void | Promise<void>) => {
        calls.push({ system: params.system, tools: params.tools, messages: params.messages });
        const b = opts.behaviors[Math.min(idx, opts.behaviors.length - 1)];
        idx++;
        if (b.type === "text" && b.text) {
          await onDelta(b.text, false);
        } else if (b.type === "tool_calls" && b.toolCalls && params.onToolCall) {
          await params.onToolCall(b.toolCalls);
        }
      },
    ) as any,
    loadPrompt: vi.fn(() => null),
    loadGovernance: vi.fn(async () => ""),
    selectModel: vi.fn(async () => ({
      provider: "deepseek",
      model: "deepseek-flash",
      reason: "test-default",
    })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
    isProviderAvailable: vi.fn(() => false) as any,
    runConfigDoctor: opts.runConfigDoctor,
    invokeBrowserTool: opts.invokeBrowserTool,
  } as unknown as ChatHandlerDeps;

  return { deps, calls };
}

async function collectSse(input: ChatInput, deps: ChatHandlerDeps): Promise<string> {
  const chunks: string[] = [];
  const response = createSseResponse(input, deps);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(decoder.decode(value, { stream: true }));
  }
  return chunks.join("");
}

const baseInput: ChatInput = {
  messages: [{ role: "user", content: "连接器连不上，帮我看看" }],
  workspaceId: "ws-test",
};

function toolNames(tools: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  return tools
    .map((t) => (t as { function?: { name?: string } })?.function?.name)
    .filter((n): n is string => typeof n === "string");
}

describe("[PR-1] config_doctor 工具闭环", () => {
  it("注入执行器 → tools 含 config_doctor，system 追加体检协议", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      runConfigDoctor: vi.fn(async () => JSON.stringify({ ok: true })),
    });

    await collectSse(baseInput, deps);

    expect(toolNames(calls[0].tools)).toContain(CONFIG_DOCTOR_TOOL_NAME);
    expect(String(calls[0].system ?? "")).toContain("配置体检工具（可用）");
  });

  it("模型调用 config_doctor → 分发到执行器，结果写入 tool 消息", async () => {
    const runConfigDoctor = vi.fn(async () =>
      JSON.stringify({ ok: true, repairEnabled: false, findings: [] }),
    );
    const { deps, calls } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            { id: "tc-1", name: CONFIG_DOCTOR_TOOL_NAME, arguments: {}, rawArguments: "{}" },
          ],
        },
        { type: "text", text: "体检完成" },
      ],
      runConfigDoctor,
    });

    await collectSse(baseInput, deps);

    expect(runConfigDoctor).toHaveBeenCalledTimes(1);
    // 第二轮 messages 里应带 role=tool 的结果消息
    const toolMessage = calls[1].messages.find((m) => m.role === "tool");
    expect(toolMessage).toBeTruthy();
    expect(String(toolMessage!.content)).toContain("repairEnabled");
  });

  it("未注入执行器 → 不暴露工具；臆造调用返回 TOOL_DISABLED 且不推 browser_tool_start", async () => {
    // 同时启用浏览器工具，使工具循环真的会跑起来（否则首个响应即视为终稿）
    const { deps, calls } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            { id: "tc-1", name: CONFIG_DOCTOR_TOOL_NAME, arguments: {}, rawArguments: "{}" },
          ],
        },
        { type: "text", text: "继续" },
      ],
      invokeBrowserTool: vi.fn(async () => JSON.stringify({ ok: true })),
    });

    const sse = await collectSse(
      { ...baseInput, liveBrowserSessionId: "sess-1" },
      deps,
    );

    expect(toolNames(calls[0].tools)).not.toContain(CONFIG_DOCTOR_TOOL_NAME);
    const toolMessage = calls[1].messages.find((m) => m.role === "tool");
    expect(String(toolMessage?.content ?? "")).toContain("TOOL_DISABLED");
    // 不得把配置工具误落浏览器兜底（否则会触发浏览器呼吸边框）
    expect(sse).not.toContain("browser_tool_start");
  });

  it("disableTools=true（简单问答快路径）→ 即使注入执行器也不暴露工具", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "你好" }],
      runConfigDoctor: vi.fn(async () => JSON.stringify({ ok: true })),
    });

    await collectSse({ ...baseInput, disableTools: true, messages: [{ role: "user", content: "你好" }] }, deps);

    expect(toolNames(calls[0].tools)).not.toContain(CONFIG_DOCTOR_TOOL_NAME);
    expect(calls[0].tools).toBeUndefined();
  });

  it("成功返回 card → 推送 configDoctorReport 帧（前端渲染体检卡片）", async () => {
    const card = {
      runId: "cf-run-1",
      generatedAt: "2026-11-11T10:00:00.000Z",
      detailLevel: "full",
      probeTotal: 6,
      probeSucceeded: 6,
      summary: { healthy: 0, degraded: 1, transient: 0, unknown: 0 },
      findings: [{ faultCode: "CONFIG_CONNECTOR_HEALTH_DEGRADED", title: "连接器健康度下降" }],
    };
    const { deps } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            { id: "tc-1", name: CONFIG_DOCTOR_TOOL_NAME, arguments: {}, rawArguments: "{}" },
          ],
        },
        { type: "text", text: "体检完成" },
      ],
      runConfigDoctor: vi.fn(async () => JSON.stringify({ ok: true, card })),
    });

    const sse = await collectSse(baseInput, deps);

    expect(sse).toContain('"type":"configDoctorReport"');
    expect(sse).toContain('"runId":"cf-run-1"');
    expect(sse).toContain("连接器健康度下降");
  });

  it("执行器返回非 JSON 时不推卡片帧，也不影响对话继续", async () => {
    const { deps } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            { id: "tc-1", name: CONFIG_DOCTOR_TOOL_NAME, arguments: {}, rawArguments: "{}" },
          ],
        },
        { type: "text", text: "完成" },
      ],
      runConfigDoctor: vi.fn(async () => "not-json"),
    });

    const sse = await collectSse(baseInput, deps);

    expect(sse).not.toContain("configDoctorReport");
    expect(sse).toContain("完成");
  });
});
