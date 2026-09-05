import { NextRequest, NextResponse } from "next/server";
import { rateLimitDistributed, getClientIp } from "@/lib/rate-limit";
import { z } from "zod";
import {
  createWechatLoginState,
  buildWechatQrConnectUrl,
  isWechatMock,
} from "@/lib/server/wechat";

// ============================================================
// POST /api/auth/wechat/qr —— 创建微信扫码会话
//
// - mock 通道（决策 2A）：返回 qrContent 模拟协议串，前端用
//   qrcode-generator 本地渲染；扫码确认由 /mock-confirm 推进
// - 真实通道：返回 open.weixin.qq.com qrconnect 扫码页地址
//
// 状态行 5 分钟有效，state 为 64 位十六进制随机串（CSRF 防护 +
// 轮询凭证，不可枚举）。登录凭证签发在 /status 完成前不涉及。
// ============================================================

const qrSchema = z.object({
  mode: z.enum(["login", "bind"]).default("login"),
});

export async function POST(req: NextRequest) {
  try {
    const ip = getClientIp(req);
    if (!(await rateLimitDistributed(`wechat:qr:ip:${ip}`, 10, 60_000))) {
      return NextResponse.json({ error: "请求过于频繁，请稍后重试" }, { status: 429 });
    }

    const body = await req.json().catch(() => ({}));
    const validation = qrSchema.safeParse(body ?? {});
    if (!validation.success) {
      return NextResponse.json({ error: "参数错误" }, { status: 400 });
    }
    const { mode } = validation.data;

    const state = await createWechatLoginState(mode, ip);
    const expiresIn = Math.max(0, Math.floor((state.expiresAt.getTime() - Date.now()) / 1000));

    if (isWechatMock()) {
      return NextResponse.json({
        mode: "mock",
        state: state.state,
        qrContent: `mock://wechat-scan/${state.state}`,
        expiresIn,
      });
    }

    const redirectUri =
      process.env.WECHAT_REDIRECT_URI || `${req.nextUrl.origin}/api/auth/wechat/callback`;
    return NextResponse.json({
      mode: "wechat",
      state: state.state,
      qrConnectUrl: buildWechatQrConnectUrl(redirectUri, state.state),
      expiresIn,
    });
  } catch (error) {
    console.error("WeChat QR API error:", error);
    return NextResponse.json({ error: "二维码生成失败，请稍后重试" }, { status: 500 });
  }
}
