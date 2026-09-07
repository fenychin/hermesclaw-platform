import { NextResponse } from "next/server";
import { buildWorkspaceContext } from "@/lib/workspace";
import { prisma } from "@/lib/prisma";
import crypto from "crypto";
import { logger } from "@/lib/logger";
import { writeAuditLog, actorFromSession } from "@/lib/server/audit";

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request);
    let body: Record<string, unknown> = {};
    try {
      body = await request.json();
    } catch {}

    const { agentId } = body;
    // 关键修复：workspaceId 必须来自 ctx（会话上下文），禁止使用 body.workspaceId（防止跨工作区污染）
    if (typeof agentId !== "string" || !agentId) {
      return NextResponse.json({ success: false, error: "Missing agentId" }, { status: 400 });
    }

    // 查找 Agent 关联 of industryId
    // 2026-08-10 安全加固：按 workspaceId 过滤，防止凭任意 agentId 读取他租户 agent 的 industryId
    const agent = await prisma.agent.findFirst({
      where: { id: agentId, workspaceId: ctx.workspaceId },
      select: { industryId: true }
    });

    const industryId = agent?.industryId ?? ctx.industryId ?? undefined;

    // M4 路径：MVP 阶段以 OrchestrationSession 为唯一权威 Session 实现。
    // OrchestrationSession 必须字段：workflowRunId / orchestratorAgentId / goal / workspaceId。
    // 当前 POST 接口仅传 agentId + workspaceId，对缺失字段生成 MVP 阶段默认值：
    //   - workflowRunId：MVP 阶段允许单 session 内自包含一个 run，用 sessionId 关联
    //   - orchestratorAgentId：MVP 阶段由 agentId 兼任（前端尚未分离 orchestrator/sub-agent）
    //   - goal：MVP 阶段从 body.goal 或 industryId 派生；为空时回退到 industryId 默认文案
    const sessionId = crypto.randomUUID();
    const goalFromBody: string | undefined =
      typeof body.goal === "string" && body.goal.trim().length > 0
        ? body.goal.trim()
        : undefined;
    const goal = goalFromBody ?? `MVP session for industry ${industryId ?? "default"}`;

    const sessionRecord = await prisma.orchestrationSession.create({
      data: {
        sessionId,
        workspaceId: ctx.workspaceId,
        // workflowRunId 在 MVP 路径下使用 sessionId 占位，避免 NOT NULL 报错。
        // 后续接入 WorkflowRun 链路时由 orchestrator.ts 顶层逻辑注入真实 workflowRunId。
        workflowRunId: `wfrun-mvp-${sessionId}`,
        orchestratorAgentId: agentId,
        subAgentIds: "[]",
        mode: "sequential",
        status: "initializing",
        goal,
        inputContext: JSON.parse(JSON.stringify({
          industryId,
          createdBy: ctx.userId ?? "anonymous",
          source: "/api/sessions POST",
        })),
        createdBy: ctx.userId ?? "anonymous",
      },
      select: {
        sessionId: true,
        workspaceId: true,
        orchestratorAgentId: true,
        goal: true,
        status: true,
        createdAt: true,
      },
    });

    await writeAuditLog({
      actor: await actorFromSession(),
      action: "session.created",
      targetType: "session",
      targetId: sessionRecord.sessionId,
      detail: `创建会话`,
      riskLevel: "low",
      workspaceId: ctx.workspaceId,
    }).catch((err) => {
      logger.error("[sessions/route] session.created 审计写入失败", { error: err instanceof Error ? err.message : String(err) });
    });

    const sessionContext = {
      sessionId: sessionRecord.sessionId,
      workspaceId: sessionRecord.workspaceId,
      agentId,
      industryId,
      goal: sessionRecord.goal,
      status: sessionRecord.status,
      createdAt: sessionRecord.createdAt.toISOString(),
    };

    // 双重结构返回，完美兼容 { success, data: context } 与直接 context 结构两种读取假定
    return NextResponse.json({
      success: true,
      data: sessionContext,
      ...sessionContext
    });
  } catch (error: unknown) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : "Internal Server Error" }, { status: 500 });
  }
}
