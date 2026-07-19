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
 *   - GET /api/brain/agents：列出当前工作空间下的智能体（含运行统计）
 *   - GET /api/brain/agents?skillId=xxx：按技能过滤
 *
 * 设计原则：
 *   1. 不重复 POST 创建逻辑（创建仍走 /api/agents POST，包含完整 Wizard 治理链路）
 *   2. 仅提供 brain 域必需的查询能力（列表 + 富化）
 *   3. RBAC 与 workspaceId 由 withRBAC 强制注入，禁止跨工作区污染
 */
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { serializeAgent } from "@/lib/server/agent-serializer";

export const GET = withRBAC(async (req: Request, ctx: any) => {
  try {
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status");
    const skillId = searchParams.get("skillId");
    const page = parseInt(searchParams.get("page") || "1", 10);
    const limit = parseInt(searchParams.get("limit") || "20", 10);

    const whereClause: any = { workspaceId: ctx.workspaceId };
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
      unapprovedAgentCount = allAgentsWithBindSkills.filter((a: any) => {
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
    const completedRuns = await prisma.workflowRun.groupBy({
      by: ["agentId"],
      where: {
        workspaceId: ctx.workspaceId,
        status: "completed",
        agentId: { in: agents.map((a: any) => a.id) },
      },
      _count: { id: true },
    });
    const completedCountMap = new Map(
      completedRuns.map((r: any) => [r.agentId, r._count.id]),
    );

    const data = agents.map((agent: any) => {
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
      return {
        ...serializeAgent(agent as unknown as Record<string, unknown>),
        tags,
        skillCount,
        connectorCount,
        taskCount: completedCountMap.get(agent.id) || 0,
        lastActiveAt: agent.lastActive,
      };
    });

    return ApiResponse.ok({
      agents: data,
      ...(skillId ? { pendingProposalCount, unapprovedAgentCount } : {}),
    });
  } catch (error) {
    logger.error("GET /api/brain/agents: 失败", {
      error: error instanceof Error ? error.message : "未知错误",
    });
    return ApiResponse.apiError("服务器内部错误", 500);
  }
}, "VIEWER");
