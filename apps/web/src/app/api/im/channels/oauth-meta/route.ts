/**
 * GET /api/im/channels/oauth-meta
 *
 * 只读元信息：自动化（notification-channels）OAuth 应用凭据是否已配置。
 * 供 IM 渠道页判断能否「一键沿用」飞书/企微应用凭据（减少重复配置）。
 * 仅返回非密钥字段（appId/corpId/agentId、布尔），不回传任何 secret。
 */
import { successResponse } from "@/lib/api-utils"
import { buildWorkspaceContext } from "@/lib/workspace"
import { getImOAuthMeta } from "@/lib/server/im/channel-accounts"

export const dynamic = "force-dynamic"

export async function GET(request: Request): Promise<Response> {
  // 需登录（workspace 上下文），与渠道列表接口一致；页面本身 adminOnly
  await buildWorkspaceContext(request)
  return successResponse({ meta: getImOAuthMeta() })
}