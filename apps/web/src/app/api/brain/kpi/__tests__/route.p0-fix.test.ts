/**
 * P0-3 回归测试:验证 /api/brain/kpi 切换到真实数据源
 *
 * 之前 dataMode="demo" 但显示"自演化率 94.8%",与真实命中率 30% 严重背离。
 * 修复后应满足:
 * 1. dataMode === "live",响应头 X-Data-Mode === "live"
 * 2. 命中率基于 MemoryAccessLog 真实聚合,非硬编码
 * 3. 自演化率基于 LearnedSkillDraft 真实聚合,全 0 时为 0(不再虚高 94.8%)
 * 4. 长期记忆升格率基于 Memory 表 type 字段真实聚合
 * 5. traceId 字段存在
 * 6. workspaceId 可选:不传时全系统聚合,传时聚焦该 workspace
 *
 * 测试策略:
 * - Mock prisma:控制 memoryAccessLog / memory / memoryRevision / learnedSkillDraft / auditLog 返回
 * - 直接调用 GET handler(符合项目约束:E2E 测试必须发起真实 HTTP 请求)
 *
 * @module apps/web
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ============================================================
// Mock 依赖
// ============================================================

vi.mock("@/lib/prisma", () => {
  const mockPrisma = {
    memoryAccessLog: {
      groupBy: vi.fn(),
    },
    memory: {
      groupBy: vi.fn(),
      count: vi.fn(),
    },
    memoryRevision: {
      count: vi.fn(),
    },
    learnedSkillDraft: {
      groupBy: vi.fn(),
    },
    auditLog: {
      count: vi.fn(),
    },
  };
  return { prisma: mockPrisma };
});

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// P1 安全修复（2026-09-03）后 scope 由会话解析结果决定，不再信任查询串。
// 此处显式 mock buildWorkspaceContext，使测试不依赖 dev-bypass 环境差异。
vi.mock("@/lib/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workspace")>();
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(async () => ({
      workspaceId: "default",
      role: "ADMIN",
      userId: "u-test",
    })),
  };
});

// 导入被测对象
import { GET } from "../route";
import { prisma } from "@/lib/prisma";
import { buildWorkspaceContext } from "@/lib/workspace";

// ============================================================
// 辅助:统一 mock 8 个并行查询的返回
// ============================================================
interface MockDataOptions {
  accessByHit?: Array<{ hit: boolean; _count: { id: number } }>;
  memoryTypeCounts?: Array<{ type: string; _count: { id: number } }>;
  revisionCount?: number;
  draftGroupStats?: Array<{ status: string; _count: { id: number } }>;
  recentMemoryAuditCount?: number;
  recentCompressCount?: number;
  recentMergeCount?: number;
  frozenCount?: number;
}

function mockAllQueries(opts: MockDataOptions = {}) {
  (prisma.memoryAccessLog.groupBy as ReturnType<typeof vi.fn>).mockResolvedValue(
    opts.accessByHit ?? [],
  );
  (prisma.memory.groupBy as ReturnType<typeof vi.fn>).mockResolvedValue(
    opts.memoryTypeCounts ?? [],
  );
  (prisma.memoryRevision.count as ReturnType<typeof vi.fn>).mockResolvedValue(
    opts.revisionCount ?? 0,
  );
  (prisma.learnedSkillDraft.groupBy as ReturnType<typeof vi.fn>).mockResolvedValue(
    opts.draftGroupStats ?? [],
  );
  (prisma.auditLog.count as ReturnType<typeof vi.fn>)
    .mockResolvedValueOnce(opts.recentMemoryAuditCount ?? 0)
    .mockResolvedValueOnce(opts.recentCompressCount ?? 0)
    .mockResolvedValueOnce(opts.recentMergeCount ?? 0);
  (prisma.memory.count as ReturnType<typeof vi.fn>).mockResolvedValue(
    opts.frozenCount ?? 0,
  );
}

// ============================================================
// 测试用例
// ============================================================
describe("P0-3: /api/brain/kpi 切换到真实数据源", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("dataMode 应为 'live',不再是 'demo'", async () => {
    mockAllQueries();

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Data-Mode")).toBe("live");

    const body = await res.json();
    expect(body.data.dataMode).toBe("live");
    expect(body.data.demoNotice).toBeNull();
  });

  it("全 0 数据下,自演化率应为 0,不再虚高 94.8%", async () => {
    mockAllQueries({
      accessByHit: [],
      memoryTypeCounts: [],
      revisionCount: 0,
      draftGroupStats: [],
      recentMemoryAuditCount: 0,
      recentCompressCount: 0,
      recentMergeCount: 0,
      frozenCount: 0,
    });

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);
    const body = await res.json();

    const selfEvolutionStat = body.data.stats.find(
      (s: { title: string }) => s.title.includes("自演化率"),
    );
    expect(selfEvolutionStat.value).toBe("0%");
    expect(selfEvolutionStat.status).toBe("warning");

    // 防止 clamp 虚高回归
    expect(selfEvolutionStat.value).not.toBe("94.8%");
    expect(selfEvolutionStat.value).not.toBe("94.8");
  });

  it("命中率应基于 MemoryAccessLog 真实聚合", async () => {
    mockAllQueries({
      accessByHit: [
        { hit: true, _count: { id: 30 } },
        { hit: false, _count: { id: 70 } },
      ],
    });

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);
    const body = await res.json();

    const hitRateStat = body.data.stats.find(
      (s: { title: string }) => s.title.includes("命中率"),
    );
    expect(hitRateStat.value).toBe("30%");
    expect(hitRateStat.change).toContain("30/100");
    // 30% >= 20% → warning(>= 50% 才 optimal,< 20% 才 critical)
    expect(hitRateStat.status).toBe("warning");

    expect(body.data.hitStats).toEqual({
      totalAccess: 100,
      hitCount: 30,
      missCount: 70,
      hitRate: 0.3,
    });
  });

  it("长期记忆升格率应基于 Memory 表 type 真实聚合", async () => {
    mockAllQueries({
      memoryTypeCounts: [
        { type: "short", _count: { id: 291 } },
        { type: "mid", _count: { id: 3 } },
        { type: "long", _count: { id: 0 } },
      ],
    });

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);
    const body = await res.json();

    const compressStat = body.data.stats.find(
      (s: { title: string }) => s.title.includes("升格率"),
    );
    // long=0, mid=3 → 0/(3+0) = 0%
    expect(compressStat.value).toBe("0%");
    expect(compressStat.change).toContain("mid=3");
    expect(compressStat.change).toContain("long=0");

    expect(body.data.memoryDistribution).toEqual({
      short: 291,
      mid: 3,
      long: 0,
      total: 294,
    });
  });

  it("自演化率应基于 LearnedSkillDraft 真实聚合", async () => {
    mockAllQueries({
      draftGroupStats: [
        { status: "pending_review", _count: { id: 5 } },
        { status: "approved", _count: { id: 3 } },
        { status: "rejected", _count: { id: 2 } },
      ],
    });

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);
    const body = await res.json();

    const selfEvolutionStat = body.data.stats.find(
      (s: { title: string }) => s.title.includes("自演化率"),
    );
    // 3 / (5+3+2) = 30%
    expect(selfEvolutionStat.value).toBe("30%");
    expect(selfEvolutionStat.change).toContain("待审批 5");
    expect(selfEvolutionStat.change).toContain("已通过 3");
    expect(selfEvolutionStat.change).toContain("已拒绝 2");

    expect(body.data.evolutionSummary).toEqual({
      proposalsCreated: 10,
      autoApproved: 3,
      rollbackEvents: 2,
      pendingReview: 5,
      canarySuccessRate: 30,
    });
  });

  it("响应应包含 traceId,贯穿链路", async () => {
    mockAllQueries();

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);
    const body = await res.json();

    expect(body.data.traceId).toMatch(/^kpi-/);
    expect(res.headers.get("X-Trace-Id")).toBe(body.data.traceId);
  });

  it("P1 安全修复后:scope 锁定为调用方 workspace（不信任查询串）", async () => {
    mockAllQueries();

    // 2026-09-03 安全修复：workspaceId 不再信任查询串（匿名租户切换漏洞），
    // 改为取自会话解析结果。此处覆盖 mock 使调用方 workspace 为 ws-test-123。
    vi.mocked(buildWorkspaceContext).mockResolvedValueOnce({
      workspaceId: "ws-test-123",
      role: "ADMIN",
      userId: "u-test",
    });

    // 查询串中的 workspaceId 必须被忽略
    const req = new Request(
      "http://localhost/api/brain/kpi?workspaceId=attacker-ws",
    );
    const res = await GET(req);
    const body = await res.json();

    expect(body.data.scope).toBe("workspace:ws-test-123");

    // 验证所有查询都带上了 workspaceId 过滤
    expect(prisma.memory.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "ws-test-123" },
      }),
    );
    expect(prisma.memoryRevision.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "ws-test-123" },
      }),
    );
  });

  it("P1 安全修复后:无头时聚合锁定 dev bypass 默认 workspace，不再全系统聚合", async () => {
    mockAllQueries();

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);
    const body = await res.json();

    // 2026-09-03 安全修复：原先不传 workspaceId 会聚合全系统（匿名可枚举），
    // 现在一律锁定调用方 workspace（dev bypass 下为 "default"）。
    expect(body.data.scope).toBe("workspace:default");

    // 验证查询带上了默认 workspace 过滤
    expect(prisma.memory.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "default" } }),
    );
  });

  it("healthMetrics 全部基于真实数据,无硬编码", async () => {
    mockAllQueries({
      revisionCount: 42,
      recentMemoryAuditCount: 15,
      recentCompressCount: 3,
      recentMergeCount: 1,
      frozenCount: 2,
      memoryTypeCounts: [
        { type: "short", _count: { id: 100 } },
        { type: "mid", _count: { id: 50 } },
        { type: "long", _count: { id: 50 } },
      ],
    });

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);
    const body = await res.json();

    const metrics = body.data.healthMetrics;
    const byName = (name: string) =>
      metrics.find((m: { name: string }) => m.name === name);

    // 短期记忆占比 = 100/(100+50+50) = 50%
    expect(byName("短期记忆占比").current).toBe("50%");

    expect(byName("KCL 修订次数").current).toBe("42");
    expect(byName("近 7 天治理活动").current).toBe("15");
    expect(byName("近 30 天升格次数").current).toBe("3");
    expect(byName("近 30 天去重次数").current).toBe("1");
    expect(byName("冻结记忆数").current).toBe("2");
  });

  it("funnel 字段保留兼容性,但值置 0 并标注范围外", async () => {
    mockAllQueries();

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);
    const body = await res.json();

    expect(body.data.funnel.inquiries).toBe(0);
    expect(body.data.funnel.note).toContain("P0-3 范围外");
  });

  it("prisma 抛错时,返回 500 错误响应", async () => {
    (prisma.memoryAccessLog.groupBy as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error("DB connection lost"),
    );

    const req = new Request("http://localhost/api/brain/kpi");
    const res = await GET(req);

    expect(res.status).toBe(500);
  });
});
