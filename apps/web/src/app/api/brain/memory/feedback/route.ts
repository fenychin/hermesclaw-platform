/**
 * /api/brain/memory/feedback — 用户对召回/列表条目的反馈端点（v3.44.13-dev）
 *
 * 职责：
 *   - 调用 agent-memory-service.recordMemoryFeedback
 *   - 调整 confidence（useful × 1.1 上限 1.0 / useless × 0.5）
 *   - 连续 3 次 useless 触发自动归档
 *   - 写 AuditLog (action="memory.feedback")
 *
 * 设计要点（CLAUDE.md §14.4）：
 *   - 错误响应必须三段：发生了什么 / 为什么 / 下一步做什么
 *   - 不是技术错误码直接抛（CLAUDE.md §14.2 业务语言翻译）
 */

import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import { recordMemoryFeedback } from "@/lib/server/memory/agent-memory-service";
import { writeAuditLog } from "@/lib/server/audit";

export const POST = withRBAC(async (req: Request, ctx: { workspaceId: string; user?: { email?: string; id?: string } }) => {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return ApiResponse.apiError(
        "反馈内容格式不正确，请重新选择并提交",
        400,
        "INVALID_REQUEST_BODY",
      );
    }

    const { memoryId, useful, reason } = body as {
      memoryId?: string;
      useful?: boolean;
      reason?: string;
    };

    // 业务语言校验（避免前端错传布尔字符串 / 数字）
    if (!memoryId || typeof memoryId !== "string") {
      return ApiResponse.apiError(
        "缺少记忆条目标识，无法记录反馈",
        400,
        "MISSING_MEMORY_ID",
      );
    }
    if (typeof useful !== "boolean") {
      return ApiResponse.apiError(
        "反馈类型不正确，请明确选择「有用」或「无用」",
        400,
        "INVALID_USEFUL_FLAG",
      );
    }

    const workspaceId = ctx.workspaceId as string;
    const actor =
      (ctx.user?.email as string | undefined) ??
      (ctx.user?.id as string | undefined) ??
      "user";

    const result = await recordMemoryFeedback({
      memoryId,
      workspaceId,
      useful,
      actor,
      reason: typeof reason === "string" ? reason : undefined,
    });

    // 审计日志（写到 AuditLog，与现有 memory.* action 一致风格）
    writeAuditLog({
      actor,
      action: "memory.feedback",
      targetType: "memory",
      targetId: memoryId,
      detail: `useful=${useful}${
        result.archived ? "（连续 3 次无用，已自动归档）" : ""
      }, confidence: ${result.newConfidence}`,
      riskLevel: "low",
      workspaceId,
      contextSnapshot: {
        feedback: useful ? "useful" : "useless",
        confidence: result.newConfidence,
        previousStatus: result.archived ? "active" : result.memoryStatus,
        newStatus: result.memoryStatus,
      },
    }).catch((err: unknown) => {
      console.error("[feedback] Failed to write audit log:", err);
    });

    const responseBody = {
      memoryId,
      newConfidence: result.newConfidence,
      memoryStatus: result.memoryStatus,
      archived: result.archived ?? false,
      message: useful
        ? result.archived
          ? "已记录您的反馈"
          : "已记录您的反馈，这条记忆会被更多 Agent 优先召回"
        : result.archived
          ? "连续多次标记为无用，已自动归档此记忆以减少干扰"
          : "已记录您的反馈，这条记忆的优先级已被下调",
    };

    return ApiResponse.ok(responseBody);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    // 三段式错误（CLAUDE.md §14.4）
    if (message.includes("not found")) {
      return ApiResponse.apiError(
        "找不到该记忆条目，可能已被删除",
        404,
        "MEMORY_NOT_FOUND",
      );
    }
    if (message.includes("Unauthorized")) {
      return ApiResponse.apiError(
        "无权操作其他工作区的记忆",
        403,
        "CROSS_WORKSPACE_ACCESS",
      );
    }
    return ApiResponse.apiError(
      "反馈提交失败，请稍后重试",
      500,
      "FEEDBACK_FAILED",
    );
  }
}, "MEMBER");
