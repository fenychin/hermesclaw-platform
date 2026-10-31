/**
 * /api/diagnosis/proposals/[id]/promote 路由契约测试
 * （推送为项目规则附件 + Harness 交付提案 + 审计留痕）
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { POST } from "../route";
import { toCompassSubmission } from "@/lib/compass/compass-draft";
import { DEMO_PRESETS } from "@/lib/compass/demo-presets";
import { AuditAction } from "@orrix/agent-os/event-contracts";

// 受限页守卫（requireRestrictedPageApiAccess）要求全局管理员 role === "admin"（小写，
// 与 api-handler requireGlobalAdmin 同一约定）。setup.ts 全局会话 mock 为大写 "ADMIN"，
// 不满足守卫判定；本套件局部覆盖为小写 admin 以通过门禁。
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: { id: "user-e2e-123", email: "e2e-admin@hermesclaw.ai", name: "E2E Admin", role: "admin" },
  })),
}))

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test", role: "OWNER", userId: "u-test" }),
  ),
}));

const proposalFindFirstMock = vi.fn();
const projectFindFirstMock = vi.fn();
const instructionFindUniqueMock = vi.fn();
const instructionUpsertMock = vi.fn();
const proposalUpdateMock = vi.fn();
const harnessCreateMock = vi.fn();
const writeAuditLogMock = vi.fn(async () => undefined);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    compassProposal: {
      findFirst: (...a: unknown[]) => proposalFindFirstMock(...a),
      update: (...a: unknown[]) => proposalUpdateMock(...a),
    },
    project: {
      findFirst: (...a: unknown[]) => projectFindFirstMock(...a),
      // P1-6（2026-10-29）：promote 时把 proposal.country/industryId 血缘回写 Project
      update: vi.fn(async () => ({})),
    },
    projectInstruction: {
      findUnique: (...a: unknown[]) => instructionFindUniqueMock(...a),
      upsert: (...a: unknown[]) => instructionUpsertMock(...a),
    },
    harnessProposal: { create: (...a: unknown[]) => harnessCreateMock(...a) },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...a: unknown[]) => writeAuditLogMock(...a),
}));

const SUBMISSION = toCompassSubmission(DEMO_PRESETS[0].draft);

function fakeProposal(overrides: Record<string, unknown> = {}) {
  return {
    id: "prop-1",
    workspaceId: "ws-test",
    clientName: "香港悦容医美集团",
    country: "hk",
    packageMode: "enterprise_6x",
    industryId: "hk-medical-aesthetic",
    industryName: "医学美容与抗衰中心",
    title: "香港悦容医美集团 · 6+X",
    planMarkdown: "# 方案",
    submissionJson: JSON.stringify(SUBMISSION),
    engine: "zai/glm-5.3",
    fallbackUsed: false,
    ...overrides,
  };
}

function ctx(): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id: "prop-1" }) };
}

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/x", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  proposalFindFirstMock.mockReset().mockResolvedValue(fakeProposal());
  projectFindFirstMock.mockReset().mockResolvedValue({ id: "proj-1" });
  instructionFindUniqueMock.mockReset().mockResolvedValue(null);
  instructionUpsertMock.mockReset().mockResolvedValue({ version: "1.0.0" });
  proposalUpdateMock.mockReset().mockResolvedValue({});
  harnessCreateMock.mockReset().mockResolvedValue({ id: "hp-1", proposalId: "HEP-1" });
  writeAuditLogMock.mockClear();
});

describe("POST /api/diagnosis/proposals/[id]/promote", () => {
  it("生成 Harness 交付提案：PLAN_DELIVERY_PROPOSED 触发因 + 蓝图 evidence + 审计留痕", async () => {
    const res = await POST(makeRequest({ createHarnessProposal: true }) as never, ctx());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { promoted: { harnessProposalId: string } };
    expect(body.promoted.harnessProposalId).toBe("HEP-1");

    const createArg = harnessCreateMock.mock.calls[0][0] as {
      data: {
        triggerReason: string;
        proposalType: string;
        proposedChange: { targetComponent: string; automationLevel: string };
        evidence: { skill: string; status: string }[];
        affectedAgents: string[];
      };
    };
    expect(createArg.data.triggerReason).toBe("plan.delivery.proposed");
    expect(createArg.data.proposedChange.targetComponent).toBe("digital_worker_blueprint");
    // 蓝图证据：6+X 样板 24 技能全部非 pending
    expect(createArg.data.evidence).toHaveLength(24);
    expect(createArg.data.evidence.every((e) => e.status === "active")).toBe(true);
    expect(createArg.data.affectedAgents).toHaveLength(6);

    // 审计：COMPASS_PROPOSAL_PROMOTED + 顶层 workspace/target 关联
    expect(writeAuditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.COMPASS_PROPOSAL_PROMOTED,
        targetType: "compassProposal",
        targetId: "prop-1",
        workspaceId: "ws-test",
      }),
    );
  });

  it("项目挂接：upsert ProjectInstruction（版本递增）+ proposal 归属落定", async () => {
    instructionFindUniqueMock.mockResolvedValue({ content: "旧内容", version: "1.2.3" });
    const res = await POST(
      makeRequest({ createHarnessProposal: false, projectId: "proj-1" }) as never,
      ctx(),
    );
    expect(res.status).toBe(200);

    const upsertArg = instructionUpsertMock.mock.calls[0][0] as {
      where: { projectId: string };
      update: { version: string; content: string };
    };
    expect(upsertArg.where.projectId).toBe("proj-1");
    expect(upsertArg.update.version).toBe("1.2.4");
    expect(upsertArg.update.content).toContain("诊断罗盘附件");
    expect(upsertArg.update.content).toContain("# 方案");

    expect(proposalUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "prop-1" }, data: { projectId: "proj-1" } }),
    );
  });

  it("跨 workspace / 不存在 → 404 防枚举", async () => {
    proposalFindFirstMock.mockResolvedValue(null);
    const res = await POST(makeRequest({}) as never, ctx());
    expect(res.status).toBe(404);
  });

  it("项目不属于本工作区 → 404", async () => {
    projectFindFirstMock.mockResolvedValue(null);
    const res = await POST(
      makeRequest({ projectId: "proj-x" }) as never,
      ctx(),
    );
    expect(res.status).toBe(404);
  });
});
