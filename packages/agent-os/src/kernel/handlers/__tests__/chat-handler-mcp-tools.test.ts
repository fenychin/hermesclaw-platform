/**
 * MCP 工具闭环测试（2026-10-12 MCP 执行面立项）
 *
 * 覆盖：
 * 1. 注入 invokeMcpTool + mcpToolsManifest → tools 含 mcp__<server>__<tool> 命名空间定义，
 *    system prompt 追加 MCP 外部工具说明（含服务名与工具清单）
 * 2. LLM 返回 mcp__notion__search tool_call → 分发到 invokeMcpTool（而非 invokeBrowserTool /
 *    invokePluginTool），tool 结果消息追加 → 下一轮纯文本结束
 * 3. MCP 工具执行不推送 browser_tool_start/end 帧（呼吸边框仅浏览器工具）
 * 4. 仅注入 invokeMcpTool 无 manifest（或 manifest 全空）→ 不注入 tools（向后兼容）
 * 5. parseMcpToolName 命名空间解析（合法/非法/无 invokeMcpTool 分支）
 */
import { describe, it, expect, vi } from "vitest";
import {
  createSseResponse,
  parseMcpToolName,
  buildMcpToolsDefinition,
  type ChatInput,
  type ChatHandlerDeps,
  type McpServerToolManifest,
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
  invokeBrowserTool?: ChatHandlerDeps["invokeBrowserTool"];
  invokePluginTool?: ChatHandlerDeps["invokePluginTool"];
  invokeMcpTool?: ChatHandlerDeps["invokeMcpTool"];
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
    selectModel: vi.fn(async () => ({ provider: "deepseek", model: "deepseek-v4-flash-vision-exp", reason: "test-default" })),
    writeLog: vi.fn(async () => {}),
    createTrace: vi.fn(() => ({ traceId: "t", steps: [] }) as any),
    addTraceStep: vi.fn(() => ({ id: "s", status: "running" }) as any),
    completeTraceStep: vi.fn(() => {}),
    SSE_DONE: "[DONE]",
    isProviderAvailable: vi.fn(() => false) as any,
    invokeBrowserTool: opts.invokeBrowserTool,
    invokePluginTool: opts.invokePluginTool,
    invokeMcpTool: opts.invokeMcpTool,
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

const NOTION_MANIFEST: McpServerToolManifest[] = [
  {
    server: "notion",
    tools: [
      {
        name: "API_post-search",
        description: "搜索 Notion 页面与数据库",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string", description: "搜索关键词" } },
          required: ["query"],
        },
      },
    ],
  },
];

const baseInput: ChatInput = {
  messages: [{ role: "user", content: "帮我在 Notion 里搜一下会议纪要" }],
  workspaceId: "ws-1",
  mcpToolsManifest: NOTION_MANIFEST,
};

describe("MCP 工具闭环（mcp__<server>__<tool>）", () => {
  it("[长期红线] 注入 invokeMcpTool + manifest → tools 含命名空间定义，system 追加 MCP 工具说明", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      invokeMcpTool: vi.fn(async () => JSON.stringify({ ok: true })),
    });

    await collectSse(baseInput, deps);

    expect(calls.length).toBeGreaterThanOrEqual(1);
    const toolNames = (calls[0].tools as any[]).map((t) => t.function.name);
    expect(toolNames).toContain("mcp__notion__API_post-search");
    expect(calls[0].system).toContain("MCP 外部工具");
    expect(calls[0].system).toContain("notion");
    expect(calls[0].system).toContain("API_post-search");
  });

  it("[长期红线] mcp__notion__search tool_call → 分发到 invokeMcpTool → tool 消息追加 → 下轮结束", async () => {
    const invokeMcpTool = vi.fn(async () =>
      JSON.stringify({ ok: true, results: [{ id: "page-1", title: "周会纪要" }] }),
    );
    const invokeBrowserTool = vi.fn(async () => JSON.stringify({ ok: true }));
    const invokePluginTool = vi.fn(async () => JSON.stringify({ ok: true }));

    const { deps, calls } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-mcp-1",
              name: "mcp__notion__API_post-search",
              arguments: { query: "会议纪要" },
              rawArguments: '{"query":"会议纪要"}',
            },
          ],
        },
        { type: "text", text: "在 Notion 中找到 1 条会议纪要" },
      ],
      invokeMcpTool,
      invokeBrowserTool,
      invokePluginTool,
    });

    await collectSse(baseInput, deps);

    expect(invokeMcpTool).toHaveBeenCalledTimes(1);
    expect(invokeMcpTool).toHaveBeenCalledWith({
      server: "notion",
      toolName: "API_post-search",
      args: { query: "会议纪要" },
    });
    expect(invokeBrowserTool).not.toHaveBeenCalled();
    expect(invokePluginTool).not.toHaveBeenCalled();

    expect(calls.length).toBe(2);
    const toolMsg = calls[1].messages.find((m) => m.role === "tool");
    expect(toolMsg).toBeTruthy();
    expect(toolMsg!.tool_call_id).toBe("tc-mcp-1");
    expect(JSON.parse(toolMsg!.content as string)).toMatchObject({
      ok: true,
      results: [{ title: "周会纪要" }],
    });
  });

  it("MCP 工具执行不推送 browser_tool_start/end 帧", async () => {
    const { deps } = makeDeps({
      behaviors: [
        {
          type: "tool_calls",
          toolCalls: [
            {
              id: "tc-mcp-2",
              name: "mcp__notion__API_post-search",
              arguments: { query: "x" },
              rawArguments: '{"query":"x"}',
            },
          ],
        },
        { type: "text", text: "完成" },
      ],
      invokeMcpTool: vi.fn(async () => "{}"),
    });

    const chunks = await collectSse(baseInput, deps);
    const frames = chunks.join("");
    expect(frames).not.toContain("browser_tool_start");
    expect(frames).not.toContain("browser_tool_end");
  });

  it("仅注入 invokeMcpTool 无 manifest → 不注入 tools（向后兼容）", async () => {
    const { deps, calls } = makeDeps({
      behaviors: [{ type: "text", text: "好的" }],
      invokeMcpTool: vi.fn(async () => "{}"),
    });

    await collectSse({ ...baseInput, mcpToolsManifest: [] }, deps);

    expect(calls[0].tools).toBeUndefined();
    expect(calls[0].system).not.toContain("MCP 外部工具");
  });
});

describe("parseMcpToolName 命名空间解析", () => {
  it("合法名解析出 server 与 toolName", () => {
    expect(parseMcpToolName("mcp__notion__API_post-search")).toEqual({
      server: "notion",
      toolName: "API_post-search",
    });
  });
  it("非 MCP 前缀返回 null", () => {
    expect(parseMcpToolName("navigate")).toBeNull();
    expect(parseMcpToolName("install_github_plugin")).toBeNull();
  });
  it("缺 server 或缺 toolName 返回 null", () => {
    expect(parseMcpToolName("mcp__")).toBeNull();
    expect(parseMcpToolName("mcp__notion__")).toBeNull();
    expect(parseMcpToolName("mcp____x")).toBeNull();
  });
});

describe("buildMcpToolsDefinition", () => {
  it("生成命名空间定义并保留 inputSchema", () => {
    const defs = buildMcpToolsDefinition(NOTION_MANIFEST) as any[];
    expect(defs).toHaveLength(1);
    expect(defs[0].type).toBe("function");
    expect(defs[0].function.name).toBe("mcp__notion__API_post-search");
    expect(defs[0].function.description).toContain("[MCP:notion]");
    expect(defs[0].function.parameters).toMatchObject({ type: "object" });
  });
});
