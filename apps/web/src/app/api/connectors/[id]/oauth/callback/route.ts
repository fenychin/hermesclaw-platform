/**
 * GET /api/connectors/[id]/oauth/callback — 连接器 OAuth 回调（如 GitHub）
 *
 * 用户在 GitHub 授权页同意后，GitHub 把浏览器重定向到本路由：
 *   GET /callback?code=<auth_code>&state=<state>
 *
 * 流程：
 *   1. state 即凭证（5 分钟 TTL、单次有效），反查 pending 会话拿到 workspaceId/connectorId
 *   2. code 换 user access_token（github.com/login/oauth/access_token）
 *   3. 加密写入 ConnectorSetup（encryptedCredentials.accessToken），标记 Connector.status=connected
 *   4. 返回成功页；前端通过 window.opener.postMessage 通知 + 轮询检测 connected 后关闭弹窗
 *
 * 免 RBAC：state 即凭证，GitHub 回调不携带本应用会话（与 notification-channels 回调同款设计）。
 */
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { encryptCredential } from "@/lib/server/crypto";
import {
  exchangeCodeForToken,
  getGitHubUserInfo,
  getGitHubRedirectUri,
} from "@/lib/server/connectors/github-oauth";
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
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? "https";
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
         <p class="muted">回到连接器页面点「GitHub 授权」重新开始</p>`,
      );
    }
    if (session.connectorId !== id) {
      return pageHtml(
        "授权失败",
        `<div class="icon">⚠️</div><h1>授权上下文不匹配</h1><p>当前连接器与授权会话不一致</p>
         <p class="muted">请回到连接器页面重新授权</p>`,
      );
    }

    // 2. code 换 access_token
    const origin = buildPublicOrigin(req);
    const redirectUri = getGitHubRedirectUri(origin, id);
    const tokenInfo = await exchangeCodeForToken(code, redirectUri);

    // 3. 加密写入 ConnectorSetup，标记 connected
    const encrypted = await encryptCredential(tokenInfo.accessToken);
    const encryptedCredentials = JSON.stringify({ accessToken: encrypted });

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
    let display = "GitHub";
    try {
      const user = await getGitHubUserInfo(tokenInfo.accessToken);
      if (user.login) display = `GitHub · ${user.login}`;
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
