/**
 * H-06 修复：统一密码强度校验
 *
 * 原问题：register / settings/security / reset-password 三个路由仅强制 min(6)，
 * 无复杂度要求，用户可设置 123456 等极弱密码。
 *
 * 修复：提供统一的 Zod schema + 校验函数，所有密码输入点复用。
 */

import { z } from "zod"

/**
 * 密码强度 Zod schema
 * - 至少 8 位
 * - 必须包含大写字母
 * - 必须包含小写字母
 * - 必须包含数字
 * - 必须包含特殊字符
 *
 * 注意：INVITE_DEFAULT_PASSWORD 环境变量也必须满足此强度要求，
 * 否则启动时应拒绝（由 requireDefaultInvitePassword 调用方检查）。
 */
export const passwordSchema = z
  .string()
  .min(8, "密码至少 8 位")
  .regex(/[A-Z]/, "密码必须包含大写字母")
  .regex(/[a-z]/, "密码必须包含小写字母")
  .regex(/[0-9]/, "密码必须包含数字")
  .regex(/[^A-Za-z0-9]/, "密码必须包含特殊字符")

/**
 * 校验密码强度，返回错误消息（若不通过）
 * @param password 待校验的密码
 * @returns 错误消息字符串；通过时返回 null
 */
export function validatePasswordStrength(password: string): string | null {
  const result = passwordSchema.safeParse(password)
  if (result.success) return null
  return result.error.issues[0]?.message ?? "密码强度不足"
}

/**
 * 校验 INVITE_DEFAULT_PASSWORD 环境变量的密码强度
 * 应在服务启动时或审批路由调用时执行
 * @throws Error 当密码未配置或不满足强度要求时
 */
export function validateDefaultPasswordStrength(password: string): void {
  const error = validatePasswordStrength(password)
  if (error) {
    throw new Error(
      `INVITE_DEFAULT_PASSWORD 强度不足: ${error}。要求：至少 8 位，包含大小写字母、数字和特殊字符。`,
    )
  }
}
