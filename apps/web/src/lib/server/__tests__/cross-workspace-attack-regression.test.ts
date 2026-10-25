/**
 * 跨工作区攻击回归测试 — P0 归属校验修复（2026-08-21）
 *
 * 攻击场景（修复前漏洞）：
 *   任意登录用户（workspace A）POST /api/chat 时传入 workspace B 的 projectId，
 *   四个检索器（指令/文件/技能/优先链接）where 条件只用 projectId 不校验 workspaceId，
 *   导致 B 项目的指令全文、文件内容、技能清单、优先链接经 Context Capsule
 *   完整注入攻击者对话（跨工作区数据泄露）。
 *
 * 修复后的双层防御：
 *   L1 入口侧：chat-route-service.ts handleChatPost 在 buildCapsuleForChat 之前
 *      findFirst 校验 projectId 归属当前 workspaceId，失败返回 404 + 安全审计
 *   L2 检索器侧（纵深防御）：四个检索器 SQL 层 where 均追加 workspaceId = ctx.tenantId，
 *      即使入口校验被绕过也无法跨租户读取
 *
 * 测试策略：
 *   Part A — 检索器纵深防御（行为测试）：mock prisma，模拟攻击者上下文调用四个检索器，
 *            断言 SQL where 中 workspaceId 恒为攻击者自身 tenantId（受害者数据不可能命中）
 *   Part B — 入口归属校验（源码契约测试）：handleChatPost 依赖链过重无法直接 import，
 *            遵循 phase2-id-trace-contracts.test.ts 模式，对源码做契约断言
 *            （校验存在 / 顺序在 buildCapsuleForChat 之前 / 404 响应 / 高风险审计）
 *
 * 三域归属：Hermes Control Kernel（治理层 — 上下文安全边界 + RBAC）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// ==============================
// Prisma Mock Setup
// ==============================
const mockProjectInstructionFindFirst = vi.fn();
const mockFileRecordFindMany = vi.fn();
const mockProjectSkillBindingFindMany = vi.fn();
const mockProjectPriorityLinkFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    projectInstruction: {
      findFirst: (...args: unknown[]) => mockProjectInstructionFindFirst(...args),
    },
    fileRecord: {
      findMany: (...args: unknown[]) => mockFileRecordFindMany(...args),
    },
    projectSkillBinding: {
      findMany: (...args: unknown[]) => mockProjectSkillBindingFindMany(...args),
    },
    projectPriorityLink: {
      findMany: (...args: unknown[]) => mockProjectPriorityLinkFindMany(...args),
    },
  },
}));

import {
  projectInstructionRetriever,
  projectFileRetriever,
  projectSkillRetriever,
  projectPriorityLinkRetriever,
} from "../project-context-dispatcher";

// ==============================
// 攻击场景常量
// ==============================
/** 攻击者所在 workspace（ctx.tenantId 将携带此值） */
const ATTACKER_WORKSPACE = "ws-attacker";
/** 受害者 workspace（数据实际归属） */
const VICTIM_WORKSPACE = "ws-victim";
/** 受害者项目 ID（攻击者恶意传入） */
const VICTIM_PROJECT_ID = "proj-victim-999";

/**
 * 构造攻击者的 RetrievalContext —— 模拟攻击链路中的实际调用参数：
 * Context Broker 的 ctx.tenantId 来自 buildCapsuleForChat({ tenantId: ctx.workspaceId })，
 * 即攻击者登录态的 workspaceId；ctx.projectId 是攻击者伪造的受害者项目 ID。
 */
function makeAttackerCtx() {
  return {
    tenantId: ATTACKER_WORKSPACE,
    projectId: VICTIM_PROJECT_ID,
    classificationCeiling: "INTERNAL" as const,
    actor: { type: "user" as const, id: "attacker-user", roles: ["MEMBER"] },
    purpose: "reasoning" as const,
  };
}

beforeEach(() => {
  mockProjectInstructionFindFirst.mockReset();
  mockFileRecordFindMany.mockReset();
  mockProjectSkillBindingFindMany.mockReset();
  mockProjectPriorityLinkFindMany.mockReset();
});

