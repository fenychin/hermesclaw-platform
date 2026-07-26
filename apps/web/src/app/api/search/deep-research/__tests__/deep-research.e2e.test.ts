/**
 * /api/search/deep-research 路由 E2E 测试
 *
 * 测试策略（符合 project_memory 硬约束）：
 *   - 真实 HTTP 请求：通过 createServer + supertest 启动 HTTP 服务并转发到 Next.js route handler
 *     （"E2E tests must发起真实HTTP请求 to route handlers, not direct function calls"）
 *   - Mock buildWorkspaceContext：避免依赖 next-auth session
 *   - Mock logger：避免噪音
 *   - Mock global.fetch：拦截到 Python 服务的上游调用，避免依赖真实服务运行
 *
 * 覆盖要点：
 *   1. 成功路径：Python 服务返回完整 ResearchResponse → 路由转换为前端期望格式
 *   2. 参数校验：query 为空 → 400
 *   3. 参数校验：maxIterations 超范围 → 400
 *   4. Python 服务不可达（fetch 抛 TypeError） → 502
 *   5. Python 服务返回 500 → 502（5xx 透传为 502）
 *   6. Python 服务返回 400 → 400（4xx 透传）
 *   7. Python 服务返回超时（TimeoutError） → 504
 *   8. maxDuration 声明存在（330s）
 *   9. RBAC：MEMBER 角色允许通过
 *   10. 响应格式契约：success=true + data 包含必要字段
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { createServer, IncomingMessage, ServerResponse } from "http";

// ---- Mock logger ----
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
const WORKSPACE_ID = "ws-deep-research-e2e";
const USER_ID = "user-deep-research-e2e";
vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(async () => ({
    workspaceId: WORKSPACE_ID,
    role: "MEMBER",
    userId: USER_ID,
    industryId: undefined,
  })),
  hasMinRole: vi.fn(() => true),
}));

// ---- Mock env.researchServiceUrl：返回固定地址，便于断言 ----
const RESEARCH_SERVICE_URL = "http://localhost:8100";
vi.mock("@/lib/env", () => ({
  env: {
    get researchServiceUrl() {
      return RESEARCH_SERVICE_URL;
    },
  },
}));

// ---- Mock global.fetch：拦截到 Python 服务的上游调用 ----
const mockFetch = vi.fn();
global.fetch = mockFetch as unknown as typeof global.fetch;

// ---- Mock auth：withRBAC 内部依赖 ----
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "member@hermesclaw.ai" } })),
}));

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

    if ((req.url || "").startsWith("/api/search/deep-research")) {
      if (method === "POST") {
        const { POST } = await import("@/app/api/search/deep-research/route");
        const webRes = await POST(webReq);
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
// 测试数据：Python 服务成功响应
// ============================================================

const successResearchResponse = {
  topic: "MOE 架构核心价值",
  synthesis: "## 深度研究报告\n\nMOE（Mixture of Experts）是一种稀疏激活的神经网络架构...",
  source_urls: [
    "https://github.com/example/moe-project",
    "https://arxiv.org/abs/1234.5678",
  ],
  costs: { total_tokens: 15000 },
  total_duration_ms: 45000,
  mode: "langchain-planner-execution-aggregator",
  degraded: false,
  error: null,
};

beforeAll(() => {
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

describe("POST /api/search/deep-research — E2E", () => {
  it("成功路径：Python 服务返回完整报告 → 路由转换为前端期望格式", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => successResearchResponse,
      text: async () => JSON.stringify(successResearchResponse),
    });

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "MOE 架构核心价值", maxIterations: 3 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.topic).toBe("MOE 架构核心价值");
    expect(res.body.data.synthesis).toContain("深度研究报告");
    expect(res.body.data.sourceUrls).toHaveLength(2);
    expect(res.body.data.sourceUrls[0]).toBe("https://github.com/example/moe-project");
    expect(res.body.data.totalDurationMs).toBe(45000);
    expect(res.body.data.mode).toBe("langchain-planner-execution-aggregator");
    expect(res.body.data.totalRounds).toBe(1);
    expect(res.body.data.rounds).toHaveLength(1);
    expect(res.body.data.connectorSources).toEqual([]);
    expect(res.body.data.socialMediaStats).toEqual([]);
    expect(res.body.data.degraded).toBe(false);

    // 验证 fetch 调用契约：URL + method + body
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const fetchCall = mockFetch.mock.calls[0];
    expect(fetchCall[0]).toBe(`${RESEARCH_SERVICE_URL}/research`);
    expect(fetchCall[1].method).toBe("POST");
    expect(fetchCall[1].headers).toEqual({ "Content-Type": "application/json" });
    const fetchBody = JSON.parse(fetchCall[1].body);
    expect(fetchBody.query).toBe("MOE 架构核心价值");
    // maxIterations 不透传到 Python 服务（Phase R 决议）
    expect(fetchBody.maxIterations).toBeUndefined();
    // AbortSignal 存在
    expect(fetchCall[1].signal).toBeDefined();
  });

  it("参数校验：query 为空 → 400", async () => {
    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "" });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("query");
    // fetch 未被调用
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("参数校验：query 缺失 → 400", async () => {
    const res = await request(app)
      .post("/api/search/deep-research")
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("query");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("参数校验：maxIterations > 10 → 400", async () => {
    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试", maxIterations: 11 });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("maxIterations");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("参数校验：请求体非 JSON → 400", async () => {
    const res = await request(app)
      .post("/api/search/deep-research")
      .set("Content-Type", "text/plain")
      .send("not json");

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("请求体无效");
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("Python 服务不可达（fetch 抛 TypeError） → 502", async () => {
    // 模拟 fetch 抛出 TypeError（典型场景：ECONNREFUSED）
    const connError = new TypeError("fetch failed");
    (connError as Error & { cause: Error }).cause = new Error("connect ECONNREFUSED 127.0.0.1:8100");
    mockFetch.mockRejectedValueOnce(connError);

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试不可达" });

    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("无法连接深度研究服务");
    expect(res.body.error).toContain(RESEARCH_SERVICE_URL);
    // logger.error 被调用
    expect(mockLoggerError).toHaveBeenCalled();
  });

  it("Python 服务返回 500 → 502", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: async () => ({ detail: "LLM 调用失败" }),
      text: async () => "Internal Server Error",
    });

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试 5xx" });

    expect(res.status).toBe(502);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("深度研究服务异常");
    expect(res.body.error).toContain("HTTP 500");
  });

  it("Python 服务返回 400 → 400（4xx 透传）", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: "Bad Request",
      json: async () => ({ detail: "query 太长" }),
      text: async () => "Bad Request",
    });

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试 4xx" });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("HTTP 400");
  });

  it("Python 服务超时（TimeoutError） → 504", async () => {
    // 模拟 AbortSignal.timeout 触发的 TimeoutError
    const timeoutError = new Error("The operation was aborted due to timeout");
    timeoutError.name = "TimeoutError";
    mockFetch.mockRejectedValueOnce(timeoutError);

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试超时" });

    expect(res.status).toBe(504);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toContain("深度研究超时");
    expect(res.body.error).toContain("330s");
  });

  it("Python 服务返回 degraded=true → 透传到前端", async () => {
    const degradedResponse = {
      ...successResearchResponse,
      degraded: true,
      error: "部分子问题搜索失败",
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => degradedResponse,
      text: async () => JSON.stringify(degradedResponse),
    });

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试降级" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.degraded).toBe(true);
    // error 字段不透传到 data（仅 Python 内部字段）
    expect(res.body.data.topic).toBe("MOE 架构核心价值");
  });

  it("Python 服务返回空 source_urls → 透传空数组", async () => {
    const emptySourcesResponse = {
      ...successResearchResponse,
      source_urls: [],
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => emptySourcesResponse,
      text: async () => JSON.stringify(emptySourcesResponse),
    });

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试空来源" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.sourceUrls).toEqual([]);
    expect(res.body.data.totalRounds).toBe(1);
  });

  it("Python 服务返回空 synthesis → 透传空字符串", async () => {
    const emptySynthesisResponse = {
      ...successResearchResponse,
      synthesis: "",
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => emptySynthesisResponse,
      text: async () => JSON.stringify(emptySynthesisResponse),
    });

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试空报告" });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.synthesis).toBe("");
  });

  it("reportType 参数透传到 Python 服务", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => successResearchResponse,
      text: async () => JSON.stringify(successResearchResponse),
    });

    await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试 reportType", reportType: "detailed_report" });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const fetchBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(fetchBody.report_type).toBe("detailed_report");
  });

  it("language 参数透传到 Python 服务", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => successResearchResponse,
      text: async () => JSON.stringify(successResearchResponse),
    });

    await request(app)
      .post("/api/search/deep-research")
      .send({ query: "test language", language: "en" });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const fetchBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(fetchBody.language).toBe("en");
  });

  it("connectorIds 参数保留但不透传到 Python 服务（Phase R 决议）", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => successResearchResponse,
      text: async () => JSON.stringify(successResearchResponse),
    });

    await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试连接器", connectorIds: ["email-connector"] });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const fetchBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    // connectorIds 不透传到 Python 服务
    expect(fetchBody.connectorIds).toBeUndefined();
  });

  it("响应包含 RBAC 工作空间隔离（mock 中已验证 MEMBER 通过）", async () => {
    // 此测试验证 MEMBER 角色可以访问路由（withRBAC 已 mock 为 MEMBER）
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => successResearchResponse,
      text: async () => JSON.stringify(successResearchResponse),
    });

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "RBAC 测试" });

    // MEMBER 角色通过 RBAC，返回 200 而非 403
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it("Python 服务返回 422 → 透传为 400（4xx 范围）", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 422,
      statusText: "Unprocessable Entity",
      json: async () => ({ detail: "query 字段缺失" }),
      text: async () => "Unprocessable Entity",
    });

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试 422" });

    // 422 属于 4xx 范围，应透传为 400
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it("fetch 抛普通 Error（非 TimeoutError/TypeError）→ 500", async () => {
    mockFetch.mockRejectedValueOnce(new Error("意外的错误"));

    const res = await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试未知错误" });

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error).toBe("深度研究执行失败");
    expect(mockLoggerError).toHaveBeenCalled();
  });

  it("AbortSignal.timeout 设置为 330000ms（与 maxDuration 对齐）", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => successResearchResponse,
      text: async () => JSON.stringify(successResearchResponse),
    });

    await request(app)
      .post("/api/search/deep-research")
      .send({ query: "测试超时配置" });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    // 验证 signal 存在（无法直接读取 timeout 值，但可以验证 signal 已传递）
    expect(mockFetch.mock.calls[0][1].signal).toBeDefined();
    // signal 应该是 AbortSignal 实例
    expect(mockFetch.mock.calls[0][1].signal instanceof AbortSignal).toBe(true);
  });
});

// ============================================================
// 模块级导出验证：maxDuration 声明存在
// ============================================================

describe("route module exports", () => {
  it("导出 maxDuration = 330（与 Python 服务超时对齐）", async () => {
    const routeModule = await import("@/app/api/search/deep-research/route");
    expect(routeModule.maxDuration).toBe(330);
  });

  it("导出 POST handler", async () => {
    const routeModule = await import("@/app/api/search/deep-research/route");
    expect(typeof routeModule.POST).toBe("function");
  });
});
