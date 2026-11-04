import { NextRequest } from "next/server";
import { rateLimit, getClientIp } from "@/lib/rate-limit";
import { ChatMessageSchema, validateBody } from "@/lib/server/validators";
import { buildWorkspaceContext } from "@/lib/workspace";
import { handleChatPost } from "@/lib/server/chat/chat-route-service";
import { stopBackgroundChatRun } from "@/lib/server/background-chat-store";

export const runtime = "nodejs";

/**
 * 请求体大小上限（字节）。
 * 稳定性修复（2026-09-03）：多模态消息以 base64 内嵌图片，validator 仅限制单张
 * 图片字符数，理论上消息数组可携带 ~GB 级 JSON 直接打满内存。此处按原始
 * Content-Length / 实际文本长度硬限 25MB（约等于 20 张合法上限图片）。
 */
const MAX_CHAT_BODY_BYTES = 25 * 1024 * 1024;

export async function POST(req: NextRequest) {
  // 2026-09-01 限流防伪造：原始 x-forwarded-for 可被客户端伪造绕过限流。
  // getClientIp 按 TRUSTED_PROXY_HOPS 从可信代理侧提取真实客户端 IP
  //（生产拓扑 129 反代 + Nginx router-3000 建议 TRUSTED_PROXY_HOPS=1）。
  const ip = getClientIp(req);
  // 2026-11-05：20 → 60/60s。SSE 断流重连是「整轮重发」（每次 attempt 一个 POST，
  // 单次发送最多 6 次 attempt）叠加用户重试，20/min 会被重连风暴自己烧光，
  // 后续请求全部 429。60/min 在防滥用与重连余量之间取衡。
  if (!rateLimit(ip, 60, 60_000))
    return Response.json({ error: "过于频繁，请稍后重试" }, { status: 429 });

  const declaredLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_CHAT_BODY_BYTES) {
    return Response.json({ error: "请求体过大" }, { status: 413 });
  }

  const rawText = await req.text();
  if (rawText.length > MAX_CHAT_BODY_BYTES) {
    return Response.json({ error: "请求体过大" }, { status: 413 });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  const body = validateBody(parsedJson, ChatMessageSchema);
  if (body instanceof Response) return body;

  const ctx = await buildWorkspaceContext(req);
  // 2026-11-03 重连去重：SSE 断流重发时客户端带上旧 runId，先停掉旧后台运行
  //（旧流与新流是同一问题的重复生成，避免双份计费）
  const prevBgRunId = req.headers.get("x-prev-bg-run-id");
  if (prevBgRunId) stopBackgroundChatRun(prevBgRunId);
  // req.signal：客户端断开/点停止时中止上游 LLM 流与工具循环（停止计费）
  // 2026-11-03 后台持久化模式：signal 仅表示「响应通道断开」，后台生成继续
  return handleChatPost(body, ctx, { signal: req.signal, request: req });
}
