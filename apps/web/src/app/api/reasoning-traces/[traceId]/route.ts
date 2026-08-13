import { withRBAC } from "@/lib/server/api-handler";
import { getReasoningTrace } from "@/lib/server/reasoning-trace";

/**
 * GET /api/reasoning-traces/[traceId]
 * 获取单条推理轨迹（含所有 steps）
 *
 * P2-3.2 修复(2026-07-17):旧对话回放时 message.traceId 在 ReasoningTrace 表无对应行很常见
 *   (SSE 丢包 / 用户刷新 / 流中断等导致 trace upsert 未触发)。旧逻辑返回 404 "Trace not found",
 *   前端看到红色「推理链路加载失败」误导用户认为系统故障。
 *   新逻辑: trace 不存在时返回 success=true, data=null, 让前端走「暂无推理轨迹」占位。
 *   真正的 5xx 仍抛错 (异常路径), 不掩盖真实服务器故障。
 */
export const GET = withRBAC<{ params: Promise<{ traceId: string }> }>(async (request, ctx, { params }) => {
  try {
    const resolvedParams = await params;
    const traceId = resolvedParams.traceId;
    if (!traceId) {
      return Response.json({ success: false, error: "Trace ID is required" }, { status: 400 });
    }

    const trace = await getReasoningTrace(traceId, ctx.workspaceId);

    // 关键修复: trace 不存在视为「数据空」而不是「服务器找不到」
    //   - 前端面板看到 success=true & data=null, 走「暂无推理轨迹」占位
    //   - 避免误判为系统故障, 减少用户对红色错误的认知负担
    if (!trace) {
      return Response.json({ success: true, data: null }, { status: 200 });
    }

    return Response.json({ success: true, data: trace }, { status: 200 });
  } catch (err: any) {
    return Response.json({ success: false, error: err.message }, { status: 500 });
  }
}, "VIEWER");
