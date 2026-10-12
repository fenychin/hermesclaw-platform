import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/rate-limit";
import { createAuditEntry } from "@/lib/server/audit";
import { SYSTEM_WORKSPACE_ID } from "@/lib/server/system-workspace";
import { fingerprintEmail } from "@/lib/server/invite/token-hash";
import { AuditAction } from "@orrix/agent-os/event-contracts";

/**
 * 邀约注册制：注册 API 已完全关闭
 *
 * I-P2-1 修复：原 register API 保留了完整的用户创建逻辑（创建 User + Workspace +
 * WorkspaceMember + seedUserOnboardingInTx），即使前端 register 页面已移除表单，
 * 攻击者仍可直接 POST /api/auth/register 携带有效 inviteToken 绕过审批流程自行注册。
 *
 * 邀约制下用户创建已全部由 approve 路由处理（管理员审批通过→创建用户→初始密码→
 * 强制改密码），register API 不再承担用户创建职责，直接返回 403。
 *
 * 保留 rate limit + 审计日志，记录所有尝试调用此端点的行为（可识别探测攻击）。
 */
export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);

    // Rate limit: 每分钟 3 次（防探测）
    // 复用 register rate limit key 保持与旧逻辑一致
    const { rateLimitDistributed } = await import("@/lib/rate-limit");
    if (!(await rateLimitDistributed(`register:${ip}`, 3, 60_000))) {
      return NextResponse.json({ error: "请求过于频繁，请稍后重试" }, { status: 429 });
    }

    // 尝试解析 body 获取 email（用于审计），但不做任何处理
    let email = "unknown";
    try {
      const body = await req.json();
      if (typeof body?.email === "string") email = body.email;
    } catch {
      // 非 JSON body，忽略
    }

    // 审计：记录注册尝试（邀约注册制下所有注册请求都是可疑的）
    try {
      await createAuditEntry({
        workspaceId: SYSTEM_WORKSPACE_ID,
        actor: email,
        action: AuditAction.INVITE_TOKEN_REDEEM,
        targetType: "InviteToken",
        targetId: "register-blocked",
        detail: "注册被拒绝: 邀约注册制下注册 API 已关闭",
        riskLevel: "medium",
        triggeredBy: "user",
        contextSnapshot: {
          emailFingerprint: email !== "unknown" ? fingerprintEmail(email) : null,
          ip,
          reason: "register_api_disabled",
        },
      });
    } catch {
      // 审计失败不阻断主流程
    }

    return NextResponse.json(
      {
        error: "邀约注册制下，注册功能已关闭。请通过管理员审批获取账号。",
      },
      { status: 403 }
    );
  } catch (error) {
    console.error("Register API error:", error);
    return NextResponse.json({ error: "请求处理失败" }, { status: 500 });
  }
}
