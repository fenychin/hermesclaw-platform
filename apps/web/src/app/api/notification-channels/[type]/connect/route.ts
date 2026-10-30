/**
 * POST /api/notification-channels/[type]/connect — 发起通知渠道连接
 *
 * 行为：
 *   - feishu（已配置 OAuth）：返回飞书开放平台官方授权 URL（qrPayload=授权页二维码），
 *     用户用飞书 App 扫码后重定向回 /callback 回调路由完成授权
 *   - feishu（未配置 OAuth）/ wecom：返回本应用自建扫码确认页（qrPayload）
 *   - email：返回 verifyToken，前端拼出"魔法链接"模拟邮箱登录页
 *   - webhook：直接返回错误，应调用 /webhook 子路由
 */
import os from "node:os";
import { withRBAC } from "@/lib/server/api-handler";
import { ApiResponse } from "@/lib/server/api-response";
import {
  startConnect,
  type NotificationChannelType,
} from "@/lib/server/notification-channels/store";
import { isFeishuOAuthConfigured } from "@/lib/server/notification-channels/feishu-oauth";
import { isWecomOAuthConfigured } from "@/lib/server/notification-channels/wecom-oauth";
import type { WorkspaceContext } from "@/lib/workspace";

const SUPPORTED: NotificationChannelType[] = ["email", "feishu", "wecom"];

/** 取本机第一个非内部 IPv4（手机同 WiFi 下可访问） */
function lanIpv4(): string | null {
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const net of nets ?? []) {
      if (net.family === "IPv4" && !net.internal) return net.address;
    }
  }
  return null;
}

/**
 * 按请求头构造二维码用的 origin。
 * 手机扫 localhost/127.0.0.1 打不开 → 自动替换为本机局域网 IP。
 * 反向代理场景优先 x-forwarded-host / x-forwarded-proto。
 */
function buildScanOrigin(req: Request): string {
  const h = req.headers;
  // 2026-10-07 修复：多级反代叠加 X-Forwarded-Host 为逗号串 → 取第一个值
  const rawHost = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const host = rawHost.split(",")[0]?.trim() || "localhost:3000";
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  // 反代场景传了 x-forwarded-proto 就直接用（同样可能是逗号串，取第一个）；本地访问默认 http，非本地（部署域名）默认 https
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? (isLocal ? "http" : "https");
  let hostname = host;
  if (isLocal) {
    const lan = lanIpv4();
    if (lan) {
      const port = host.split(":")[1] ?? "3000";
      hostname = `${lan}:${port}`;
    }
  }
  return `${proto}://${hostname}`;
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = withRBAC<{ params: Promise<{ type: string }> }>(
  async (
    req: Request,
    ctx: WorkspaceContext,
    { params }: { params: Promise<{ type: string }> },
  ) => {
    const { type } = await params;
    if (!SUPPORTED.includes(type as NotificationChannelType)) {
      return ApiResponse.error("不支持的渠道类型", 400);
    }
    const t = type as NotificationChannelType;
    // 记录扫码发起人：OAuth 成功后回调路由据此自动激活该用户的 ImUserBinding（免绑定码）
    const { session, binding } = startConnect(
      ctx.workspaceId,
      t,
      buildScanOrigin(req),
      ctx.userId ? { userId: ctx.userId, role: ctx.role } : undefined,
    );
    return ApiResponse.ok({
      type: t,
      status: binding.status,
      qrPayload: session.qrPayload ?? null,
      verifyToken: session.verifyToken ?? null,
      // 提供完整的"魔法链接"，前端直接跳转
      verifyUrl: session.verifyToken
        ? `/workspace/automations?email-verify=${t}&token=${session.verifyToken}`
        : null,
      // v3.00.25 真实性落地：IM 是否已配置官方 OAuth 凭据。未配置时扫码走本应用
      // 自建确认页（演示授权），前端明确提示「正式推送需管理员配置渠道凭据」，
      // 避免「连接成功」假象与执行面真实分发能力脱节。
      oauthConfigured:
        t === "feishu" ? isFeishuOAuthConfigured() : t === "wecom" ? isWecomOAuthConfigured() : null,
      startedAt: new Date(session.startedAt).toISOString(),
      expiresInSec: 300,
    });
  },
  "MEMBER",
);
