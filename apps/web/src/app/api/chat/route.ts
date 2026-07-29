import { NextRequest } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { ChatMessageSchema, validateBody } from "@/lib/server/validators";
import { buildWorkspaceContext } from "@/lib/workspace";
import { handleChatPost } from "@/lib/server/chat/chat-route-service";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") || "unknown";
  if (!rateLimit(ip, 20, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });

  const body = validateBody(await req.json(), ChatMessageSchema);
  if (body instanceof Response) return body;

  const ctx = await buildWorkspaceContext(req);
  return handleChatPost(body, ctx);
}
