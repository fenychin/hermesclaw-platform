/**
 * 账号标识工具 —— 邮箱或手机号
 *
 * 简化邀约流程：用户可用邮箱或手机号作为账号标识（统一存到 User.email 字段）
 * 后期真实手机验证码登录落地后，再分离 phone 字段
 */

/** 中国大陆手机号格式（1[3-9] 开头 + 9 位数字） */
const PHONE_REGEX = /^1[3-9]\d{9}$/

/** 基础邮箱格式校验 */
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** 判断是否为手机号格式 */
export function isPhone(value: string): boolean {
  return PHONE_REGEX.test(value)
}

/** 判断是否为邮箱格式 */
export function isEmail(value: string): boolean {
  return EMAIL_REGEX.test(value)
}

/** 判断是否为邮箱或手机号格式 */
export function isEmailOrPhone(value: string): boolean {
  return isEmail(value) || isPhone(value)
}

/** 规范化账号标识：trim + toLowerCase（对手机号无影响） */
export function normalizeAccountId(value: string): string {
  return value.trim().toLowerCase()
}

/** 账号标识类型 */
export type AccountIdKind = "email" | "phone"

/** 识别账号标识类型 */
export function detectAccountIdKind(value: string): AccountIdKind {
  return isPhone(value) ? "phone" : "email"
}

/** 友好名称：用于 UI 显示 */
export function accountIdLabel(value: string): string {
  return detectAccountIdKind(value) === "phone" ? "手机号" : "邮箱"
}

/**
 * Zod schema：邮箱或手机号
 *
 * 用于 waitlist POST / early-access POST / login API / register API
 *
 * @example
 *   const schema = z.object({ email: emailOrPhoneSchema() })
 */
import { z } from "zod"

export function emailOrPhoneSchema(
  message = "请输入有效的邮箱或手机号",
): z.ZodString {
  return z
    .string()
    .min(1, message)
    .refine(isEmailOrPhone, message)
}

/** 校验错误消息：参数校验失败时的友好提示 */
export const ACCOUNT_ID_INVALID_MESSAGE = "请输入有效的邮箱或手机号"
