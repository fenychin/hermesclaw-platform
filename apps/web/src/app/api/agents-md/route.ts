/**
 * GET /api/agents-md —— 读取 AGENTS.md 最高规则文档
 *
 * P0 上下文安全边界（第一批紧急止血）：
 *   此端点已关闭公开访问。AGENTS.md 属 RESTRICTED 资源类（governance_file），
 *   永不可作为 LLM 上下文或公开 API 响应返回。
 *
 *   - 未认证请求：返回 401 Unauthorized
 *   - 已认证但非 ADMIN/OWNER 角色：返回 403 Forbidden
 *   - ADMIN/OWNER 角色：返回 410 Gone，提示使用治理控制台
 *
 *   此端点原用于前端展示 AGENTS.md 内容，现已由治理控制台（/brain、/settings）接管。
 *   完整的 Context Broker 实现将在第二批架构修复中落地。
 *
 * @deprecated 此路由已下线，保留仅为向后兼容返回 410/401/403。
 */
import { NextRequest } from "next/server";
import { successResponse, errorResponse } from "@/lib/api-utils";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  // P0 上下文安全边界：AGENTS.md 属 RESTRICTED 资源，不再公开访问

  // 1. 认证校验
  const session = await getServerSession(authOptions).catch(() => null);
  if (!session?.user) {
    return errorResponse("Unauthorized", 401);
  }

  // 2. 角色校验（仅 ADMIN/OWNER 可访问，但仍不返回内容）
  const role = (session.user as { role?: string }).role;
  if (role !== "ADMIN" && role !== "OWNER") {
    return errorResponse("Forbidden", 403);
  }

  // 3. 即使是 ADMIN/OWNER，也不再通过此端点返回 AGENTS.md 全文
  //    治理控制台（/brain、/settings）应通过专用治理 API 访问，且经 Context Broker 管控
  return successResponse({
    deprecated: true,
    message:
      "此端点已下线。AGENTS.md 属 RESTRICTED 资源，不可通过 API 直接读取。请使用治理控制台（/brain、/settings）查看配置。",
    guidance: "如需查看治理规则，请前往 /brain