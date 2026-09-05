import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { resolveAuthSecret } from "@/lib/auth-secret";

// ============================================================
// OTP Login Ticket —— 验证码登录 / 微信扫码登录的会话建立凭证
//
// 流程：/api/auth/sms/login 或微信状态轮询完成身份校验后签发
// ticket → 前端 signIn("credentials", { email, otpTicket }) →
// authorize 凭 ticket 建立 JWT 会话（不经过密码）。
//
// 安全设计：
// - HMAC-SHA256 签名 + timingSafeEqual 恒时比对，不可伪造
// - 绑定 userId，60 秒有效期，攻击者无法用 ticket 登录其他账户
// - 票据不含敏感信息（仅 userId + 过期时间）
// ============================================================

const TICKET_TTL_MS = 60 * 1000;

function sign(payload: string): string {
  return createHmac("sha256", resolveAuthSecret()).update(payload).digest("base64url");
}

/** 为已通过验证码/微信校验的用户签发一次性登录票据（60 秒有效） */
export function createOtpTicket(userId: string): string {
  const expiresAt = Date.now() + TICKET_TTL_MS;
  const payload = `${userId}|${expiresAt}`;
  return `${expiresAt}.${sign(payload)}`;
}

/** 校验登录票据：签名 + 有效期 + userId 绑定 */
export function verifyOtpTicket(userId: string, ticket: string): boolean {
  const dotIndex = ticket.indexOf(".");
  if (dotIndex <= 0) return false;
  const expiresAt = Number(ticket.slice(0, dotIndex));
  const signature = ticket.slice(dotIndex + 1);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  const expected = sign(`${userId}|${expiresAt}`);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
