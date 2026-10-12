/**
 * mcp-executor 单元测试（2026-10-12 MCP 执行面立项）
 *
 * 覆盖：
 * 1. isDestructiveTool 启发式（删除类拦截，查询类放行）
 * 2. callMcpToolForChat 破坏性硬拦截：不 spawn 直接返回错误
 * 3. callMcpToolForChat 快乐路径：spawn env 合并注册表凭据、initialize 握手、
 *    tools/call、结果序列化、子进程被终止
 * 4. Server 未注册 → 不 spawn，返回错误 JSON
 * 5. getMcpToolsManifest：发现成功构建清单 + 10 分钟缓存（第二次调用不再 spawn）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ChildProcess, Readable } from "child_process";
import type { Writable } from "stream";

// ── Mock 注册表 adapter（gateway-client + mcp-registry）──
const listServersMock = vi.fn();
vi.mock("@/lib/server/adapters/openclaw/gateway-client", () => ({
  createGatewayClient: vi.fn(() => ({})),
}));
vi.mock("@/lib/server/adapters/openclaw/mcp-registry", () => ({
  createMCPRegistryAdapter: vi.fn(() => ({ listServers: listServersMock })),
}));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
// HermesMCPClient.callTool 动态 import 的治理依赖（照 mcp-client.test.ts 同款隔离）：
// 不 mock 会触达真实 prisma 连接，测试挂死
vi.mock("@/lib/server/guardrail", () => ({
  validateTaskAutomationLevel: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn().mockResolvedValue(undefined),
  actorFromSession: vi.fn().mockResolvedValue("system"),
}));
vi.mock("@/lib/server/receipt-store", () => ({
  storeReceipt: vi.fn().mockResolvedValue(undefined),
}));

// ── Fake spawn：经注入缝替换（内建模块跨模块 mock 不稳定，走显式注入） ──
const spawnCalls: Array<{ command: string; args: string[]; options: any }> = [];
const fakeChildren: FakeChildHolder[] = [];
const fakeSpawn = vi.fn((command: string, args: string[], options: any) => {
  spawnCalls.push({ command, args, options });
  const holder = makeFakeChild();
  fakeChildren.push(holder);
  return holder.child;
});

interface FakeChildHolder {
  child: ChildProcess;
  stdoutHandlers: Array<(chunk: Buffer) => void>;
  stdinWrite: ReturnType<typeof vi.fn>;
  killed: boolean;
}

function makeFakeChild(): FakeChildHolder {
  const stdoutHandlers: Array<(chunk: Buffer) => void> = [];
  const holder: FakeChildHolder = {
    child: {} as ChildProcess,
    stdoutHandlers,
    stdinWrite: vi.fn().mockImplementation((buf: Buffer) => {
      // 收到请求即回一条 JSON-RPC 响应（对 initialize/tools/list/tools/call 通用）
      try {
        const req = JSON.parse(String(buf));
        const result =
          req.method === "initialize"
            ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake" } }
            : req.method === "tools/list"
              ? { tools: [{ name: "API_post-search", description: "搜索", inputSchema: { type: "object" } }] }
              : { content: [{ type: "text", text: "fake-result" }] };
        const line = JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n";
        for (const h of stdoutHandlers) h(Buffer.from(line, "utf-8"));
      } catch { /* 忽略非 JSON 行 */ }
      return true;
    }),
    killed: false,
  };
  const stdout = {
    on: vi.fn((event: string, cb: (chunk: Buffer) => void) => {
      if (event === "data") stdoutHandlers.push(cb);
    }),
  } as unknown as Readable;
  holder.child = {
    stdin: { write: holder.stdinWrite } as unknown as Writable,
    stdout,
    stderr: { on: vi.fn(), setEncoding: vi.fn() },
    kill: vi.fn(() => {
      holder.killed = true;
      return true;
    }),
    on: vi.fn(),
  } as unknown as ChildProcess;
  return holder;
}

import {
  callMcpToolForChat,
  getMcpToolsManifest,
  isDestructiveTool,
  clearMcpManifestCache,
  setMcpSpawnForTests,
  resetMcpSpawn,
} from "../mcp-executor";

