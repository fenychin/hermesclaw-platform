/**
 * 对话透明化：stage 阶段帧 + 工具节点 trace（2026-11-08）
 *
 * 覆盖：
 * 1. 流式开始即下发 route / thinking 阶段，首段正文到达时下发 answer 阶段；
 * 2. 工具调用生成独立 trace 步骤（label + status + 关键结论 summary），
 *    并在开始/结束各推一次 trace 帧；
 * 3. 工具失败时步骤状态为 error，不吞异常、不阻断后续回答。
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  type ChatInput,
  type ChatHandlerDeps,
} from "../chat-handler";

type Frame = Record<string, unknown>;

function makeDeps(opts: {
  onStream: (
    params: any,
    onDelta: (text: string, isReasoning?: boolean) => void | Promise<void>,
  ) => Promise<void>;
  invokeBrowserTool?: ChatHandlerDeps["invokeBrowserTool"];
}) {
  const trace: { traceId: string; steps: any[] } = { traceId: "trace-test", steps: [] };
  const deps: ChatHandlerDeps = {
    openStream: vi.fn(opts.onStream) as any,
    loadPrompt: vi.fn(() => null),
    loadGovernance: vi.fn(async () => ""),
    selectModel: vi.fn(async () => ({
      provider: "deepseek",
      model: "deepseek-flash",
      reason: "test",
    })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => trace as any),
    addTraceStep: vi.fn(((tr: any, step: any) => {
      const created = {
        id: `step-${tr.steps.length + 1}`,
        startedAt: new Date().toISOString(),
        ...step,
      };
      tr.steps.push(created);
      return created;
    }) as any),
    completeTraceStep: vi.fn(((step: any, update: any) => {
      Object.assign(step, update, { completedAt: new Date().toISOString() });
    }) as any),
    SSE_DONE: "data: [DONE]\n\n",
  };
  if (opts.invokeBrowserTool) deps.invokeBrowserTool = opts.invokeBrowserTool;
  return { deps, trace };
}

async function runChat(input: ChatInput, deps: ChatHandlerDeps): Promise<Frame[]> {
  const frames: Frame[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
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
        if (!line.startsWith("data: ")) continue;
        const raw = line.slice(6);
        if (!raw || raw === "[DONE]") continue;
        try {
          frames.push(JSON.parse(raw) as Frame);
        } catch {
          // 非 JSON 帧忽略
        }
      }
    }
  } finally {
    logSpy.mockRestore();
  }
  return frames;
}

const baseInput: ChatInput = {
  messages: [{ role: "user", content: "帮我查一下今天的行情" }],
  workspaceId: "ws-test",
};

describe("对话透明化 — stage 阶段帧", () => {
  it("reasoning 先到、正文后到：route/thinking/answer 三个阶段均可见", async () => {
    const { deps } = makeDeps({
      onStream: async (_params, onDelta) => {
        await onDelta("先分析一下用户意图", true);
        await onDelta("这是最终答复", false);
      },
    });

    const frames = await runChat(baseInput, deps);
    const stages = frames.filter((f) => f.type === "stage");
    const labels = stages.map((f) => f.label);

    expect(labels).toContain("已确定处理策略");
    expect(labels).toContain("正在分析问题");
    expect(labels).toContain("正在生成答复");
    // 思考阶段在正文开始时应闭环为 passed
    const thinkingDone = stages.find((f) => f.label === "分析完成");
    expect(thinkingDone?.status).toBe("passed");
  });

  it("工具调用：生成独立 trace 步骤并携带关键结论 summary", async () => {
    let round = 0;
    const { deps, trace } = makeDeps({
      onStream: async (params, onDelta) => {
        round += 1;
        if (round === 1) {
          await params.onToolCall([
            {
              id: "tc-1",
              name: "navigate",
              arguments: { url: "https://www.baidu.com" },
              rawArguments: '{"url":"https://www.baidu.com"}',
            },
          ]);
          return;
        }
        await onDelta("已打开百度", false);
      },
      invokeBrowserTool: async () =>
        JSON.stringify({ ok: true, message: "已导航到百度首页" }),
    });

    const frames = await runChat(
      { ...baseInput, liveBrowserSessionId: "sess-1" },
      deps,
    );

    const toolStep = trace.steps.find((s) => s.label === "网页操作：navigate");
    expect(toolStep).toBeTruthy();
    expect(toolStep.status).toBe("passed");
    expect(toolStep.outputs?.summary).toContain("已导航到百度首页");

    const toolStages = frames.filter(
      (f) => f.type === "stage" && f.stage === "tool" && f.label === "网页操作：navigate",
    );
    expect(toolStages.some((f) => f.status === "running")).toBe(true);
    expect(toolStages.some((f) => f.status === "passed")).toBe(true);
  });

  it("工具失败：步骤状态为 error，主流程继续输出回答", async () => {
    let round = 0;
    const { deps, trace } = makeDeps({
      onStream: async (params, onDelta) => {
        round += 1;
        if (round === 1) {
          await params.onToolCall([
            {
              id: "tc-1",
              name: "navigate",
              arguments: { url: "https://bad.example" },
              rawArguments: '{"url":"https://bad.example"}',
            },
          ]);
          return;
        }
        await onDelta("工具失败，但已给出替代回答", false);
      },
      invokeBrowserTool: async () => {
        throw new Error("导航超时");
      },
    });

    const frames = await runChat(
      { ...baseInput, liveBrowserSessionId: "sess-1" },
      deps,
    );

    const toolStep = trace.steps.find((s) => s.label === "网页操作：navigate");
    expect(toolStep?.status).toBe("error");
    expect(toolStep?.outputs?.summary).toContain("导航超时");
    expect(
      frames.some((f) => f.type === "stage" && f.status === "error"),
    ).toBe(true);
    expect(frames.some((f) => f.text === "工具失败，但已给出替代回答")).toBe(true);
  });

  it("disableTools=true：简单问答不注入任何工具与能力协议（快路径）", async () => {
    let captured: any = null;
    const { deps } = makeDeps({
      onStream: async (params, onDelta) => {
        captured = params;
        await onDelta("你好，有什么可以帮你？", false);
      },
    });
    // 注入全部可选工具执行器：正常路径应启用，disableTools 时应全部关闭
    deps.loadSkill = vi.fn(async () => "skill md");
    deps.runSubagent = vi.fn(async () => "{}");
    deps.invokePluginTool = vi.fn(async () => "{}");

    await runChat(
      {
        ...baseInput,
        messages: [{ role: "user", content: "你好" }],
        disableTools: true,
        capabilityCatalog: {
          skills: [{ id: "s1", name: "技能", description: "d", source: "BUILTIN", mounted: false }],
          connectors: [],
        },
      } as ChatInput,
      deps,
    );

    expect(captured?.tools).toBeUndefined();
    expect(String(captured?.system ?? "")).not.toContain("子代理工具（可用）");
    // 简单问答模式指令必须注入，抑制无关长推理
    expect(String(captured?.system ?? "")).toContain("简单问答模式");
    expect(deps.runSubagent).not.toHaveBeenCalled();
    expect(deps.invokePluginTool).not.toHaveBeenCalled();
  });
});

/**
 * PR-0 故障可见化契约（2026-11-11）
 *
 * route 侧把本轮静默降级汇总为 degradationNotices 传入内核，
 * 内核必须以 stage 帧（stage="degradation", status="error"）下发，
 * 供前端执行时间线直接展示「哪个能力失效」。
 */
