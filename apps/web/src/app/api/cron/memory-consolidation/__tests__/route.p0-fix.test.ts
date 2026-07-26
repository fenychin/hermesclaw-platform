/**
 * P0-1 回归测试:验证 /api/cron/memory-consolidation 死代码激活
 *
 * 之前 MemoryService.compressMemories 与 mergeDuplicateMemories 是死代码
 * (仅测试调用,生产无调用),长期记忆永远为 0,无法实现"越用越懂用户"。
 *
 * 本测试验证:
 * 1. 鉴权:无 Bearer 或错误 Bearer 返回 401
 * 2. 正确鉴权下,端点能成功响应 200 + summary
 * 3. summary 包含 traceId(贯穿全链路)
 * 4. summary 包含 compressAttempts/mergeAttempts 等关键字段
 * 5. AuditLog 写入(maintenance.memory-consolidation.*)
 *
 * 测试策略:
 * - Mock prisma:控制 workspace/记忆数据分布
 * - Mock MemoryService:验证 compressMemories / mergeDuplicateMemories 被调用
 * - Mock writeAuditLog:验证审计写入
 * - 发起真实 HTTP 请求(直接调用 GET handler,符合项目约束)
 *
 * @module apps/web
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ============================================================
// Mock 依赖
// ============================================================

const mockCompressMemories = vi.fn();
const mockMergeDuplicateMemories = vi.fn();
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    memory: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/server/memory-service", () => ({
  MemoryService: {
    compressMemories: (...args: unknown[]) => mockCompressMemories(...args),
    mergeDuplicateMemories: (...args: unknown[]) => mockMergeDuplicateMemories(...args),
  },
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// ============================================================
// 导入被测对象(在 mock 之后)
// ============================================================
import { GET } from "../route";
import { prisma } from "@/lib/prisma";

// ============================================================
// 测试用例
// ============================================================
describe("P0-1: /api/cron/memory-consolidation 死代码激活回归测试", () => {
  const originalEnv = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = "test-cron-secret";
  });

  afterEach(() => {
    process.env.CRON_SECRET = originalEnv;
  });

  it("无 Authorization 头应返回 401", async () => {
    const req = new Request("http://localhost/api/cron/memory-consolidation", {
      method: "GET",
    });
    const res = await GET(req);

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("UNAUTHORIZED");
  });

  it("错误 Bearer 应返回 401", async () => {
    const req = new Request("http://localhost/api/cron/memory-consolidation", {
      method: "GET",
      headers: { Authorization: "Bearer wrong-secret" },
    });
    const res = await GET(req);

    expect(res.status).toBe(401);
  });

  it("正确 Bearer + 无活跃 mid/long 记忆 → 200 + 空汇总,不调用 compress/merge", async () => {
    (prisma.memory.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const req = new Request("http://localhost/api/cron/memory-consolidation", {
      method: "GET",
      headers: { Authorization: "Bearer test-cron-secret" },
    });
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.traceId).toMatch(/^cron-mem-consolid-\d+-/);
    expect(body.data.workspacesScanned).toBe(0);
    expect(body.data.compressAttempts).toBe(0);
    expect(body.data.mergeAttempts).toBe(0);

    // 关键断言:无记忆时不调用 compress/merge
    expect(mockCompressMemories).not.toHaveBeenCalled();
    expect(mockMergeDuplicateMemories).not.toHaveBeenCalled();

    // 仍需写完成 AuditLog
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "maintenance.memory-consolidation.completed",
        riskLevel: "low",
      }),
    );
  });

  it("有 mid 记忆 → 应调用 compressMemories,激活死代码", async () => {
    // 第一次 findMany(mid) 返回 1 个 workspace+project
    // 第二次 findMany(long) 返回空
    (prisma.memory.findMany as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        { workspaceId: "ws-1", projectId: "proj-1" },
      ])
      .mockResolvedValueOnce([]);

    mockCompressMemories.mockResolvedValue({ id: "long-new-1" });

    const req = new Request("http://localhost/api/cron/memory-consolidation", {
      method: "GET",
      headers: { Authorization: "Bearer test-cron-secret" },
    });
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.workspacesScanned).toBe(1);
    expect(body.data.compressAttempts).toBe(1);
    expect(body.data.compressSuccesses).toBe(1);
    expect(body.data.mergeAttempts).toBe(0); // 无 long 记忆,不尝试 merge

    // 关键断言:compressMemories 被调用,死代码已激活
    expect(mockCompressMemories).toHaveBeenCalledWith(
      "ws-1",
      "proj-1",
      "system:cron-memory-consolidation",
    );
  });

  it("有 long 记忆 → 应调用 mergeDuplicateMemories,激活死代码", async () => {
    (prisma.memory.findMany as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([]) // mid
      .mockResolvedValueOnce([{ workspaceId: "ws-1" }]); // long

    mockMergeDuplicateMemories.mockResolvedValue([{ id: "long-merged-1" }]);

    const req = new Request("http://localhost/api/cron/memory-consolidation", {
      method: "GET",
      headers: { Authorization: "Bearer test-cron-secret" },
    });
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.workspacesScanned).toBe(1);
    expect(body.data.mergeAttempts).toBe(1);
    expect(body.data.mergeSuccesses).toBe(1);
    expect(body.data.compressAttempts).toBe(0);

    expect(mockMergeDuplicateMemories).toHaveBeenCalledWith(
      "ws-1",
      "system:cron-memory-consolidation",
    );
  });

  it("compressMemories 抛错 → 失败隔离,继续 merge,写 partial AuditLog", async () => {
    (prisma.memory.findMany as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        { workspaceId: "ws-1", projectId: "proj-1" },
      ])
      .mockResolvedValueOnce([{ workspaceId: "ws-1" }]);

    mockCompressMemories.mockRejectedValue(new Error("LLM 调用失败"));
    mockMergeDuplicateMemories.mockResolvedValue([{ id: "long-merged-1" }]);

    const req = new Request("http://localhost/api/cron/memory-consolidation", {
      method: "GET",
      headers: { Authorization: "Bearer test-cron-secret" },
    });
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.compressSuccesses).toBe(0);
    expect(body.data.mergeSuccesses).toBe(1); // merge 仍执行
    expect(body.data.errors).toHaveLength(1);
    expect(body.data.errors[0].phase).toBe("compress");
    expect(body.data.errors[0].error).toContain("LLM 调用失败");

    // partial AuditLog riskLevel = medium
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "maintenance.memory-consolidation.partial",
        riskLevel: "medium",
      }),
    );
  });

  it("AuditLog contextSnapshot 包含 traceId,贯穿全链路", async () => {
    (prisma.memory.findMany as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const req = new Request("http://localhost/api/cron/memory-consolidation", {
      method: "GET",
      headers: { Authorization: "Bearer test-cron-secret" },
    });
    const res = await GET(req);
    const body = await res.json();
    const traceId = body.data.traceId;

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        targetId: traceId,
        contextSnapshot: expect.objectContaining({ traceId }),
      }),
    );
  });

  it("workspaceResults 限制 ≤ 50 条,避免响应膨胀", async () => {
    // 造 60 个 workspace,每个 1 条 mid 记忆
    const midData = Array.from({ length: 60 }, (_, i) => ({
      workspaceId: `ws-${i}`,
      projectId: `proj-${i}`,
    }));
    (prisma.memory.findMany as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(midData)
      .mockResolvedValueOnce([]);

    mockCompressMemories.mockResolvedValue({ id: "long-new" });

    const req = new Request("http://localhost/api/cron/memory-consolidation", {
      method: "GET",
      headers: { Authorization: "Bearer test-cron-secret" },
    });
    const res = await GET(req);
    const body = await res.json();

    expect(body.data.workspacesScanned).toBe(60);
    expect(body.data.workspaceResults.length).toBeLessThanOrEqual(50);
    expect(body.data.workspacesInResponse).toBe(50);
  });
});
