import { handlers } from "@/lib/auth";
import { NextResponse } from "next/server";

/**
 * Auth.js v5 catch-all route handler。
 *
 * 包装 handlers.GET / handlers.POST，添加异常兜底：
 * —— 若 handlers 初始化失败（如 Prisma 连接异常），返回 500 JSON 而非让 Next.js 抛 404。
 * —— 生产环境不暴露内部错误详情。
 */
async function safeHandler(
  method: "GET" | "POST",
  request: Request,
): Promise<Response> {
  try {
    const handler = handlers[method];
    return await handler(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[auth] ${method} handler error:`, message);
    return NextResponse.json(
      {
        error: "Auth service unavailable",
        ...(process.env.NODE_ENV === "development" ? { details: message } : {}),
      },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  return safeHandler("GET", request);
}

export async function POST(request: Request) {
  return safeHandler("POST", request);
}
