import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { resolve, join } from "node:path"

/**
 * 域边界静态断言（N2-4 #6）：
 * - selector/ 下不得 import openclaw-adapter / hermes-runtime-pool（不触发任何 Edge 执行路径）
 * - 纯函数文件（factors/scorer/ranker/weights/selector）不得 import prisma / fetch / node:fs
 */
const DIR = resolve(__dirname, "..")
const SOURCE_FILES = ["factors.ts", "scorer.ts", "ranker.ts", "weights.ts", "selector.ts"]

function read(name: string): string {
  return readFileSync(join(DIR, name), "utf-8")
}

describe("domain boundary（静态断言）", () => {
  it("selector/ 下无 openclaw-adapter / hermes-runtime-pool 执行调用 import", () => {
    for (const f of SOURCE_FILES) {
      const src = read(f)
      expect(src, `${f} 不得 import openclaw-adapter`).not.toMatch(/@hermesclaw\/openclaw-adapter/)
      expect(src, `${f} 不得 import hermes-runtime-pool`).not.toMatch(/@hermesclaw\/hermes-runtime-pool/)
    }
  })

  it("纯函数文件无 prisma / fetch / node:fs", () => {
    for (const f of SOURCE_FILES) {
      const src = read(f)
      expect(src, `${f} 不得 import prisma`).not.toMatch(/from ["']@\/lib\/prisma["']/)
      expect(src, `${f} 不得 import generated prisma`).not.toMatch(/from ["']@\/generated\/prisma/)
      expect(src, `${f} 不得调用 fetch`).not.toMatch(/\bfetch\s*\(/)
      expect(src, `${f} 不得 import node:fs`).not.toMatch(/from ["']node:fs["']/)
      expect(src, `${f} 不得 readFileSync`).not.toMatch(/readFileSync/)
    }
  })
})