const NOTION_SERVER = {
  name: "notion",
  transport: "stdio" as const,
  command: "npx",
  args: ["-y", "@notionhq/notion-mcp-server"],
  env: { OPENAPI_MCP_HEADERS: '{"Authorization":"Bearer ntn_test"}' },
};

beforeEach(() => {
  spawnCalls.length = 0;
  fakeChildren.length = 0;
  fakeSpawn.mockClear();
  listServersMock.mockReset();
  clearMcpManifestCache();
  setMcpSpawnForTests(fakeSpawn);
});

afterEach(() => {
  resetMcpSpawn();
});

describe("isDestructiveTool 启发式", () => {
  it("删除/销毁类拦截，查询/创建类放行", () => {
    expect(isDestructiveTool("delete_page")).toBe(true);
    expect(isDestructiveTool("DROP_table")).toBe(true);
    expect(isDestructiveTool("permanently_remove")).toBe(true);
    expect(isDestructiveTool("API_post-search")).toBe(false);
    expect(isDestructiveTool("create_page")).toBe(false);
    expect(isDestructiveTool("update_item")).toBe(false);
  });
});

describe("callMcpToolForChat", () => {
  it("破坏性工具硬拦截：不 spawn 直接返回错误", async () => {
    const result = await callMcpToolForChat({
      workspaceId: "ws-1",
      serverName: "notion",
      toolName: "delete_page",
      args: { pageId: "x" },
    });
    const parsed = JSON.parse(result);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toContain("破坏性操作");
    expect(spawnCalls).toHaveLength(0);
  });

  it("Server 未注册：不 spawn，返回错误 JSON", async () => {
    listServersMock.mockResolvedValue([]);
    const result = await callMcpToolForChat({
      workspaceId: "ws-1",
      serverName: "ghost",
      toolName: "search",
      args: {},
    });
    expect(JSON.parse(result).ok).toBe(false);
    expect(spawnCalls).toHaveLength(0);
  });

  it("快乐路径：spawn env 合并注册表凭据、握手后 tools/call、结果序列化、子进程终止", async () => {
    listServersMock.mockResolvedValue([NOTION_SERVER]);

    const result = await callMcpToolForChat({
      workspaceId: "ws-1",
      serverName: "notion",
      toolName: "API_post-search",
      args: { query: "会议纪要" },
      taskId: "task-1",
      traceId: "trace-1",
    });

    const parsed = JSON.parse(result);
    expect(parsed).toMatchObject({ content: [{ text: "fake-result" }] });

    // spawn 参数与凭据注入（env 仅传子进程）
    expect(spawnCalls).toHaveLength(1);
    expect(spawnCalls[0].command).toBe("npx");
    expect(spawnCalls[0].args).toEqual(["-y", "@notionhq/notion-mcp-server"]);
    expect(spawnCalls[0].options.env.OPENAPI_MCP_HEADERS).toContain("ntn_test");

    // 子进程被终止（无泄漏）
    expect(fakeChildren).toHaveLength(1);
    expect(fakeChildren[0].killed).toBe(true);
  });
});

describe("getMcpToolsManifest", () => {
  it("发现成功构建清单，且 10 分钟内二次调用命中缓存不再 spawn", async () => {
    listServersMock.mockResolvedValue([NOTION_SERVER]);

    const manifest = await getMcpToolsManifest("ws-cache");
    expect(manifest).toHaveLength(1);
    expect(manifest[0].server).toBe("notion");
    expect(manifest[0].tools[0].name).toBe("API_post-search");
    const spawnsAfterFirst = spawnCalls.length;
    expect(spawnsAfterFirst).toBeGreaterThanOrEqual(1);

    const cached = await getMcpToolsManifest("ws-cache");
    expect(cached).toEqual(manifest);
    expect(spawnCalls.length).toBe(spawnsAfterFirst);
  });

  it("无注册 Server 时返回空清单", async () => {
    listServersMock.mockResolvedValue([]);
    const manifest = await getMcpToolsManifest("ws-empty");
    expect(manifest).toEqual([]);
  });
});
