import "server-only";

// ============================================================
// SMS 通道抽象 —— 当前启用 mock 通道（决策 1A）
//
// 接口按真实通道设计：切换 provider 只需设置环境变量
//   SMS_PROVIDER=mock | aliyun
//   SMS_SIGN_NAME=ORRIX
//   SMS_TEMPLATE_CODE=SMS_xxxxxxxx
//   SMS_ACCESS_KEY_ID / SMS_ACCESS_KEY_SECRET
// 接入阿里云时仅需实现 sendViaAliyun（Dysmsapi SendSms），
// 上层限流/验证码/防枚举逻辑与本模块解耦，无需改动。
// ============================================================

export type SmsProvider = "mock" | "aliyun";

export function getSmsProvider(): SmsProvider {
  const env = process.env.SMS_PROVIDER;
  // 生产环境 fail-closed：必须显式指向已接入的真实通道，禁止静默降级到 mock
  // （mock 会把验证码明文写入服务端日志）
  if (process.env.NODE_ENV === "production") {
    if (env === "aliyun") return "aliyun";
    throw new Error("SMS_PROVIDER 未配置或未指向已接入通道（生产环境禁止 mock）");
  }
  return env === "aliyun" ? "aliyun" : "mock";
}

/** 手机号掩码（审计/日志防泄露）：138****5678 */
export function maskPhone(phone: string): string {
  if (phone.length !== 11) return "***";
  return `${phone.slice(0, 3)}****${phone.slice(7)}`;
}

async function sendViaMock(phone: string, code: string): Promise<void> {
  // mock 通道：验证码仅输出到服务端日志，绝不返回给前端（防枚举）
  console.info(`[sms:mock] 发送验证码至 ${maskPhone(phone)}: ${code}（5 分钟内有效，仅开发环境）`);
}

async function sendViaAliyun(_phone: string, _code: string): Promise<void> {
  // 决策 1A：aliyun 通道待接入（签名/模板审核通过后实现 Dysmsapi SendSms）
  // fail-closed：未接入前显式报错，不允许静默降级导致用户收不到验证码
  throw new Error("SMS_PROVIDER=aliyun 通道尚未接入，请改用 SMS_PROVIDER=mock 或完成阿里云短信集成");
}

/** 发送验证码短信（调用方已完成限流与防枚举检查） */
export async function sendSmsCode(phone: string, code: string): Promise<void> {
  const provider = getSmsProvider();
  if (provider === "aliyun") {
    await sendViaAliyun(phone, code);
    return;
  }
  await sendViaMock(phone, code);
}
