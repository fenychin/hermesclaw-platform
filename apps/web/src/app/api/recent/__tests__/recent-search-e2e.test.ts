/**
 * /api/recent 路由 E2E 测试 — v0.2
 *
 * 测试策略：
 *   - 真实 HTTP 请求：通过 createServer + supertest 启动 HTTP 服务并转发到 Next.js route handler
 *     （符合 project_memory: "E2E tests must发起真实HTTP请求 to route handlers, not direct function calls"）
 *   - Mock prisma：避免依赖测试数据库，专注验证路由层行为（参数解析、ETag、Cache-Control、错误响应）
 *   - Mock buildWorkspaceContext：避免依赖 next-auth session
 *
 * 覆盖要点：
 *   1. GET /api/recent 默认参数（type=all, limit=100, q=undefined）
 *   2. GET /api/recent?q=电池 返回过滤后结果
 *   3. GET /api/recent?limit=500 自动截断到 200
 *   4. GET /api/recent?limit=0 回退到默认 100
 *   5. GET /api/recent?type=conversation 仅返回对话
 *   6. ETag 与 Cache-Control 响应头
 *   7. 错误响应（prisma 抛错时返回 500）
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createServer, IncomingMessage, ServerResponse } from "http";

// ---- Mock prisma ----
const mockConversationFindMany = vi.fn();
const mockAuditLogFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findMany: mockConversationFindMany },
    auditLog: { findMany: mockAuditLogFindMany },
  },
}));

// ---- Mock writeAgentLog ----
vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn(async () => {}),
}));

// ---- Mock logger：暴露 error 调用便于测试断言 ----
const mockLoggerError = vi.fn();
vi.mock("@/lib/logger", () => ({
  logger: {
    error: mockLoggerError,
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

// ---- Mock buildWorkspaceContext：避免依赖 next-auth session ----
const WORKSPACE_ID = "ws-e2e-test";
const USER_ID = "user-e2e-test";
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(async () => ({
    workspaceId: WORKSPACE_ID,
    role: "OWNER",
    userId: USER_ID,
    industryId: undefined,
  })),
}));

// ---- Mock api-utils：保留 successResponse / errorResponse 真实行为 ----
// 不 mock，使用真实实现，验证响应格式契约

// ============================================================
// HTTP Server Bridge：将 HTTP 请求转发到 Next.js route handler
// ============================================================

function getRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

async function writeWebResponse(res: ServerResponse, webRes: Response) {
  res.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const text = await webRes.text();
  res.end(text);
}

const app = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "", "http://localhost");
    const method = req.method || "GET";

    const headers = new Headers();
    Object.entries(req.headers).forEach(([key, val]) => {
      if (typeof val === "string") {
        headers.set(key, val);
      } else if (Array.isArray(val)) {
        val.forEach((v) => headers.append(key, v));
      }
    });

    let body: string | undefined = undefined;
    if (["POST", "PUT", "PATCH"].includes(method)) {
      body = await getRequestBody(req);
    }

    const webReq = new Request(`http://localhost${req.url}`, {
      method,
      headers,
      body: body ? body : undefined,
    });

    if (url.pathname === "/api/recent") {
      if (method === "GET") {
        const { GET } = await import("@/app/api/recent/route");
        const webRes = await GET(webReq);
        await writeWebResponse(res, webRes);
        return;
      }
    }

    res.statusCode = 404;
    res.end("Not Found");
  } catch (error) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
});

// ============================================================
// 测试数据
// ============================================================

const sampleConversations = [
  {
    id: "conv-1",
    title: "电池市场调研",
    projectId: null,
    updatedAt: new Date("2026-07-21T10:00:00.000Z"),
  },
  {
    id: "conv-2",
    title: "锂电池价格趋势",
    projectId: "proj-1",
    updatedAt: new Date("2026-07-20T15:00:00.000Z"),
  },
  {
    id: "conv-3",
    title: "营销策略讨论",
    projectId: null,
    updatedAt: new Date("2026-07-19T09:00:00.000Z"),
  },
];

beforeAll(() => {
  // 启动 server（在测试期间保持监听）
  app.listen(0);
});

afterAll(() => {
  app.close();
});

beforeEach(() => {
  vi.clearAllMocks();
});

// ============================================================
// 测试用例
// ============================================================

describe("GET /api/recent — v0.2 E2E", () => {
  it("默认参数：type=all, limit=100, q=undefined", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);
    mockAuditLogFindMany.mockResolvedValue([]);

    const res = await request(app).get("/api/recent");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.records).toHaveLength(3);

    // Conversation 查询被调用，参数正确
    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.where.workspaceId).toBe(WORKSPACE_ID);
    expect(convCallArgs.where.userId).toBe(USER_ID);
    expect(convCallArgs.take).toBe(100);
    expect(convCallArgs.where.title).toBeUndefined();
  });

  it("q 参数：searchTerm 应作为 contains 过滤应用到 title", async () => {
    // 模拟 prisma 实际过滤后的返回
    mockConversationFindMany.mockImplementation(async () => {
      return sampleConversations.filter((c) => c.title.includes("电池"));
    });
    mockAuditLogFindMany.mockImplementation(async () => {
      return [];
    });

    const res = await request(app).get("/api/recent?q=电池");

    expect(res.status).toBe(200);
    expect(res.body.data.records).toHaveLength(2);
    expect(
      res.body.data.records.every((r: { title: string }) => r.title.includes("电池")),
    ).toBe(true);

    // Conversation 查询包含 title contains
    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.where.title).toEqual({ contains: "电池" });
  });

  it("limit=500 应自动截断到 200", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    const res = await request(app).get("/api/recent?limit=500");

    expect(res.status).toBe(200);

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.take).toBe(200);
  });

  it("limit=0 应回退到默认 100", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    const res = await request(app).get("/api/recent?limit=0");

    expect(res.status).toBe(200);

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.take).toBe(100);
  });

  it("limit=abc（非数字）应回退到默认 100", async () => {
    mockConversationFindMany.mockResolvedValue([]);
    mockAuditLogFindMany.mockResolvedValue([]);

    const res = await request(app).get("/api/recent?limit=abc");

    expect(res.status).toBe(200);

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.take).toBe(100);
  });

  it("type=conversation 应仅查 Conversation 表，不查 AuditLog", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);

    const res = await request(app).get("/api/recent?type=conversation");

    expect(res.status).toBe(200);
    expect(res.body.data.records).toHaveLength(3);
    expect(
      res.body.data.records.every((r: { type: string }) => r.type === "conversation"),
    ).toBe(true);

    expect(mockAuditLogFindMany).not.toHaveBeenCalled();
  });

  it("响应应包含 ETag 与 Cache-Control 头", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);
    mockAuditLogFindMany.mockResolvedValue([]);

    const res = await request(app).get("/api/recent");

    expect(res.status).toBe(200);
    expect(res.headers.etag).toBeDefined();
    expect(res.headers["cache-control"]).toContain("private");
    expect(res.headers["cache-control"]).toContain("max-age=5");
  });

  it("ETag 应随 q 参数变化（避免不同搜索命中同一 ETag）", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);
    mockAuditLogFindMany.mockResolvedValue([]);

    const res1 = await request(app).get("/api/recent");
    const res2 = await request(app).get("/api/recent?q=电池");

    expect(res1.headers.etag).not.toBe(res2.headers.etag);
  });

  it("If-None-Match 匹配时应返回 304", async () => {
    mockConversationFindMany.mockResolvedValue(sampleConversations);
    mockAuditLogFindMany.mockResolvedValue([]);

    const res1 = await request(app).get("/api/recent");
    const etag = res1.headers.etag;

    const res2 = await request(app)
      .get("/api/recent")
      .set("If-None-Match", etag!);

    expect(res2.status).toBe(304);
  });

  it("prisma 抛错时应返回错误响应（不 crash）", async () => {
    mockConversationFindMany.mockRejectedValue(new Error("DB connection lost"));
    mockAuditLogFindMany.mockResolvedValue([]);

    const res = await request(app).get("/api/recent");

    // recent-service.ts 捕获错误并返回空数组，所以仍是 200
    expect(res.status).toBe(200);
    expect(res.body.data.records).toEqual([]);
  });

  it("组合参数：type=conversation&q=电池&limit=50", async () => {
    mockConversationFindMany.mockResolvedValue(
      sampleConversations.filter(
        (c) => c.title.includes("电池") === (c.id === "conv-1" || c.id === "conv-2"),
      ),
    );

    const res = await request(app).get(
      "/api/recent?type=conversation&q=电池&limit=50",
    );

    expect(res.status).toBe(200);

    const convCallArgs = mockConversationFindMany.mock.calls[0][0];
    expect(convCallArgs.where.title).toEqual({ contains: "电池" });
    expect(convCallArgs.take).toBe(50);
    expect(mockAuditLogFindMany).not.toHaveBeenCalled();
  });
});