// ==========================================================================
// Part A — 检索器纵深防御（行为测试）
// 契约：四个检索器 SQL where 中 workspaceId 恒等于 ctx.tenantId（攻击者自身），
//       与受害者 workspace 的数据在 SQL 层不可能相交
// ==========================================================================
describe("[XWS-A] 检索器纵深防御 — 跨工作区攻击场景", () => {
  it("A1: projectInstructionRetriever 的 where 必须含 workspaceId=攻击者租户（受害者指令不可读）", async () => {
    // 即使攻击者伪造了受害者的 projectId，SQL 条件也必须是
    // { projectId: VICTIM_PROJECT_ID, workspaceId: ATTACKER_WORKSPACE }
    // 真实 DB 中受害者指令行的 workspaceId = VICTIM_WORKSPACE，永不命中
    mockProjectInstructionFindFirst.mockResolvedValue(null);
    await projectInstructionRetriever(
      { resourceType: "document", query: "project_instruction" },
      makeAttackerCtx(),
    );
    expect(mockProjectInstructionFindFirst).toHaveBeenCalledTimes(1);
    const where = mockProjectInstructionFindFirst.mock.calls[0][0].where;
    expect(where).toEqual({
      projectId: VICTIM_PROJECT_ID,
      workspaceId: ATTACKER_WORKSPACE,
    });
    // 显式断言攻击者无法用受害者 workspaceId 查询
    expect(where.workspaceId).not.toBe(VICTIM_WORKSPACE);
  });

  it("A2: projectFileRetriever 的 where 必须含 workspaceId=攻击者租户（受害者文件不可读）", async () => {
    mockFileRecordFindMany.mockResolvedValue([]);
    await projectFileRetriever(
      { resourceType: "document", query: "project_files" },
      makeAttackerCtx(),
    );
    const where = mockFileRecordFindMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      relatedProjectId: VICTIM_PROJECT_ID,
      workspaceId: ATTACKER_WORKSPACE,
    });
    expect(where.workspaceId).not.toBe(VICTIM_WORKSPACE);
  });

  it("A3: projectSkillRetriever 的 where 必须含 workspaceId=攻击者租户（受害者技能清单不可读）", async () => {
    mockProjectSkillBindingFindMany.mockResolvedValue([]);
    await projectSkillRetriever(
      { resourceType: "knowledge_item", query: "project_skills" },
      makeAttackerCtx(),
    );
    const where = mockProjectSkillBindingFindMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      projectId: VICTIM_PROJECT_ID,
      workspaceId: ATTACKER_WORKSPACE,
    });
    expect(where.workspaceId).not.toBe(VICTIM_WORKSPACE);
  });

  it("A4: projectPriorityLinkRetriever 的 where 必须含 workspaceId=攻击者租户（受害者优先链接不可读）", async () => {
    mockProjectPriorityLinkFindMany.mockResolvedValue([]);
    await projectPriorityLinkRetriever(
      { resourceType: "record", query: "priority_links" },
      makeAttackerCtx(),
    );
    const where = mockProjectPriorityLinkFindMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      projectId: VICTIM_PROJECT_ID,
      workspaceId: ATTACKER_WORKSPACE,
    });
    expect(where.workspaceId).not.toBe(VICTIM_WORKSPACE);
  });

  it("A5: 同一 projectId 在不同 workspace 上下文产生不同 SQL 条件（租户隔离回归锚点）", async () => {
    // 回归锚点：分别以受害者与攻击者身份检索同一项目，SQL workspaceId 条件必须不同。
    // 若未来有人删除 workspaceId 过滤，两个 where 断言都会失败。
    mockProjectInstructionFindFirst.mockResolvedValue(null);

    // 受害者正常访问（合法路径）
    await projectInstructionRetriever(
      { resourceType: "document", query: "project_instruction" },
      { ...makeAttackerCtx(), tenantId: VICTIM_WORKSPACE, actor: { type: "user", id: "victim-user", roles: ["MEMBER"] } },
    );
    const victimWhere = mockProjectInstructionFindFirst.mock.calls[0][0].where;
    expect(victimWhere).toEqual({ projectId: VICTIM_PROJECT_ID, workspaceId: VICTIM_WORKSPACE });

    // 攻击者伪造 projectId 访问
    await projectInstructionRetriever(
      { resourceType: "document", query: "project_instruction" },
      makeAttackerCtx(),
    );
    const attackerWhere = mockProjectInstructionFindFirst.mock.calls[1][0].where;
    expect(attackerWhere).toEqual({ projectId: VICTIM_PROJECT_ID, workspaceId: ATTACKER_WORKSPACE });
  });
});

// ==========================================================================
// Part B — 入口归属校验（源码契约测试）
// 契约：handleChatPost 在 buildCapsuleForChat 之前 findFirst 校验项目归属，
//       失败返回 404 PROJECT_NOT_FOUND 并写高安全审计
// ==========================================================================
const CHAT_ROUTE_SRC = readFileSync(
  resolve(__dirname, "../chat/chat-route-service.ts"),
  "utf-8",
);

