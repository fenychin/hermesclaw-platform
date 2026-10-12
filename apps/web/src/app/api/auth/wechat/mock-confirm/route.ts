import { NextRequest, NextResponse } from "next/server";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { z } from "zod";
import { confirmMockScan, isWechatMock } from "@/lib/server/wechat";

// ============================================================
// POST /api/auth/wechat/mock-confirm —— mock 通道模拟扫码确认
//
// 仅 mock 模式可用（决策 2A）：配置真实通道后本接口自动 404，
// 不遗留生产后门。生产环境 isWechatMock() 恒为 false
// （未配置真实通道时 mock 仅在非生产生效）。
// ============================================================

const schema = z.object({
  state: z.string().regex(/^[a-f0-9]{64}$/, "state 参数无效"),
});

export async function POST(req: NextRequest) {
  if (!isWechatMock()) {
    return NextResponse.json({ error: "Not Found" }, { status: 404 });
  }

  try {
    const ip = getClientIp(req);
    if (!(await rateLimitDistributed(`wechat:mock:ip:${ip}`, 30, 60_000))) {
      return NextResponse.json({ error: "请求过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json().catch(() => ({}));
    const validation = schema.safeParse(body ?? {});
    if (!validation.success) {
      return NextResponse.json({ error: "参数错误" }, { status: 400 });
    }

    const ok = await confirmMockScan(validation.data.state);
    if (!ok) {
      return NextResponse.json({ error: "二维码已失效，请刷新后重试" }, { status: 400 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("WeChat mock-confirm API error:", error);
    return NextResponse.json({ error: "操作失败，请稍后重试" }, { status: 500 });
  }
}
