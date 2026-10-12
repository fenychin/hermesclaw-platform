import "server-only";
import { createHash, randomInt } from "node:crypto";
import { prisma } from "@/lib/prisma";

// ============================================================
// VerificationCode —— 手机验证码签发与校验（purpose=login）
//
// 安全设计（对齐 login/route.ts 既有防线）：
// - 明文验证码不落库（sha256）
// - 5 分钟有效期、单次消费、最多 5 次尝试（防暴力猜码）
// - 校验结果枚举统一错误文案，防账户枚举
// ============================================================

export const CODE_TTL_MS = 5 * 60 * 1000;
export const MAX_VERIFY_ATTEMPTS = 5;

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** 生成 6 位数字验证码（crypto 级随机） */
export function generateSmsCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** 签发验证码：落库哈希并返回明文（由调用方交给 SMS 通道发送） */
export async function issueSmsCode(phone: string): Promise<string> {
  const code = generateSmsCode();
  await prisma.verificationCode.create({
    data: {
      target: phone,
      targetHash: sha256Hex(phone),
      codeHash: sha256Hex(`${phone}:${code}`),
      purpose: "login",
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    },
  });
  return code;
}

export type VerifyCodeResult = "ok" | "not_found" | "expired" | "max_attempts" | "mismatch";

/**
 * 校验并消费验证码。
 * - 尝试次数原子自增（并发猜码也会被计数）
 * - 成功后置 consumedAt，单次有效
 */
export async function verifyAndConsumeSmsCode(phone: string, code: string): Promise<VerifyCodeResult> {
  const record = await prisma.verificationCode.findFirst({
    where: {
      target: phone,
      purpose: "login",
      consumedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!record) return "not_found";
  if (record.expiresAt.getTime() <= Date.now()) return "expired";
  if (record.attemptCount >= MAX_VERIFY_ATTEMPTS) return "max_attempts";

  await prisma.verificationCode.update({
    where: { id: record.id },
    data: { attemptCount: { increment: 1 } },
  });

  if (record.codeHash !== sha256Hex(`${phone}:${code}`)) return "mismatch";

  await prisma.verificationCode.update({
    where: { id: record.id },
    data: { consumedAt: new Date() },
  });
  return "ok";
}