describe("[XWS-B] chat 入口归属校验 — 源码契约", () => {
  it("B1: p.projectId 分支内必须存在 resolveProjectAccess 归属校验（workspace 归属 + 项目成员双重门禁，2026-10-15 升级）", () => {
    // 2026-10-15 项目多用户协作升级：原实现为 prisma.project.findFirst（id + workspaceId + deletedAt），
    // 现升级为 resolveProjectAccess（内部保留 findFirst id+workspaceId+deletedAt，
    // 并叠加 ProjectMember 成员门禁——同租户非项目成员同样拒绝，防水平越权）。
    expect(CHAT_ROUTE_SRC).toMatch(
      /const\s+projectAccess\s*=\s*await\s+resolveProjectAccess\(ctx,\s*p\.projectId\);/,
    );
  });

  it("B2: 归属校验必须位于 buildCapsuleForChat 之前（顺序契约，防止 capsule 先构建后校验）", () => {
    const guardIdx = CHAT_ROUTE_SRC.indexOf("resolveProjectAccess(ctx, p.projectId)");
    const capsuleIdx = CHAT_ROUTE_SRC.indexOf("buildCapsuleForChat({");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(capsuleIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeLessThan(capsuleIdx);
  });

  it("B3: 归属校验失败必须返回 404 + PROJECT_NOT_FOUND（拒绝整个请求而非静默降级）", () => {
    // 修复关键：不能只跳过 capsule 注入继续对话（那仍是对攻击者有利的降级），
    // 必须直接 404 终止请求
    expect(CHAT_ROUTE_SRC).toMatch(/PROJECT_NOT_FOUND/);
    expect(CHAT_ROUTE_SRC).toMatch(/\{ status: 404 \}/);
  });

  it("B4: 归属校验失败必须写 chat.project.access_denied 审计（riskLevel: high 安全事件，AuditAction 枚举）", () => {
    // 2026-10-15 审计枚举收拢：字面量改为 AuditAction.CHAT_PROJECT_ACCESS_DENIED（字面量值不变）
    expect(CHAT_ROUTE_SRC).toMatch(/action:\s*AuditAction\.CHAT_PROJECT_ACCESS_DENIED/);
    expect(CHAT_ROUTE_SRC).toMatch(/riskLevel:\s*"high",\s*workspaceId:\s*ctx\.workspaceId/);
    // contextSnapshot 必须记录 errorKind 用于安全事件分类：
    //   404 = 跨工作区/项目不存在（project_ownership_mismatch）
    //   403 同租户非成员场景在 resolveProjectAccess 内同样归并为 404 返回，
    //   故此处断言两种 errorKind 分支表达式存在（project_membership_denied 兜底）
    expect(CHAT_ROUTE_SRC).toMatch(/errorKind:\s*projectAccess\.status === 404 \? "project_ownership_mismatch" : "project_membership_denied"/);
  });

  it("B5: 源码不得保留仅按 projectId 的 projectInstruction.findUnique 调用（防回归）", () => {
    // 防止有人把 findFirst({ projectId, workspaceId }) 改回 findUnique({ projectId })
    expect(CHAT_ROUTE_SRC).not.toMatch(/findUnique\(\{\s*where:\s*\{\s*projectId\b/);
  });
});

// ==========================================================================
// Part C — 检索器源码契约（防 mock 泄漏：确保真实实现含 workspaceId 过滤）
// Part A 依赖 vi.mock，若真实实现改用其他模型字段绕过 mock，行为测试仍可能假绿。
// 此处直接对 dispatcher 源码做正则断言，双保险。
// ==========================================================================
const DISPATCHER_SRC = readFileSync(
  resolve(__dirname, "../project-context-dispatcher.ts"),
  "utf-8",
);

describe("[XWS-C] 检索器源码契约 — workspaceId 纵深防御防回归", () => {
  it("C1: projectInstructionRetriever 必须使用 findFirst + workspaceId: ctx.tenantId", () => {
    expect(DISPATCHER_SRC).toMatch(
      /projectInstruction\.findFirst\(\{\s*where:\s*\{\s*projectId:\s*ctx\.projectId,\s*workspaceId:\s*ctx\.tenantId,?\s*\}/,
    );
    // findUnique({ where: { projectId } }) 已废弃（无租户过滤）
    expect(DISPATCHER_SRC).not.toMatch(/projectInstruction\.findUnique/);
  });

  it("C2: projectFileRetriever where 必须含 workspaceId: ctx.tenantId", () => {
    expect(DISPATCHER_SRC).toMatch(
      /relatedProjectId:\s*ctx\.projectId,\s*workspaceId:\s*ctx\.tenantId,?\s*deletedAt:\s*null,?\s*parseStatus:\s*"parsed",?\s*\}/,
    );
  });

  it("C3: projectSkillRetriever where 必须含 workspaceId: ctx.tenantId", () => {
    expect(DISPATCHER_SRC).toMatch(
      /projectSkillBinding\.findMany\(\{\s*where:\s*\{\s*projectId:\s*ctx\.projectId,\s*workspaceId:\s*ctx\.tenantId,?\s*approvalStatus:\s*"approved",?\s*deletedAt:\s*null,?\s*\}/,
    );
  });

  it("C4: projectPriorityLinkRetriever where 必须含 workspaceId: ctx.tenantId", () => {
    expect(DISPATCHER_SRC).toMatch(
      /projectPriorityLink\.findMany\(\{\s*where:\s*\{\s*projectId:\s*ctx\.projectId,\s*workspaceId:\s*ctx\.tenantId,?\s*deletedAt:\s*null,?\s*\}/,
    );
  });
});
