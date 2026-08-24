/**
 * PackRuntimeContext 测试（Phase 2）
 *
 * 设计文档：docs/pack-runtime-context-design.md §4（v0.3-draft）
 * 覆盖：
 * - 六个 Registry 的挂载/查询/disposer 可逆性（RT-002/003 基础）
 * - prompt 段按 order 排序
 * - 工作流钩子聚合与选择性移除
 * - 重复挂载覆盖语义
 */
import { describe, it, expect } from "vitest"
import { createPackRuntimeContext } from "../pack-runtime-context"

describe("PackRuntimeContext（InMemory Registry，设计文档 §4）", () => {
  it("创建上下文含六个 Registry", () => {
    const ctx = createPackRuntimeContext()
    expect(ctx.skills).toBeDefined()
    expect(ctx.workflows).toBeDefined()
    expect(ctx.agents).toBeDefined()
    expect(ctx.connectors).toBeDefined()
    expect(ctx.prompts).toBeDefined()
    expect(ctx.dashboards).toBeDefined()
  })

  describe("SkillRegistry", () => {
    it("挂载执行器后可查询，disposer 调用即回退（RT-002）", () => {
      const ctx = createPackRuntimeContext()
      const executor = async (input: unknown) => ({ echoed: input })
      const dispose = ctx.skills.registerExecutor("grade", executor)

      expect(ctx.skills.getExecutor("grade")).toBe(executor)
      expect(ctx.skills.listExecutors()).toEqual(["grade"])

      dispose()
      expect(ctx.skills.getExecutor("grade")).toBeUndefined()
      expect(ctx.skills.listExecutors()).toEqual([])
    })

    it("重复挂载同名 skillId 为覆盖语义", () => {
      const ctx = createPackRuntimeContext()
      const a = async () => "a"
      const b = async () => "b"
      ctx.skills.registerExecutor("grade", a)
      ctx.skills.registerExecutor("grade", b)
      expect(ctx.skills.getExecutor("grade")).toBe(b)
    })
  })

  describe("PromptRegistry", () => {
    it("挂载段后可查询，disposer 调用即回退", () => {
      const ctx = createPackRuntimeContext()
      const dispose = ctx.prompts.registerSection({ name: "persona", order: 50, content: "x" })

      expect(ctx.prompts.getSection("persona")?.content).toBe("x")
      dispose()
      expect(ctx.prompts.getSection("persona")).toBeUndefined()
    })

    it("listSections 按 order 升序（装配序，RT-003）", () => {
      const ctx = createPackRuntimeContext()
      ctx.prompts.registerSection({ name: "tail", order: 200, content: "t" })
      ctx.prompts.registerSection({ name: "head", order: -100, content: "h" })
      ctx.prompts.registerSection({ name: "mid", order: 50, content: "m" })

      expect(ctx.prompts.listSections().map((s) => s.name)).toEqual(["head", "mid", "tail"])
    })
  })

  describe("WorkflowRegistry", () => {
    it("同工作流可挂多个钩子，getHooks 返回全部", () => {
      const ctx = createPackRuntimeContext()
      const pre = async () => "pre"
      const post = async () => "post"
      ctx.workflows.registerHook("wf", "pre-execute", pre)
      ctx.workflows.registerHook("wf", "post-execute", post)

      const hooks = ctx.workflows.getHooks("wf")
      expect(hooks).toHaveLength(2)
      expect(hooks[0]).toMatchObject({ hookPoint: "pre-execute", handler: pre })
      expect(ctx.workflows.listHookedWorkflows()).toEqual(["wf"])
    })

    it("disposer 只移除自己的钩子（选择性回退）", () => {
      const ctx = createPackRuntimeContext()
      const pre = async () => "pre"
      const post = async () => "post"
      const disposePre = ctx.workflows.registerHook("wf", "pre-execute", pre)
      ctx.workflows.registerHook("wf", "post-execute", post)

      disposePre()
      const hooks = ctx.workflows.getHooks("wf")
      expect(hooks).toHaveLength(1)
      expect(hooks[0].hookPoint).toBe("post-execute")
    })

    it("最后一个钩子移除后工作流键清空", () => {
      const ctx = createPackRuntimeContext()
      const dispose = ctx.workflows.registerHook("wf", "pre-execute", async () => 1)
      dispose()
      expect(ctx.workflows.getHooks("wf")).toEqual([])
      expect(ctx.workflows.listHookedWorkflows()).toEqual([])
    })
  })

  describe("AgentRegistry", () => {
    it("挂载绑定（缺省数组补齐为空），disposer 调用即回退", () => {
      const ctx = createPackRuntimeContext()
      const dispose = ctx.agents.registerBinding("tracker", { skills: ["grade"] })

      expect(ctx.agents.getBinding("tracker")).toEqual({ skills: ["grade"], connectors: [] })
      expect(ctx.agents.listBoundAgents()).toEqual(["tracker"])

      dispose()
      expect(ctx.agents.getBinding("tracker")).toBeUndefined()
    })
  })

  describe("ConnectorRegistry / DashboardRegistry", () => {
    it("连接器映射挂载/回退", () => {
      const ctx = createPackRuntimeContext()
      const dispose = ctx.connectors.registerMapping("crm", { endpoint: "x" })
      expect(ctx.connectors.getMapping("crm")).toEqual({ endpoint: "x" })
      dispose()
      expect(ctx.connectors.getMapping("crm")).toBeUndefined()
    })

    it("Dashboard schema 挂载/回退", () => {
      const ctx = createPackRuntimeContext()
      const schema = { widgets: [] }
      const dispose = ctx.dashboards.registerSchema("overview", schema)
      expect(ctx.dashboards.getSchema("overview")).toBe(schema)
      expect(ctx.dashboards.listSchemas()).toEqual(["overview"])
      dispose()
      expect(ctx.dashboards.getSchema("overview")).toBeUndefined()
    })
  })

  it("两个上下文实例相互隔离（无全局状态串扰）", () => {
    const ctxA = createPackRuntimeContext()
    const ctxB = createPackRuntimeContext()
    ctxA.skills.registerExecutor("grade", async () => 1)

    expect(ctxB.skills.getExecutor("grade")).toBeUndefined()
    expect(ctxB.skills.listExecutors()).toEqual([])
  })
})
