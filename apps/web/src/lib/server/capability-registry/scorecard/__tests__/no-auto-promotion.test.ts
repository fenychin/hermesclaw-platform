/**
 * 无自动晋升静态断言（N5-4 §9，验收 §10 #8）
 *
 * 扫描 apps/web/src 全部非测试源码，断言 executeLifecycleTransition（生命周期迁移
 * 执行原语）只出现在两处：
 *   1. 定义点 registry-service.ts
 *   2. 审批回调路径 decide/route.ts（capability.promotion / capability.lifecycle.transition 分支）
 * 任何其他直调路径（含写路由 / 调度器 / 服务层）→ 本测试失败，阻断自动晋升。
 */
import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
// scorecard/__tests__ → up 5 = apps/web/src
const SRC = resolve(__dirname, "../../../../..")

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === "__tests__") continue
    const p = join(dir, name)
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    if (st.isDirectory()) walk(p, out)
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p)
  }
  return out
}

const ALLOWED = new Set([
  "capability-registry/registry-service.ts", // 定义点
  "approvals/[id]/decide/route.ts", // 审批回调路径（唯一合法调用点）
])

describe("无自动晋升静态断言（N5-4 §9）", () => {
  it("executeLifecycleTransition 仅允许在 decide 路由（审批回调）内调用", () => {
    const callers: string[] = []
    for (const f of walk(SRC)) {
      const src = readFileSync(f, "utf-8")
      if (!src.includes("executeLifecycleTransition")) continue
      // walk() 用系统 join 产生本机分隔符；白名单用正斜杠，统一归一化为 "/"
      // 避免 Windows 反斜杠路径匹配不上（存量测试债，N5-4）
      const rel = f.slice(SRC.length + 1).split(sep).join("/")
      if ([...ALLOWED].some((a) => rel.endsWith(a))) continue
      callers.push(rel)
    }
    expect(
      callers,
      "发现不经审批的 executeLifecycleTransition 直调路径（自动晋升违规）",
    ).toEqual([])
  })

  it("审批回调路径确在允许列表中（护栏自检）", () => {
    const decide = join(SRC, "app/api/approvals/[id]/decide/route.ts")
    const src = readFileSync(decide, "utf-8")
    expect(src).toContain("executeLifecycleTransition")
  })
})
