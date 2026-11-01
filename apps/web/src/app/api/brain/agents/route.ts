/**
 * /api/brain/agents — 智慧大脑 · 智能体管道
 *
 * 三域归属：Hermes Control Kernel（§8.2 三域 Store 隔离管道）
 *
 * B11 修复（2026-07-19）：
 *   审查报告 §六 P1-B11 指出 /brain/agents 子页面直接 fetch /api/agents，
 *   绕过了 §8.2 三域 Store 隔离原则（/brain 子页面必须通过 /api/brain/* 管道）。
 *   本路由作为薄门卫，强制 RBAC + workspaceId 注入，复用 prisma 查询逻辑。
 *
 *   - GET  /api/brain/agents：列出当前工作空间下的智能体（含运行统计）
 *   - GET  /api/brain/agents?skillId=xxx：按技能过滤
 *   - POST /api/brain/agents：创建智能体（D3 修复，复用 /api/agents POST 完整 Wizard 治理链路）
 *
 * D3 修复（2026-07-20）：
 *   补齐 POST 创建管道，使 /brain/agents 子页面创建智能体时不再绕过 §8.2 边界。
 *   POST 直接 re-export /api/agents POST 处理函数 —— 该函数已用 withRBAC('MEMBER')
 *   强制工作空间隔离，所有写入均基于 ctx.workspaceId，无跨域污染风险。
 *   未来如需为 brain 域增加更严格约束（如速率限制、额外审计标记），可在此独立扩展。
 *
 * 设计原则：
 *   1. POST 复用 /api/agents 完整 Wizard 治理链路（createAgentFromWizard + 二阶段审计）
 *   2. GET 仅提供 brain 域必需的查询能力（列表 + 富化）
 *   3. RBAC 与 workspaceId 由 withRBAC 强制注入，禁止跨工作区污染
 */
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { serializeAgent } from "@/lib/server/agent-serializer";
import { groupAgents } from "@/lib/agent-taxonomy";
import type { TaxonomyAgentInput } from "@/lib/agent-taxonomy";
import type { Prisma } from "@/generated/prisma-v3/client";
import type { WorkspaceContext } from "@/lib/workspace";

// D3 修复：POST 复用 /api/agents POST 完整治理链路（薄门卫形态）
//   该处理函数已用 withRBAC('MEMBER') 强制工作空间隔离，
//   内部调用 createAgentFromWizard 建立 HarnessSnapshot + ApprovalCheckpoint + Canary +
//   WorkflowRun + ExecutionEvent + ActionReceipt + ExecutionSummary，并执行二阶段审计。
//   re-export 后 /api/brain/agents POST 与 /api/agents POST 行为一致，
//   满足 §8.2 边界要求（前端不再绕过 /api/brain/* 管道）。
export { POST } from "@/app/api/agents/route";

