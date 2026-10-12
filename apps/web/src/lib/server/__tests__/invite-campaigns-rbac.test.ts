import { describe, it, expect } from "vitest"
import * as fs from "fs"
import * as path from "path"
import { WEB_ROOT } from "@/test/app-root"

/**
 * Invite Campaign 治理路由全局管理员门禁测试
 *
 * 背景（安全漏洞 2026-08-10 修复）：
 * 邀约制系统中，普通邀约用户在其独立 workspace（ws-user-{uuid}）中是 OWNER。
 * 若治理路由仅依赖 withRBAC(_, "ADMIN") 的 per-workspace 角色判定，
 * 普通用户会以 OWNER 角色绕过门禁，获得邀约管理权限，邀约制失效。
 *
 * 修复：withRBAC 增加 requireGlobalAdmin 选项，治理路由一律要求
 * User.role === "admin"（全局管理员）。
 *
 * 本测试为源码级断言（与 p1-rl-rbac-render.test.ts 模式一致）：
 * 若治理路由丢失 requireGlobalAdmin 门禁，测试立即失败。
 */

const GOVERNANCE_DIR = path.resolve(
  WEB_ROOT,
  "src/app/api/governance/invite-campaigns",
)

function readRoute(relPath: string): string {
  return fs.readFileSync(path.join(GOVERNANCE_DIR, relPath), "utf-8")
}

describe("Invite Campaign 治理路由 requireGlobalAdmin 门禁", () => {
  it("列表页 POST/GET 均要求全局管理员", () => {
    const content = readRoute("route.ts")
    expect(content).toMatch(/withRBAC/)
    expect(content).toMatch(/requireGlobalAdmin:\s*true/)
    // POST 与 GET 两处都应带门禁
    const count = content.match(/requireGlobalAdmin:\s*true/g)?.length ?? 0
    expect(count).toBeGreaterThanOrEqual(2)
  })

  it("5 个 campaign 写操作路由均要求全局管理员", () => {
    const writeRoutes = [
      "[campaignId]/archive/route.ts",
      "[campaignId]/restore/route.ts",
      "[campaignId]/extend/route.ts",
      "[campaignId]/revoke/route.ts",
      "[campaignId]/email-dispatch/route.ts",
    ]
    for (const relPath of writeRoutes) {
      const content = readRoute(relPath)
      expect(
        content.match(/requireGlobalAdmin:\s*true/),
        `${relPath} 必须携带 requireGlobalAdmin`,
      ).toBeTruthy()
    }
  })

  it("email-deliveries 只读面板同样要求全局管理员（普通用户不需要）", () => {
    const content = readRoute("[campaignId]/email-deliveries/route.ts")
    expect(content).toMatch(/requireGlobalAdmin:\s*true/)
  })

  it("scenarios 路由不得要求全局管理员（onboarding 普通用户必需）", () => {
    const content = readRoute("[campaignId]/scenarios/route.ts")
    expect(content).not.toMatch(/requireGlobalAdmin/)
  })
})
