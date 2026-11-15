/**
 * POST /api/approvals/batch-decide — 次要级审批批量决策（2026-10-17 审批流简化）
 *
 * 入参：{ ids: string[], decision: "approved" | "rejected", confirm?: boolean }
 * 出参：{ results: [{checkpointId, ok, error?}], okCount, failCount }
 *
 * 治理设计：
 *   - 分级红线：仅 standard 级 pending 可入批量通道（服务端二次校验 isBatchEligible，
 *     混入重要级/非待决项整单 403 拒绝并点名）；重要级（high/critical、L4、治理提案）
 *     永远单条审批 + 二次确认，本端点绝不放行。
 *   - 零逻辑复制：逐项以子请求方式调用单条 decide 处理器（同会话 cookie / Origin /
 *     workspace 头透传），状态机、多签、自审隔离、L3 门禁、审计链与全部
 *     apply 钩子（SkillBinding 激活、ConnectorLease、WorkflowRun 唤醒等）原样执行。
 *   - 批量上限 50 条/批，防误操作与长事务。
 *   - 汇总审计：APPROVAL_BATCH_DECIDED（approval.batch.decided）记录批次计数；
 *     逐项的 approval.granted / rejected 审计由单条链路独立写入（一客一审不变）。
 */

import { withRBAC } from "@/lib/server/api-handler";
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/server/audit";
import { AuditAction } from "@orrix/agent-os/event-contracts";
import { isBatchEligible } from "@/lib/approvals/classify";
import type { WorkspaceContext } from "@/lib/workspace";
import type { RouteContext } from "@/lib/server/api-handler";
// 单条 decide 处理器（withRBAC 包装后的 POST），子请求复用
import { POST as decideCheckpointPOST } from "@/app/api/approvals/[id]/decide/route";

export const runtime = "nodejs";

/** 单批上限 */
const BATCH_MAX_IDS = 50;

interface BatchItemResult {
  checkpointId: string;
  ok: boolean;
  decision?: string;
  error?: string;
}

export const POST = withRBAC(async (request: Request, ctx: WorkspaceContext) => {
  const body = await request.json().catch(() => ({}));
  const ids: unknown = body?.ids;
  const decision = body?.decision === "rejected" ? "rejected" : "approved";
  const confirm = body?.confirm === true;

  if (!Array.isArray(ids) || ids.length === 0 || ids.some((v) => typeof v !== "string")) {
    return Response.json(
      { success: false, error: "ids 必须为非空字符串数组" },
      { status: 400 },
    );
  }
  if (ids.length > BATCH_MAX_IDS) {
    return Response.json(
      { success: false, error: `单批最多 ${BATCH_MAX_IDS} 条，请分批处理` },
      { status: 400 },
    );
  }

  // ── 分级红线预检：混入重要级/非待决 → 整单拒绝（点名具体项）──────────
  const uniqueIds = [...new Set(ids as string[])];
  const records = await prisma.approvalCheckpoint.findMany({
    where: { checkpointId: { in: uniqueIds }, workspaceId: ctx.workspaceId },
    select: {
      checkpointId: true,
      riskLevel: true,
      automationLevel: true,
      triggerReason: true,
      proposalId: true,
      decision: true,
    },
  });
  const byId = new Map(records.map((r) => [r.checkpointId, r]));
  const blocked = uniqueIds.filter((id) => {
    const r = byId.get(id);
    if (!r) return false; // 不存在的项交给子请求按 404 记录
    return !isBatchEligible(r);
  });
  if (blocked.length > 0) {
    return Response.json(
      {
        success: false,
        error: `以下 ${blocked.length} 项为重要级审批或非待决状态，不允许批量处理（须单条审批）`,
        blocked,
      },
      { status: 403 },
    );
  }

  // ── 逐项子请求复用单条 decide 处理器 ─────────────────────────────
  const results: BatchItemResult[] = [];
  for (const checkpointId of uniqueIds) {
    try {
      // 子请求 URL 基于原始请求（Host 与 Origin 一致，CSRF 校验照常通过），
      // 透传 cookie（会话）与 x-workspace-id（租户头）
      const subUrl = new URL(request.url);
      subUrl.pathname = `/api/approvals/${encodeURIComponent(checkpointId)}/decide`;
      const subRequest = new Request(subUrl.toString(), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(request.headers.get("cookie")
            ? { cookie: request.headers.get("cookie") as string }
            : {}),
          ...(request.headers.get("origin")
            ? { origin: request.headers.get("origin") as string }
            : {}),
          ...(request.headers.get("x-workspace-id")
            ? { "x-workspace-id": request.headers.get("x-workspace-id") as string }
            : {}),
        },
        body: JSON.stringify({ decision, comment: "", confirm }),
      });
      const routeContext = { params: Promise.resolve({ id: checkpointId }) } as RouteContext<{ id: string }>;
      // withRBAC 返回的 POST 签名为 (request, routeContext)：内部自行解析会话上下文
      const res = await decideCheckpointPOST(subRequest, routeContext);
      const json = await res.json().catch(() => ({}) as Record<string, unknown>);
      if (res.ok && json.success !== false) {
        results.push({ checkpointId, ok: true, decision });
      } else {
        const errObj = json.error;
        const message =
          (typeof errObj === "object" && errObj !== null && "message" in errObj
            ? String((errObj as { message?: unknown }).message)
            : null) ??
          (typeof errObj === "string" ? errObj : null) ??
          (typeof json.message === "string" ? json.message : null) ??
          `HTTP ${res.status}`;
        results.push({ checkpointId, ok: false, error: message });
      }
    } catch (err) {
      results.push({
        checkpointId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const failCount = results.length - okCount;

  // 汇总审计（low 风险留痕；逐项审批审计已由单条链路独立写入）
  await writeAuditLog({
    actor: ctx.userId || "system",
    action: AuditAction.APPROVAL_BATCH_DECIDED,
    targetType: "approval",
    targetId: "batch",
    detail: `批量${decision === "approved" ? "批准" : "拒绝"}次要审批：${okCount} 成功 / ${failCount} 失败（共 ${results.length} 项）`,
    riskLevel: "low",
    workspaceId: ctx.workspaceId,
    triggeredBy: "user",
    contextSnapshot: { ids: uniqueIds, decision, okCount, failCount },
  }).catch(() => {
    /* 汇总审计失败不阻断响应（逐项审计已在单条链路落库） */
  });

  return Response.json({
    success: true,
    data: { results, okCount, failCount },
  });
}, "MEMBER");