export const GET = withRBAC(async (req: Request, ctx: WorkspaceContext) => {
  try {
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status");
    const skillId = searchParams.get("skillId");
    const page = parseInt(searchParams.get("page") || "1", 10);
    const limit = parseInt(searchParams.get("limit") || "20", 10);

    const whereClause: Prisma.AgentWhereInput = { workspaceId: ctx.workspaceId };
    if (status) whereClause.status = status;

    // B11：按 skillId 过滤（与 /api/agents GET 保持语义一致）
    let pendingProposalCount = 0;
    let unapprovedAgentCount = 0;
    if (skillId) {
      const bindings = await prisma.skillBinding.findMany({
        where: { skillId, workspaceId: ctx.workspaceId },
        select: { agentId: true },
      });
      const agentIds = bindings.map((b: { agentId: string }) => b.agentId);

      const [pendingProposals, allAgentsWithBindSkills] = await Promise.all([
        prisma.harnessProposal.count({
          where: {
            targetSkillId: skillId,
            workspaceId: ctx.workspaceId,
            status: "pending",
            proposalType: "skill_binding",
          },
        }),
        prisma.agent.findMany({
          where: { workspaceId: ctx.workspaceId },
          select: { id: true, bindSkills: true },
        }),
      ]);
      pendingProposalCount = pendingProposals;
      const boundAgentIdSet = new Set(agentIds);
      unapprovedAgentCount = allAgentsWithBindSkills.filter((a) => {
        try {
          const bindSkills = JSON.parse(a.bindSkills || "[]");
          if (!Array.isArray(bindSkills)) return false;
          return bindSkills.includes(skillId) && !boundAgentIdSet.has(a.id);
        } catch {
          return false;
        }
      }).length;

      if (agentIds.length === 0) {
        return ApiResponse.ok({
          agents: [],
          pendingProposalCount,
          unapprovedAgentCount,
        });
      }
      whereClause.id = { in: agentIds };
    }

    const agents = await prisma.agent.findMany({
      where: whereClause,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: "desc" },
    });

    // 富化：聚合完成运行数 + tag/skillCount/connectorCount
    const agentIds = agents.map((a) => a.id);
    const completedRuns = await prisma.workflowRun.groupBy({
      by: ["agentId"],
      where: {
        workspaceId: ctx.workspaceId,
        status: "completed",
        agentId: { in: agentIds },
      },
      _count: { id: true },
    });
    const completedCountMap = new Map(
      completedRuns.map((r) => [r.agentId, r._count.id]),
    );

    // A2 修复：批量注入 evidence 派生字段（riskLevel/policySnapshotVersion/auditTraceId）
    // 仅当 Prisma 字段为 null 时才查 evidence，避免无谓查询
    const agentsNeedingEvidence = agents.filter(
      (a) =>
        a.riskLevel == null ||
        a.policySnapshotVersion == null ||
        a.auditTraceId == null,
    );
    const evidenceMap = new Map<
      string,
      {
        riskLevel?: string | null;
        policySnapshotVersion?: string | null;
        auditTraceId?: string | null;
      }
    >();

    if (agentsNeedingEvidence.length > 0) {
      const needEvidenceIds = agentsNeedingEvidence.map((a) => a.id);
      // 关联 WorkflowRun 用于 ApprovalCheckpoint 查询
      // P1 修复（2026-10-31）：加 orderBy desc + take 上界 —— 此前无界扫描全部
      // WorkflowRun（随运行次数线性增长），页面路由在大表上成本无上限
      const agentRuns = await prisma.workflowRun.findMany({
        where: { workspaceId: ctx.workspaceId, agentId: { in: needEvidenceIds } },
        orderBy: { createdAt: "desc" },
        take: 500,
        select: { runId: true, agentId: true },
      });
      const runIdToAgent = new Map<string | null, string | null>(
        agentRuns.map((r) => [r.runId, r.agentId]),
      );
      const runIds = agentRuns.map((r) => r.runId);

      const [latestLogs, latestAudits, latestCheckpoints] = await Promise.all([
        prisma.agentLog.findMany({
          where: { workspaceId: ctx.workspaceId, agentId: { in: needEvidenceIds } },
          orderBy: { createdAt: "desc" },
          // P1 修复：distinct 取每个 agent 最新一条（distinct 与 orderBy desc 组合
          // 产出「每 agent 首条=最新」），take 封顶 —— 此前无界扫描 AgentLog 全表
          distinct: ["agentId"],
          take: 500,
          select: { agentId: true, riskLevel: true },
        }),
        prisma.auditLog.findMany({
          where: {
            workspaceId: ctx.workspaceId,
            targetType: "agent",
            targetId: { in: needEvidenceIds },
          },
          orderBy: { createdAt: "desc" },
          // P1 修复：同上（AuditLog 为系统最大表之一，无界查询随审计量线性劣化）
          distinct: ["targetId"],
          take: 500,
          select: { targetId: true, traceId: true },
        }),
        runIds.length > 0
          ? prisma.approvalCheckpoint.findMany({
              where: {
                workspaceId: ctx.workspaceId,
                workflowRunId: { in: runIds },
              },
              orderBy: { createdAt: "desc" },
              take: 500,
              select: { workflowRunId: true, policySnapshotVersion: true },
            })
          : Promise.resolve([]),
      ]);

      // 每个 agent 取最新一条（按查询返回顺序，因 orderBy desc 已是最新在前）
      const latestLogByAgent = new Map<string | null, string | null>();
      for (const log of latestLogs) {
        if (!latestLogByAgent.has(log.agentId)) {
          latestLogByAgent.set(log.agentId, log.riskLevel);
        }
      }
      const latestAuditByAgent = new Map<string, string | null>();
      for (const audit of latestAudits) {
        if (!latestAuditByAgent.has(audit.targetId)) {
          latestAuditByAgent.set(audit.targetId, audit.traceId);
        }
      }
      const latestCheckpointByAgent = new Map<string, string | null>();
      for (const ck of latestCheckpoints) {
        const agentId = runIdToAgent.get(ck.workflowRunId);
        if (agentId && !latestCheckpointByAgent.has(agentId)) {
          latestCheckpointByAgent.set(agentId, ck.policySnapshotVersion);
        }
      }

      for (const a of agentsNeedingEvidence) {
        evidenceMap.set(a.id, {
          riskLevel: latestLogByAgent.get(a.id) ?? null,
          policySnapshotVersion: latestCheckpointByAgent.get(a.id) ?? null,
          auditTraceId: latestAuditByAgent.get(a.id) ?? null,
        });
      }
    }

    const data = agents.map((agent) => {
      let skillCount = 0,
        connectorCount = 0,
        tags: string[] = [];
      try {
        const s = JSON.parse(agent.bindSkills || "[]");
        skillCount = Array.isArray(s) ? s.length : 0;
        tags = Array.isArray(s) ? s : [];
      } catch {}
      try {
        connectorCount = JSON.parse(agent.bindConnectors || "[]").length;
      } catch {}
      const ev = evidenceMap.get(agent.id);
      return {
        ...serializeAgent(agent as unknown as Record<string, unknown>),
        tags,
        skillCount,
        connectorCount,
        taskCount: completedCountMap.get(agent.id) || 0,
        lastActiveAt: agent.lastActive,
        // A2 修复：evidence 派生字段回填（仅当 Prisma 字段为 null 时）
        riskLevel: agent.riskLevel ?? ev?.riskLevel ?? null,
        policySnapshotVersion:
          agent.policySnapshotVersion ?? ev?.policySnapshotVersion ?? null,
        auditTraceId: agent.auditTraceId ?? ev?.auditTraceId ?? null,
      };
    });

    // 岗位编排（2026-10-29 编排重构）：服务端统一派生 {营销、销售、客服、运营}+X
    // 四域分组（主 Agent 统筹，子 Agent 各司其职）与可见性过滤 ——
    // demo 演示数据、未安装行业的其他包智能体不出现，分类口径见 lib/agent-taxonomy
    // （单一事实源，与 /api/agents?scope=visible 共用）。
    // 与行业包「能力明细 · 数字员工」相辅相成：安装完成行业包后包内数字员工即落入四域。
    const installations = await prisma.industryPackInstallation.findMany({
      where: { workspaceId: ctx.workspaceId, status: "installed" },
      select: { packId: true, packName: true },
      orderBy: { installedAt: "desc" },
    });
    const groups = groupAgents(
      data as unknown as TaxonomyAgentInput[],
      installations.map((p) => p.packId),
    );

    return ApiResponse.ok({
      agents: groups.visible,
      domains: groups.domains,
      enhanced: groups.enhanced,
      custom: groups.custom,
      installedPacks: installations,
      ...(skillId ? { pendingProposalCount, unapprovedAgentCount } : {}),
    });
  } catch (error) {
    logger.error("GET /api/brain/agents: 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    });
    return ApiResponse.apiError("服务器内部错误", 500);
  }
}, "VIEWER");
