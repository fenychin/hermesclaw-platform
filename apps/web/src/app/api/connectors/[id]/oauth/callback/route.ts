/**
 * GET /api/connectors/[id]/oauth/callback — 连接器 OAuth 回调（GitHub / Gmail / Outlook）
 *
 * 用户在授权页同意后，平台把浏览器重定向到本路由：
 *   GET /callback?code=<auth_code>&state=<state>
 *
 * 流程：
 *   1. state 即凭证（5 分钟 TTL、单次有效），反查 pending 会话拿到 workspaceId/connectorId
 *   2. 按连接器 registryType 分发到对应 provider，用 code 换 access_token（+ refresh_token）
 *   3. 加密写入 ConnectorSetup（encryptedCredentials.accessToken/.refreshToken），标记 Connector.status=connected
 *   4. 返回成功页；前端通过 window.opener.postMessage 通知 + 轮询检测 connected 后关闭弹窗
 *
 * 免 RBAC：state 即凭证，回调不携带本应用会话（与 notification-channels 回调同款设计）。
 */
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { encryptCredential } from "@/lib/server/crypto";
import {
  getOAuthProvider,
  isOAuthRegistryType,
  getZohoUserCredentialsOverride,
} from "@/lib/server/connectors/oauth-providers";
import { consumeConnectorOAuth } from "@/lib/server/connectors/connector-oauth-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function pageHtml(title: string, bodyHtml: string): Response {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, "PingFang SC", sans-serif;
         background: #0a0a0a; color: #fafafa; display: flex; min-height: 100vh;
         align-items: center; justify-content: center; }
  .card { text-align: center; padding: 2rem 1.5rem; max-width: 22rem; }
  .icon { font-size: 2.5rem; margin-bottom: 0.5rem; }
  h1 { font-size: 1.15rem; margin: 0.4rem 0 0.6rem; }
  p { font-size: 0.85rem; color: #a1a1a1; line-height: 1.6; margin: 0.3rem 0; }
  .muted { font-size: 0.75rem; color: #525252; margin-top: 1rem; }
</style>
</head>
<body><div class="card">${bodyHtml}</div></body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

/** 构造公网 origin（与 start 路由一致，用 agent 统一解析） */
function buildPublicOrigin(req: Request): string {
  const h = req.headers;
  // 2026-10-07 修复：多级反代叠加 X-Forwarded-Host 为逗号串 → 取第一个值，
  // 保证此处计算的 redirect_uri 与 start 时完全一致（Zoho 换 token 强校验）
  const rawHost = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const host = rawHost.split(",")[0]?.trim() || "localhost:3000";
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "https";
  return `${proto}://${host}`;
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const url = new URL(req.url);
    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";

    if (!code || !state) {
      return pageHtml(
        "授权失败",
        `<div class="icon">⚠️</div><h1>授权失败</h1><p>回调缺少 code 或 state 参数</p>
         <p class="muted">请回到电脑端连接器页面重新授权</p>`,
      );
    }

    // 1. state 即凭证：反查 pending 会话（单次有效，防重放）
    const session = consumeConnectorOAuth(state);
    if (!session) {
      return pageHtml(
        "授权失败",
        `<div class="icon">⚠️</div><h1>授权已失效</h1><p>授权回调已过期或已被消费，请重新发起授权</p>
         <p class="muted">回到连接器页面重新开始</p>`,
      );
    }
    if (session.connectorId !== id) {
      return pageHtml(
        "授权失败",
        `<div class="icon">⚠️</div><h1>授权上下文不匹配</h1><p>当前连接器与授权会话不一致</p>
         <p class="muted">请回到连接器页面重新授权</p>`,
      );
    }

    // 1.5 按连接器 registryType 确定 OAuth provider
    const connector = await prisma.connector.findUnique({ where: { id } });
    if (!connector) {
      return pageHtml(
        "授权失败",
        `<div class="icon">⚠️</div><h1>连接器不存在</h1><p>授权目标连接器不存在</p>`,
      );
    }
    const config = connector.config as Record<string, unknown> | null;
    const registryType = (config?.registryType as string | null) ?? "";
    if (!isOAuthRegistryType(registryType)) {
      return pageHtml(
        "授权失败",
        `<div class="icon">⚠️</div><h1>通道不支持</h1><p>该连接器未接入 OAuth 一键授权通道</p>
         <p class="muted">请回到连接器页面使用「保存并连接」填写凭据</p>`,
      );
    }
    const provider = getOAuthProvider(registryType);

    // 2. code 换 access_token（+ refresh_token）
    // 2026-10-07：与 start 路由同款用户级凭据兜底 —— 服务端 env 未配置时用
    // ConnectorSetup 里用户保存的 Client ID/Secret 换 token。
    const origin = buildPublicOrigin(req);
    const redirectUri = provider.getRedirectUri(origin, id);
    const userOverride = await getZohoUserCredentialsOverride(
      session.workspaceId,
      id,
      registryType,
    );
    const tokenInfo = await provider.exchangeCodeForToken(
      code,
      redirectUri,
      userOverride.clientId && userOverride.clientSecret ? userOverride : undefined,
    );

    // 3. 加密写入 ConnectorSetup，标记 connected
    const encryptedAccess = await encryptCredential(tokenInfo.accessToken);
    const encryptedRefresh = tokenInfo.refreshToken
      ? await encryptCredential(tokenInfo.refreshToken)
      : null;
    const encryptedCredentials = JSON.stringify({
      accessToken: encryptedAccess,
      ...(encryptedRefresh ? { refreshToken: encryptedRefresh } : {}),
    });

    await prisma.$transaction([
      prisma.connectorSetup.upsert({
        where: {
          workspaceId_connectorId: {
            workspaceId: session.workspaceId,
            connectorId: id,
          },
        },
        create: {
          workspaceId: session.workspaceId,
          connectorId: id,
          encryptedCredentials,
          status: "active",
          configuredBy: session.userId ?? "system",
          riskLevel: "low",
        },
        update: {
          encryptedCredentials,
          status: "active",
          updatedAt: new Date(),
        },
      }),
      prisma.connector.update({
        where: { id },
        data: { status: "connected", lastSync: new Date().toISOString() },
      }),
    ]);

    // 4. 获取用户信息用于展示（失败不阻断主流程）
    let display = provider.displayName;
    try {
      const user = await provider.getUserInfo(tokenInfo.accessToken);
      const label = user.login ?? user.email ?? user.name;
      if (label) display = `${provider.displayName} · ${label}`;
    } catch {
      // 展示信息失败不阻断授权成功
    }

    // 5. 成功页：通知父窗口 + 自动关闭
    const notifyScript = `window.opener && window.opener.postMessage({ __connectorOAuth: true, connectorId: ${JSON.stringify(id)} }, "*");`;
    return pageHtml(
      "授权成功",
      `<div class="icon">✅</div>
       <h1>已连接 ${display}</h1>
       <p>授权成功，回到电脑端连接器页面即可使用</p>
       <p class="muted">若无反应，请手动回到连接器页面查看状态</p>
       <script>${notifyScript}setTimeout(function(){window.close()}, 1500);</script>`,
    );
  } catch (err) {
    logger.error("GET /api/connectors/[id]/oauth/callback: 失败", {
      error: err instanceof Error ? err.message : "未知错误",
    });
    return pageHtml(
      "授权失败",
      `<div class="icon">⚠️</div>
       <h1>授权失败</h1>
       <p>${err instanceof Error ? err.message : "未知错误"}</p>
       <p class="muted">请回到电脑端连接器页面重新授权</p>`,
    );
  }
}
