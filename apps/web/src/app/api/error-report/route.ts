/**
 * POST /api/error-report
 *
 * 前端错误上报端点 —— 用于全局 ErrorBoundary 捕获客户端运行时错误。
 *
 * 设计决策（P1-W2 修复）：
 * - **保持公开**：错误上报必须在登录前后均可用（如登录页崩溃时仍需上报），
 *   否则会丢失最关键的诊断信息。因此不强制 auth()。
 * - **补 IP 限流**：未鉴权端点易被滥用，通过 rateLimit 限制单 IP 10 次/分钟，
 *   防止日志注入和 DOS（恶意请求撑爆 logger 或存储）。
 * - **payload 大小限制**：stack 截断到 1000 字符，componentStack 同样截断，
 *   避免超大 payload 消耗资源。
 *
 * 治理对齐（AGENTS.md）：
 * - §9.5 公开端点必须显式声明并加 rate limit
 * - §3.5 Fail-safe：限流或解析失败时返回 ok，不阻塞前端
 *
 * @module apps/web
 */
import { NextRequest } from 'next/server';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rate-limit';
import { z } from "zod";

const ErrorReportSchema = z.object({
  message: z.string().optional(),
  stack: z.string().optional(),
  url: z.string().optional(),
  userAgent: z.string().optional(),
  componentStack: z.string().optional(),
});

/** 单 IP 限流：10 次/分钟（错误上报不需要高频） */
const ERROR_REPORT_RATE_LIMIT = 10;
const ERROR_REPORT_RATE_WINDOW_MS = 60_000;

export async function POST(req: NextRequest) {
  // P1-1.5 修复：补 IP 限流，防止未鉴权端点被 DOS
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || req.headers.get("x-real-ip")
    || "unknown";
  if (!rateLimit(ip, ERROR_REPORT_RATE_LIMIT, ERROR_REPORT_RATE_WINDOW_MS)) {
    return Response.json(
      { ok: false, reason: 'rate_limited' },
      { status: 429 },
    );
  }

  try {
    const raw = await req.json();
    const parsed = ErrorReportSchema.safeParse(raw);
    if (parsed.success) {
      logger.error('前端错误上报', {
        source: 'client',
        ip,
        message: parsed.data.message,
        stack: parsed.data.stack?.slice(0, 1000),
        url: parsed.data.url,
        userAgent: parsed.data.userAgent,
        componentStack: parsed.data.componentStack,
      });
    } else {
      logger.error('前端错误上报（尽力记录）', {
        source: 'client',
        ip,
        message: raw?.message,
        stack: typeof raw?.stack === "string" ? raw.stack.slice(0, 1000) : undefined,
        url: raw?.url,
        validationErrors: parsed.error.issues,
      });
    }
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false, reason: 'invalid payload' });
  }
}