describe("[PR-0] 配置降级提示 — degradation stage 帧", () => {
  it("下发的每条通知都渲染为 error 阶段帧，且 stepId 可按故障码定位", async () => {
    const { deps } = makeDeps({
      onStream: async (_params, onDelta) => {
        await onDelta("答复正文", false);
      },
    });

    const frames = await runChat(
      {
        ...baseInput,
        degradationNotices: [
          {
            faultCode: "CONFIG_MEMORY_RETRIEVAL_FAILED",
            message: "记忆检索本次未生效，本轮按无记忆模式回答",
          },
          {
            faultCode: "CONFIG_SKILL_CATALOG_UNAVAILABLE",
            message: "技能与插件目录加载失败，本轮可能无法调用相关能力",
          },
        ],
      },
      deps,
    );

    const degradation = frames.filter(
      (f) => f.type === "stage" && f.stage === "degradation",
    );
    expect(degradation).toHaveLength(2);
    expect(degradation.every((f) => f.status === "error")).toBe(true);
    expect(degradation.map((f) => f.stepId)).toEqual([
      "degradation:CONFIG_MEMORY_RETRIEVAL_FAILED",
      "degradation:CONFIG_SKILL_CATALOG_UNAVAILABLE",
    ]);
    // 提示文案原样透出，且不进入 LLM 上下文
    expect(degradation[0].label).toBe("记忆检索本次未生效，本轮按无记忆模式回答");
  });

  it("未传 degradationNotices 时不下发任何 degradation 帧（向后兼容）", async () => {
    const { deps } = makeDeps({
      onStream: async (_params, onDelta) => {
        await onDelta("答复正文", false);
      },
    });

    const frames = await runChat(baseInput, deps);
    expect(
      frames.filter((f) => f.type === "stage" && f.stage === "degradation"),
    ).toHaveLength(0);
  });

  it("空消息的通知被跳过，不产生空帧", async () => {
    const { deps } = makeDeps({
      onStream: async (_params, onDelta) => {
        await onDelta("答复正文", false);
      },
    });

    const frames = await runChat(
      {
        ...baseInput,
        degradationNotices: [{ faultCode: "CONFIG_MCP_DISCOVERY_FAILED", message: "" }],
      },
      deps,
    );

    expect(
      frames.filter((f) => f.type === "stage" && f.stage === "degradation"),
    ).toHaveLength(0);
  });
});
