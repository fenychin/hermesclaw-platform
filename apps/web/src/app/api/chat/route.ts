import { NextRequest } from "next/server";
import { rateLimit, getClientIp } from "@/lib/rate-limit";
import { ChatMessageSchema, validateBody } from "@/lib/server/validators";
import { buildWorkspaceContext } from "@/lib/workspace";
import { handleChatPost } from "@/lib/server/chat/chat-route-service";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  // 2026-09-01 限流防伪造：原始 x-forwarded-for 可被客户端伪造绕过限流。
  // getClientIp 按 TRUSTED_PROXY_HOPS 从可信代理侧提取真实客户端 IP
  //（生产拓扑 129 反代 + Nginx router-3000 建议 TRUSTED_PROXY_HOPS=1）。
  const ip = getClientIp(req);
  if (!rateLimit(ip, 20, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });

  const body = validateBody(await req.json(), ChatMessageSchema);
  if (body instanceof Response) return body;

  const ctx = await buildWorkspaceContext(req);
  // req.signal：客户端断开/点停止时中止上游 LLM 流与工具循环（停止计费）
  return handleChatPost(body, ctx, { signal: req.signal });
}
