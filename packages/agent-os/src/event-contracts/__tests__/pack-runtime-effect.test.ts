/**
 * PackRuntimeEffect 契约测试（Phase 2）
 *
 * 设计文档：docs/pack-runtime-context-design.md §3（v0.3-draft）
 * 覆盖：
 * - 五类 effect 的 Zod 校验（合法/非法形态）
 * - 行业无关性：effect 类型枚举为通用操作（RT-503）
 * - validateRuntimeEffects 聚合校验（manifest 集成入口）
 * - RuntimeDisposerMeta 元数据契约
 */
import { describe, it, expect } from "vitest"
import {
  PACK_RUNTIME_EFFECT_VERSION,
  PackRuntimeEffectTypeSchema,
  PackRuntimeEffectSchema,
  RuntimeDisposerMetaSchema,
  validateRuntimeEffects,
} from "../pack-runtime-effect"

describe("PackRuntimeEffect 契约（Phase 2，设计文档 §3）", () => {
  describe("effect 类型枚举（RT-503 行业无关性）", () => {
    it("枚举值为通用操作，不含行业特定值", () => {
      expect(PackRuntimeEffectTypeSchema.options).toEqual([
        "register-skill-executor",
        "register-prompt-section",
        "register-dashboard",
        "register-workflow-hook",
        "register-agent-binding",
      ])
    })

    it("契约版本为 0.1.0（v0.1-draft）", () => {
      expect(PACK_RUNTIME_EFFECT_VERSION).toBe("0.1.0")
    })
  })

  describe("register-skill-executor", () => {
    it("合法声明通过校验", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-skill-executor",
        skillId: "inquiry-grade",
        executor: "./src/handlers/inquiry-grade-executor.ts",
        description: "询盘分级技能执行器",
      })
      expect(parsed.success).toBe(true)
    })

    it("executor 不以 ./src/ 开头 → 拒绝（RT-102 格式层）", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-skill-executor",
        skillId: "x",
        executor: "src/handlers/x.ts",
      })
      expect(parsed.success).toBe(false)
    })

    it("格式层仅约束前缀：./src/../../ 形态前缀合法（穿越由 mounter 运行时拦截，RT-101）", () => {
      // 契约层（Zod ^./src/）只做前缀校验；../ 穿越片段的运行时拦截
      // 由 SDK mounter 层负责（pack-runtime-mounter.ts assertSafeModulePath，双保险分工）
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-skill-executor",
        skillId: "x",
        executor: "./src/../../etc/passwd.ts",
      })
      expect(parsed.success).toBe(true)
    })

    it("skillId 含非法字符 → 拒绝", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-skill-executor",
        skillId: "bad id!",
        executor: "./src/handlers/x.ts",
      })
      expect(parsed.success).toBe(false)
    })
  })

  describe("register-prompt-section", () => {
    it("合法声明通过校验（order 边界 -100/200）", () => {
      for (const order of [-100, 0, 200]) {
        const parsed = PackRuntimeEffectSchema.safeParse({
          type: "register-prompt-section",
          sectionName: "persona",
          order,
          contentFile: "prompts/hermes.md",
        })
        expect(parsed.success).toBe(true)
      }
    })

    it("order 越界（-101/201）→ 拒绝", () => {
      for (const order of [-101, 201]) {
        const parsed = PackRuntimeEffectSchema.safeParse({
          type: "register-prompt-section",
          sectionName: "persona",
          order,
          contentFile: "prompts/hermes.md",
        })
        expect(parsed.success).toBe(false)
      }
    })

    it("contentFile 不以 prompts/ 开头 → 拒绝", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-prompt-section",
        sectionName: "persona",
        order: 50,
        contentFile: "src/hermes.md",
      })
      expect(parsed.success).toBe(false)
    })
  })

  describe("register-dashboard", () => {
    it("合法声明通过校验", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-dashboard",
        dashboardId: "overview",
        configFile: "dashboards/overview.yaml",
      })
      expect(parsed.success).toBe(true)
    })

    it("configFile 不以 dashboards/ 开头 → 拒绝", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-dashboard",
        dashboardId: "overview",
        configFile: "configs/overview.yaml",
      })
      expect(parsed.success).toBe(false)
    })
  })

  describe("register-workflow-hook", () => {
    it("合法声明通过校验（三种 hookPoint）", () => {
      for (const hookPoint of ["pre-execute", "post-execute", "on-error"]) {
        const parsed = PackRuntimeEffectSchema.safeParse({
          type: "register-workflow-hook",
          workflowId: "followup",
          hookPoint,
          handler: "./src/hooks/followup-pre.ts",
        })
        expect(parsed.success).toBe(true)
      }
    })

    it("未知 hookPoint → 拒绝", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-workflow-hook",
        workflowId: "followup",
        hookPoint: "before-start",
        handler: "./src/hooks/x.ts",
      })
      expect(parsed.success).toBe(false)
    })
  })

  describe("register-agent-binding", () => {
    it("合法声明通过校验（skills/connectors 可选）", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-agent-binding",
        agentId: "tracker",
        bindings: { skills: ["grade"], connectors: ["crm", "email"] },
      })
      expect(parsed.success).toBe(true)
    })

    it("空 bindings 通过校验", () => {
      const parsed = PackRuntimeEffectSchema.safeParse({
        type: "register-agent-binding",
        agentId: "tracker",
        bindings: {},
      })
      expect(parsed.success).toBe(true)
    })
  })

  describe("validateRuntimeEffects（manifest 集成入口）", () => {
    it("undefined/null → 空错误（未声明即合法）", () => {
      expect(validateRuntimeEffects(undefined)).toEqual([])
      expect(validateRuntimeEffects(null)).toEqual([])
    })

    it("非数组 → 单条错误", () => {
      const errors = validateRuntimeEffects({ type: "register-dashboard" })
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatch(/must be an array/)
    })

    it("含非法项 → 错误带序号定位", () => {
      const errors = validateRuntimeEffects([
        { type: "register-agent-binding", agentId: "ok", bindings: {} },
        { type: "register-skill-executor", skillId: "bad!", executor: "./src/x.ts" },
      ])
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatch(/runtimeEffects\[1\]/)
    })

    it("全部合法 → 空错误数组", () => {
      const errors = validateRuntimeEffects([
        { type: "register-agent-binding", agentId: "a", bindings: { skills: ["s"] } },
        { type: "register-dashboard", dashboardId: "d", configFile: "dashboards/d.yaml" },
      ])
      expect(errors).toEqual([])
    })
  })

  describe("RuntimeDisposerMeta（设计文档 §3.3）", () => {
    it("合法元数据通过校验", () => {
      const parsed = RuntimeDisposerMetaSchema.safeParse({
        effectIndex: 0,
        disposerId: "disp_abc123",
        mountedAt: "2026-08-24T12:00:00.000Z",
      })
      expect(parsed.success).toBe(true)
    })

    it("负数 effectIndex / 空 disposerId → 拒绝", () => {
      expect(
        RuntimeDisposerMetaSchema.safeParse({ effectIndex: -1, disposerId: "x", mountedAt: "t" }).success,
      ).toBe(false)
      expect(
        RuntimeDisposerMetaSchema.safeParse({ effectIndex: 0, disposerId: "", mountedAt: "t" }).success,
      ).toBe(false)
    })
  })
})
