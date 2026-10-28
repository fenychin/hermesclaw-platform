/**
 * 受邀用户总览聚合服务测试（2026-10-25，阶段三）
 *
 * 覆盖：
 *   1. maskEmailForDisplay 掩码规则（P3-S1：保域名 + local 前 2 字符）
 *   2. getInviteUsersOverview 行映射：默认掩码 / revealEmail 明文
 *   3. 绑定 + 注册账号 + 候补来源 enrichment
 *   4. summary 聚合统计
 *   5. buildInviteUsersCsv：BOM、表头、转义、掩码回退
 *
 * 红线：默认（revealEmail=false）时任何行不得携带明文 email 字段。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const prismaMock = vi.hoisted(() => ({
  $transaction: vi.fn(),
  inviteToken: {
    count: vi.fn(),
    groupBy: vi.fn(),
    findMany: vi.fn(),
  },
  testerWorkspaceBinding: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
  waitlistEntry: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  maskEmailForDisplay,
  getInviteUsersOverview,
  buildInviteUsersCsv,
} from "../server/invite/users-overview";

const CAMPAIGN_A = {
  campaignId: "camp-a",
  name: "秋季邀约",
  status: "ACTIVE",
  archivedAt: null,
};
const CAMPAIGN_B = {
  campaignId: "camp-b",
  name: "验证邀约",
  status: "CLOSED",
  archivedAt: new Date("2026-09-05T10:56:57Z"),
};

const TOKEN_ROWS = [
  {
    tokenId: "t1",
    email: "zhangsan@example.com",
    emailFingerprint: "fp-zhang",
    status: "REDEEMED",
    expiresAt: new Date("2026-12-31T00:00:00Z"),
    createdAt: new Date("2026-08-01T08:00:00Z"),
    redeemedAt: new Date("2026-08-02T09:00:00Z"),
    revokedAt: null,
    revokedReason: null,
    campaign: CAMPAIGN_A,
    bindings: [
      {
        bindingId: "b1",
        status: "ACTIVE",
        userId: "u1",
        boundAt: new Date("2026-08-02T09:05:00Z"),
      },
    ],
  },
  {
    tokenId: "t2",
    email: "lisi@test.cn",
    emailFingerprint: "fp-lisi",
    status: "ISSUED",
    expiresAt: new Date("2026-12-31T00:00:00Z"),
    createdAt: new Date("2026-09-05T10:50:00Z"),
    redeemedAt: null,
    redeemedByUserId: null,
    revokedAt: null,
    revokedReason: null,
    campaign: CAMPAIGN_B,
    bindings: [],
  },
  {
    // 历史兑换用户（治理闭环前）：无绑定行，仅 token.redeemedByUserId 关联
    tokenId: "t3",
    email: "wangwu@corp.com",
    emailFingerprint: "fp-wangwu",
    status: "REDEEMED",
    expiresAt: new Date("2026-12-31T00:00:00Z"),
    createdAt: new Date("2026-08-10T06:00:00Z"),
    redeemedAt: new Date("2026-08-10T06:08:00Z"),
    redeemedByUserId: "u2",
    revokedAt: null,
    revokedReason: null,
    campaign: CAMPAIGN_B,
    bindings: [],
  },
];

function mockTransaction(): void {
  prismaMock.$transaction.mockImplementation(async (ops: unknown[]) => {
    return Promise.all(ops as Promise<unknown>[]);
  });
  prismaMock.inviteToken.count.mockResolvedValue(3);
  prismaMock.inviteToken.groupBy.mockResolvedValue([
    { status: "REDEEMED", _count: { _all: 2 } },
    { status: "ISSUED", _count: { _all: 1 } },
  ]);
  prismaMock.inviteToken.findMany.mockImplementation(async (args: { where?: { redeemedByUserId?: unknown } }) => {
    // 第二个 findMany = 兑换用户查询（where 带 redeemedByUserId not null）
    if (args?.where && "redeemedByUserId" in args.where) {
      return TOKEN_ROWS.filter((t) => t.redeemedByUserId).map((t) => ({ redeemedByUserId: t.redeemedByUserId }));
    }
    return TOKEN_ROWS;
  });
  prismaMock.testerWorkspaceBinding.findMany.mockResolvedValue([
    { userId: "u1", status: "ACTIVE" },
  ]);
  prismaMock.user.findMany.mockResolvedValue([
    { id: "u1", status: "ACTIVE", createdAt: new Date("2026-08-02T09:05:00Z") },
    { id: "u2", status: "ACTIVE", createdAt: new Date("2026-08-10T06:08:00Z") },
  ]);
  prismaMock.waitlistEntry.findMany.mockResolvedValue([
    {
      emailFingerprint: "fp-lisi",
      source: "CTA",
      company: "测试公司",
      status: "APPROVED",
    },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTransaction();
});

describe("maskEmailForDisplay", () => {
  it("保留 local 前 2 字符 + 域名，中段掩码", () => {
    expect(maskEmailForDisplay("fp", "zhangsan@example.com")).toBe("zh***@example.com");
  });

  it("无 @ 或空 local 返回 ***", () => {
    expect(maskEmailForDisplay("fp", "no-at-sign")).toBe("***");
    expect(maskEmailForDisplay("fp", "")).toBe("***");
  });
});

describe("getInviteUsersOverview", () => {
  it("默认（revealEmail=false）行不携带明文 email，输出掩码", async () => {
    const result = await getInviteUsersOverview({
      page: 1,
      pageSize: 200,
      revealEmail: false,
    });
    for (const row of result.rows) {
      expect(row.email).toBeUndefined();
      expect(row.maskedEmail).not.toContain("zhangsan");
    }
    expect(result.rows[0].maskedEmail).toBe("zh***@example.com");
  });

  it("revealEmail=true 时返回明文", async () => {
    const result = await getInviteUsersOverview({
      page: 1,
      pageSize: 200,
      revealEmail: true,
    });
    expect(result.rows[0].email).toBe("zhangsan@example.com");
    expect(result.rows[1].email).toBe("lisi@test.cn");
  });

  it("绑定 / 注册账号 / 候补来源正确 enrichment", async () => {
    const result = await getInviteUsersOverview({
      page: 1,
      pageSize: 200,
      revealEmail: false,
    });
    const [a, b, c] = result.rows;
    // t1：有绑定 + 注册账号
    expect(a.bindingId).toBe("b1");
    expect(a.bindingStatus).toBe("ACTIVE");
    expect(a.userId).toBe("u1");
    expect(a.userStatus).toBe("ACTIVE");
    expect(a.userCreatedAt).toBe(new Date("2026-08-02T09:05:00Z").toISOString());
    // t2：无绑定，未注册
    expect(b.bindingId).toBeNull();
    expect(b.userId).toBeNull();
    expect(b.userStatus).toBeNull();
    // t3：历史兑换用户 —— 无绑定行，经 token.redeemedByUserId 关联注册账号
    expect(c.bindingId).toBeNull();
    expect(c.userId).toBe("u2");
    expect(c.userStatus).toBe("ACTIVE");
    // 候补来源按指纹关联
    expect(b.waitlistSource).toBe("CTA");
    expect(b.waitlistCompany).toBe("测试公司");
    expect(a.waitlistSource).toBeNull();
  });

  it("summary 聚合与分页元数据", async () => {
    const result = await getInviteUsersOverview({
      page: 1,
      pageSize: 200,
      revealEmail: false,
    });
    expect(result.summary.total).toBe(3);
    expect(result.summary.byTokenStatus).toEqual({ REDEEMED: 2, ISSUED: 1 });
    expect(result.summary.registeredAccounts).toBe(2);
    expect(result.summary.boundActive).toBe(1);
    expect(result.summary.boundRevoked).toBe(0);
    expect(result.pagination).toEqual({
      page: 1,
      pageSize: 200,
      total: 3,
      totalPages: 1,
    });
  });

  it("campaign 过滤条件透传到查询", async () => {
    await getInviteUsersOverview({
      campaignId: "camp-a",
      tokenStatus: "REDEEMED",
      page: 1,
      pageSize: 200,
      revealEmail: false,
    });
    const whereArg = prismaMock.inviteToken.count.mock.calls[0][0];
    expect(whereArg).toEqual({ where: { campaignId: "camp-a", status: "REDEEMED" } });
  });
});

describe("buildInviteUsersCsv", () => {
  it("含 BOM 与中文表头，掩码回退（revealEmail=false）", async () => {
    const result = await getInviteUsersOverview({
      page: 1,
      pageSize: 200,
      revealEmail: false,
    });
    const csv = buildInviteUsersCsv(result.rows);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const [header, ...lines] = csv.slice(1).split("\r\n");
    expect(header).toContain("受邀邮箱");
    expect(header).toContain("凭证状态");
    expect(lines[0]).toContain("zh***@example.com");
    expect(lines[0]).not.toContain("zhangsan@example.com");
  });

  it("revealEmail=true 时导出明文；逗号/引号正确转义", async () => {
    const result = await getInviteUsersOverview({
      page: 1,
      pageSize: 200,
      revealEmail: true,
    });
    const csv = buildInviteUsersCsv(result.rows);
    expect(csv).toContain("zhangsan@example.com");
    // waitlistCompany 带逗号时需加引号转义
    prismaMock.waitlistEntry.findMany.mockResolvedValue([
      {
        emailFingerprint: "fp-lisi",
        source: "CTA",
        company: '测试,含"引号"公司',
        status: "APPROVED",
      },
    ]);
    const result2 = await getInviteUsersOverview({
      page: 1,
      pageSize: 200,
      revealEmail: false,
    });
    const csv2 = buildInviteUsersCsv(result2.rows);
    expect(csv2).toContain('"测试,含""引号""公司"');
  });
});
