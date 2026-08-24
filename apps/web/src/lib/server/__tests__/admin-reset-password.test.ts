import { describe, it, expect } from "vitest"
import * as fs from "fs"
import * as path from "path"
import { WEB_ROOT } from "@/test/app-root"

/**
 * 管理员一键重置密码（2026-08-24 生产急救）门禁与防误操作测试
 *
 * 背景：用户忘记密码且邮件重置链路故障时，管理员在邀约管理详情页
 * 为每个账号一键补发密码重置邮件。该能力可触达他人账号凭据，
 * 必须满足：
 *   1. API 强制全局管理员门禁（requireGlobalAdmin，防邀约用户越权）
 *   2. API 失效旧 token 后再签发新 token（与 forgot-password 一致）
 *   3. UI 必须有二次确认弹窗（防误操作，用户明确要求）
 *   4. 操作写审计日志（高风险可溯源）
 *
 * 本测试为源码级断言（与 invite-campaigns-rbac.test.ts 模式一致）。
 */

const ROUTE_PATH = path.resolve(
  WEB_ROOT,
  "src/app/api/governance/users/reset-password/route.ts",
)

const PAGE_PATH = path.resolve(
  WEB_ROOT,
  "src/app/(workspace)/invite-campaigns/[campaignId]/page-client.tsx",
)

function read(p: string): string {
  return fs.readFileSync(p, "utf-8")
}

describe("管理员一键重置密码 API 门禁与安全逻辑", () => {
  const route = read(ROUTE_PATH)

  it("要求全局管理员门禁（requireGlobalAdmin）", () => {
    expect(route).toMatch(/withRBAC/)
    expect(route).toMatch(/requireGlobalAdmin:\s*true/)
  })

  it("签发新 token 前失效该用户所有未使用旧 token", () => {
    expect(route).toMatch(/passwordResetToken\.updateMany/)
    expect(route).toMatch(/usedAt:\s*null/)
  })

  it("存储 token hash 而非明文（防数据库泄露后直接使用）", () => {
    expect(route).toMatch(/hashToken/)
  })

  it("高风险操作写审计日志", () => {
    expect(route).toMatch(/writeAuditLog/)
    expect(route).toMatch(/riskLevel:\s*"high"/)
  })
})

describe("邀约详情页一键重置密码入口（防误操作）", () => {
  const page = read(PAGE_PATH)

  it("TokenRow 提供重置密码按钮", () => {
    expect(page).toMatch(/重置密码/)
    expect(page).toMatch(/KeyRound/)
  })

  it("点击后必须经过二次确认弹窗（防误操作提示）", () => {
    expect(page).toMatch(/确认发送密码重置邮件/)
    expect(page).toMatch(/避免为冒名请求重置他人密码/)
  })

  it("确认弹窗明示旧链接失效 + 新链接时效", () => {
    expect(page).toMatch(/未使用重置链接将全部失效/)
    expect(page).toMatch(/1 小时内有效/)
  })

  it("调用治理 API 且携带目标邮箱", () => {
    expect(page).toMatch(/\/api\/governance\/users\/reset-password/)
    expect(page).toMatch(/token\.email/)
  })
})
