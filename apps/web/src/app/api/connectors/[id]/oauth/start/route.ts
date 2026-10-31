/**
 * POST /api/connectors/[id]/oauth/start — 发起连接器 OAuth 一键授权（如 GitHub / Gmail / Outlook）
 *
 * 流程：
 *   1. 校验连接器存在且属于当前 workspace，且支持 OAuth（credentialKind === "oauth2"）
 *   2. 按连接器 registryType 分发到对应 provider（github / gmail / outlook），检查平台已配置
 *   3. 登记 pending 会话（state → workspaceId/connectorId），构造平台授权 URL
 *   4. 返回 { authorizeUrl }，前端跳转到该 URL 完成授权
 *
 * 说明：真正的 code 换 token 在 oauth/callback 完成（免 RBAC，state 即凭证）。
 */
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { successResponse, errorResponse } from "@/lib/api-utils";
import { withRBAC, type RouteContext } from "@/lib/server/api-handler";
import { type WorkspaceContext } from "@/lib/workspace";
import { actorFromSession } from "@/lib/server/audit";
import {
  getOAuthProvider,
  isOAuthRegistryType,
  getUserCredentialOverride,
} from "@/lib/server/connectors/oauth-providers";
import { startConnectorOAuth } from "@/lib/server/connectors/connector-oauth-store";
import { createPkcePair } from "@/lib/connectors/pkce";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 按请求头构造本应用对外可访问的 origin（OAuth 需回跳，必须是非局域网公网地址） */
function buildPublicOrigin(req: Request): string {
  const h = req.headers;
  // 2026-10-07 修复：多级反代（129 宝塔 → 源站 Nginx）会把 X-Forwarded-Host
  // 叠加为 "a, b" 逗号串，整串拼进 origin 会污染 OAuth redirect_uri
  // （Zoho 回跳校验失败，授权静默中断）。按规范取第一个（最外层客户端可见）主机。
  const rawHost = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const host = rawHost.split(",")[0]?.trim() || "localhost:3000";
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "https";
  return `${proto}://${host}`;
}

export const POST = withRBAC(
  async (
    req: Request,
    ctx: WorkspaceContext,
    { params }: RouteContext<{ id: string }>,
  ) => {
    try {
      const { id } = await params;

      const connector = await prisma.connector.findUnique({ where: { id } });
      if (!connector) return errorResponse("连接器不存在", 404);
      if (connector.workspaceId !== ctx.workspaceId)
        return errorResponse("无权访问该连接器", 403);

      const config = connector.config as Record<string, unknown> | null;
      const credentialKind = config?.credentialKind ?? null;
      const authType = config?.authType ?? null;
      const registryType = (config?.registryType as string | null) ?? "";

      // 仅 OAuth2 连接器支持一键授权
      if (credentialKind !== "oauth2" && authType !== "oauth2") {
        return errorResponse("该连接器不支持 OAuth 一键授权，请改用「保存并连接」填写凭据", 400);
      }
      // 仅已注册 OAuth 通道的 registryType 支持一键授权
      if (!isOAuthRegistryType(registryType)) {
        return errorResponse(
          "该连接器暂未接入 OAuth 一键授权通道，请使用「保存并连接」填写凭据",
          400,
        );
      }

      const provider = getOAuthProvider(registryType);
      // 2026-10-07 简化配置流程：服务端 env 未配置时，用户在表单填了 Client ID/Secret
      // （ConnectorSetup 已保存）也可一键授权 —— Refresh Token 由回调自动换取。
      // 2026-10-30：override 泛化到 slack / notion / hubspot（getUserCredentialOverride）。
      const userOverride = await getUserCredentialOverride(
        ctx.workspaceId,
        connector.id,
        registryType,
      );
      const hasUserCredentials = Boolean(userOverride.clientId && userOverride.clientSecret);
      if (!provider.isConfigured() && !hasUserCredentials) {
        return errorResponse(
          // 2026-10-31：文案修正——原「Refresh Token 无需手填，授权时自动获取」对
          // GitHub OAuth App 不成立（其不签发 refresh token）；改为平台中性表述
          `${provider.displayName} OAuth 未配置：请在下方表单填写 Client ID 与 Client Secret 并保存后重试（授权令牌由回调自动写入，无需手填），或由管理员配置服务端环境变量`,
          503,
        );
      }

      const origin = buildPublicOrigin(req);
      // 2026-10-12：redirect_uri 一律走 provider（Zoho 内部解析为统一回调
      // /api/connectors/zoho-oauth/callback，回调侧同函数保证逐字一致；
      // ZOHO_OAUTH_REDIRECT_URI 覆盖契约同时恢复生效）。此前 zoho 分支在此
      // 内联拼接，与 getZohoRedirectUri 双轨并行，env 覆盖被静默架空。
      const redirectUri = provider.getRedirectUri(origin, connector.id);
      const userId = await actorFromSession().catch(() => undefined);
      // 2026-10-31：PKCE（RFC 7636）——requiresPkce 平台（HubSpot 新应用）在发起时
      // 生成 verifier/challenge，challenge 进授权 URL，verifier 暂存 state 会话
      //（5 分钟 TTL、单次有效），回调换 token 时回传
      const pkce = provider.requiresPkce ? createPkcePair() : null;
      const state = startConnectorOAuth({
        workspaceId: ctx.workspaceId,
        connectorId: connector.id,
        userId,
        codeVerifier: pkce?.verifier,
      });
      const authorizeUrl = provider.buildAuthorizeUrl({
        redirectUri,
        state,
        override: hasUserCredentials ? userOverride : undefined,
        codeChallenge: pkce?.challenge,
      });

      return successResponse({
        authorizeUrl,
        redirectUri,
        state,
        connectorId: connector.id,
        message: `已生成 ${provider.displayName} 授权链接，跳转后完成授权即可激活「${connector.name}」`,
      });
    } catch (error) {
      logger.error("POST /api/connectors/[id]/oauth/start: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      });
      return errorResponse("发起 OAuth 授权失败");
    }
  },
  "MEMBER",
);
