/**
 * 统一初始密码 —— 邀约审批通过后所有用户共用此密码
 *
 * 安全约束：
 *   - 密码从环境变量 INVITE_DEFAULT_PASSWORD 读取，**不硬编码兜底值**
 *   - 未配置时返回 null，approve route 应拒绝创建账号
 *   - 前端不硬编码密码兜底，空值时显示"联系管理员"
 *   - 密码必须满足强度要求（H-06 修复）
 *
 * C-01 修复：消除 orrix123456 硬编码，防止前端 bundle 泄露系统级凭据
 * H-06 修复：强制密码强度校验，防止弱密码
 */

import { validatePasswordStrength } from "@/lib/password-policy"

/**
 * 获取统一初始密码
 * @returns 密码字符串；未配置环境变量时返回 null
 */
export function getDefaultInvitePassword(): string | null {
  const pwd = process.env.INVITE_DEFAULT_PASSWORD
  if (!pwd || pwd.trim().length === 0) {
    return null
  }
  return pwd
}

/**
 * 获取统一初始密码，未配置或强度不足时抛错（用于 approve route 等必须场景）
 * H-06 修复：增加密码强度校验
 */
export function requireDefaultInvitePassword(): string {
  const pwd = getDefaultInvitePassword()
  if (!pwd) {
    throw new Error(
      "INVITE_DEFAULT_PASSWORD 环境变量未配置，无法创建邀约账号。请在 .env 中设置初始密码。",
    )
  }
  // H-06 修复：校验密码强度
  const strengthError = validatePasswordStrength(pwd)
  if (strengthError) {
    throw new Error(
      `INVITE_DEFAULT_PASSWORD 强度不足: ${strengthError}。要求：至少 8 位，包含大小写字母、数字和特殊字符。`,
    )
  }
  return pwd
}
