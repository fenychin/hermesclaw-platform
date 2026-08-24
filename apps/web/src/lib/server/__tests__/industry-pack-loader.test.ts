/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  installPack,
  uninstallPack,
  activatePack,
  listInstalledPacks,
  satisfiesSemver,
  PackManifestInvalidError,
  PackAlreadyInstalledError,
  PackDependencyNotMetError,
  PackInstallationNotFoundError,
  PackCoreVersionIncompatibleError,
  withInstallGate,
  rehydrateWorkspaceRuntime
} from "../industry-pack-loader"
import { validateManifest } from "@orrix/agent-os/event-contracts"
import { compilePackManifest, validateRuntimeModules } from "@orrix/agent-os/sdk"
import { CapabilityAlreadyRegisteredError } from "../capability-registry"
import { prisma } from "@/lib/prisma"

vi.mock("@orrix/agent-os/sdk", () => ({
  validateIndustryPackCompatibility: vi.fn().mockReturnValue({ passed: true }),
  // P6-3：listInstalledPacks 通过 compilePackManifest 附加 manifest 最新版本
  compilePackManifest: vi.fn(),
  // P6-4：installPack 安装期校验 src/ 运行时模块契约（默认放行，专项用例单独 mock 失败）
  validateRuntimeModules: vi.fn().mockReturnValue([]),
}))

vi.mock("../capability-registry", () => {
  class CapabilityAlreadyRegisteredError extends Error {
    constructor(capabilityId: string, version: string) {
      super(`Capability ${capabilityId}@${version} already registered`)
      this.name = 'CapabilityAlreadyRegisteredError'
    }
  }
  return {
    CapabilityAlreadyRegisteredError,
    registerCapability: vi.fn(),
    deprecateCapability: vi.fn(),
    reactivateCapability: vi.fn()
  }
})


const mockCreateAuditEntry = vi.fn().mockResolvedValue({ auditId: "audit-1", ok: true })
const mockUpdateAuditEntry = vi.fn().mockResolvedValue(undefined)

vi.mock("../audit", () => ({
  writeAuditLog: (...args: any[]) => mockWriteAuditLog(...args),
  actorFromSession: () => Promise.resolve("system"),
  createAuditEntry: (...args: any[]) => mockCreateAuditEntry(...args),
  updateAuditEntry: (...args: any[]) => mockUpdateAuditEntry(...args),
}))

// Mock prisma methods
const mockFindFirst = vi.fn()
const mockFindMany = vi.fn()
const mockCreate = vi.fn()
const mockUpdate = vi.fn()
const mockCount = vi.fn()
const mockFindUnique = vi.fn()
const mockUpdateMany = vi.fn().mockResolvedValue({ count: 1 })
const mockUpsert = vi.fn().mockResolvedValue({ id: "agent-1" })
const mockSkillBindingUpsert = vi.fn().mockResolvedValue({ id: "binding-1" })
const mockSkillBindingDeleteMany = vi.fn().mockResolvedValue({ count: 1 })
const mockSkillBindingCreate = vi.fn().mockResolvedValue({ id: "binding-1" })

vi.mock("@/lib/prisma", () => {
  const mockPrisma = {
    industryPackInstallation: {
      findFirst: (...args: any[]) => mockFindFirst(...args),
      findMany: (...args: any[]) => mockFindMany(...args),
      create: (...args: any[]) => mockCreate(...args),
      update: (...args: any[]) => mockUpdate(...args),
      count: (...args: any[]) => mockCount(...args),
      updateMany: (...args: any[]) => mockUpdateMany(...args),
    },
    skill: {
      findUnique: (...args: any[]) => mockFindUnique(...args),
      create: (...args: any[]) => mockCreate(...args),
      update: (...args: any[]) => mockUpdate(...args),
    },
    connector: {
      findUnique: (...args: any[]) => mockFindUnique(...args),
      create: (...args: any[]) => mockCreate(...args),
      update: (...args: any[]) => mockUpdate(...args),
    },
    workflow: {
      findUnique: (...args: any[]) => mockFindUnique(...args),
      create: (...args: any[]) => mockCreate(...args),
      update: (...args: any[]) => mockUpdate(...args),
    },
    capabilityVersion: {
      findUnique: (...args: any[]) => mockFindUnique(...args),
    },
    agent: {
      findUnique: (...args: any[]) => mockFindUnique(...args),
      findMany: (...args: any[]) => mockFindMany(...args),
      create: (...args: any[]) => mockCreate(...args),
      update: (...args: any[]) => mockUpdate(...args),
      upsert: (...args: any[]) => mockUpsert(...args),
      delete: (...args: any[]) => Promise.resolve({ id: "agent-1" }),
      deleteMany: (...args: any[]) => Promise.resolve({ count: 1 }),
    },
    skillBinding: {
      upsert: (...args: any[]) => mockSkillBindingUpsert(...args),
      deleteMany: (...args: any[]) => mockSkillBindingDeleteMany(...args),
      create: (...args: any[]) => mockSkillBindingCreate(...args),
    }
  }
  return { prisma: mockPrisma }
})

const mockWriteAuditLog = vi.fn()
const mockRegisterCapability = vi.fn()
const mockDeprecateCapability = vi.fn()
const mockReactivateCapability = vi.fn()
const mockGetSystemVersion = vi.fn().mockReturnValue("1.0.0")

const testDeps = {
  prisma,
  writeAuditLog: mockWriteAuditLog,
  getSystemVersion: mockGetSystemVersion,
  registerCapability: mockRegisterCapability,
  deprecateCapability: mockDeprecateCapability,
  reactivateCapability: mockReactivateCapability
}

const validManifest = {
  manifestVersion: "1.0",
  packId: "test-pack",
  packName: "Test Pack",
  packVersion: "1.0.0",
  description: "Test Pack Description",
  author: "Antigravity",
  license: "MIT",
  tags: ["test"],
  targetIndustry: "general",
  minHarnessCoreVersion: "1.0.0",
  changelog: "Initial version",
  capabilities: [
    {
      id: "skill-1",
      type: "skill",
      displayName: "Test Skill",
      description: "Test Skill Desc",
      version: "1.0.0",
      inputSchema: {},
      outputSchema: {},
      tags: ["test"],
      changelog: "init"
    }
  ],
  dependencies: []
}

describe("Industry Pack Manifest Validation Tests", () => {
  it("validateManifest 合法 Manifest 返回 valid: true", () => {
    const result = validateManifest(validManifest)
    expect(result.valid).toBe(true)
    expect(result.errors.length).toBe(0)
  })

  it("validateManifest 缺少 packId 返回 errors", () => {
    const broken = { ...validManifest, packId: "" }
    const result = validateManifest(broken)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("packId is required and must be a non-empty string")
  })

  it("validateManifest 无效 semver 返回 errors", () => {
    const broken = { ...validManifest, packVersion: "1.0" }
    const result = validateManifest(broken)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("packVersion is required and must be a valid semver string")
  })

  it("validateManifest 重复 capability.id 返回 errors", () => {
    const broken = {
      ...validManifest,
      capabilities: [
        { ...validManifest.capabilities[0], id: "skill-1" },
        { ...validManifest.capabilities[0], id: "skill-1" }
      ]
    }
    const result = validateManifest(broken)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("Duplicate capability id: skill-1")
  })

  it("validateManifest dependencies 循环引用自身返回 errors", () => {
    const broken = {
      ...validManifest,
      dependencies: [
        { packId: "test-pack", version: ">=1.0.0", required: true }
      ]
    }
    const result = validateManifest(broken)
    expect(result.valid).toBe(false)
    expect(result.errors).toContain("Dependency cannot self-reference packId: test-pack")
  })
})

describe("Industry Pack Loader Service Tests", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSystemVersion.mockReturnValue("1.0.0")
    mockCreate.mockImplementation((args: any) => Promise.resolve({ id: "inst-1", ...args.data }))
    mockUpdate.mockImplementation((args: any) => Promise.resolve({ id: args.where?.id || "inst-1", ...args.data }))
    mockUpsert.mockResolvedValue({ id: "agent-1" })
    mockSkillBindingUpsert.mockResolvedValue({ id: "binding-1" })
  })

  describe("installPack", () => {
    it("installPack 成功安装，所有 capabilities 注册到 Registry", async () => {
      mockFindFirst.mockResolvedValueOnce(null) // 没有安装过的记录
      mockCreate.mockResolvedValueOnce({ id: "inst-1" }) // 创建安装记录
      mockFindUnique.mockResolvedValue(null) // 组件不存在，创建它
      mockRegisterCapability.mockResolvedValue({})

      const result = await installPack(validManifest as any, "ws-1", "admin", testDeps)

      expect(result).toBeDefined()
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            packId: "test-pack",
            status: "installing"
          })
        })
      )
      expect(mockRegisterCapability).toHaveBeenCalledTimes(1)
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "installed"
          })
        })
      )
      expect(mockCreateAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "pack.install.started"
        })
      )
      expect(mockUpdateAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          auditId: "audit-1",
          status: "success"
        })
      )
    })

    it("installPack Manifest 无效时抛出 PackManifestInvalidError，不写 DB", async () => {
      const broken = { ...validManifest, packId: "" }
      await expect(installPack(broken as any, "ws-1", "admin", testDeps)).rejects.toThrow(
        PackManifestInvalidError
      )
      expect(mockCreate).not.toHaveBeenCalled()
    })

    it("installPack 重复安装抛出 PackAlreadyInstalledError", async () => {
      mockFindFirst.mockResolvedValueOnce({ id: "inst-1", status: "installed" }) // 已有安装记录

      await expect(installPack(validManifest as any, "ws-1", "admin", testDeps)).rejects.toThrow(
        PackAlreadyInstalledError
      )
    })

    it("installPack 核心系统版本不满足抛出 PackCoreVersionIncompatibleError", async () => {
      mockFindFirst.mockResolvedValueOnce(null)
      mockGetSystemVersion.mockReturnValue("0.9.0") // 核心版本 0.9.0，而要求 1.0.0

      await expect(installPack(validManifest as any, "ws-1", "admin", testDeps)).rejects.toThrow(
        PackCoreVersionIncompatibleError
      )
    })

    it("installPack 依赖未满足抛出 PackDependencyNotMetError", async () => {
      mockFindFirst.mockResolvedValueOnce(null) // 当前包没有安装
      // 依赖包 "dep-pack"
      const manifestWithDep = {
        ...validManifest,
        dependencies: [{ packId: "dep-pack", version: ">=1.0.0", required: true }]
      }
      mockFindFirst.mockResolvedValueOnce(null) // 依赖包也未安装，返回 null

      await expect(installPack(manifestWithDep as any, "ws-1", "admin", testDeps)).rejects.toThrow(
        PackDependencyNotMetError
      )
    })

    it("installPack capability 注册失败（非幂等错误）→ 回滚已注册能力，status='failed'", async () => {
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindUnique.mockResolvedValue(null)
      
      const twoCapsManifest = {
        ...validManifest,
        capabilities: [
          { ...validManifest.capabilities[0], id: "skill-1" },
          { ...validManifest.capabilities[0], id: "skill-2" }
        ]
      }

      // 第一次成功，第二次抛错
      mockRegisterCapability
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error("Database drop"))

      await expect(installPack(twoCapsManifest as any, "ws-1", "admin", testDeps)).rejects.toThrow(
        "Database drop"
      )

      // 验证是否调用了回滚（回滚了 ws-1:skill-1）
      expect(mockDeprecateCapability).toHaveBeenCalledWith(
        "ws-1:skill-1",
        "1.0.0",
        expect.any(String),
        "admin",
        expect.any(Object)
      )
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "failed",
            errorMessage: "Database drop"
          })
        })
      )
    })

    it("installPack capability CapabilityAlreadyRegisteredError → 写 warning，跳过，继续安装", async () => {
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindUnique.mockResolvedValue(null)
      // 模拟抛出 CapabilityAlreadyRegisteredError
      mockRegisterCapability.mockRejectedValueOnce(
        new CapabilityAlreadyRegisteredError("skill-1", "1.0.0")
      )

      const result = await installPack(validManifest as any, "ws-1", "admin", testDeps)

      expect(result).toBeDefined()
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "installed"
          })
        })
      )
      expect(mockWriteAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "pack.install.warning",
          targetId: "ws-1:skill-1"
        })
      )
    })
  })

  describe("uninstallPack", () => {
    it("uninstallPack 成功卸载，所有 capabilities 标记为 deprecated", async () => {
      mockFindFirst.mockResolvedValueOnce({
        id: "inst-1",
        packId: "test-pack",
        packVersion: "1.0.0",
        status: "installed",
        installedCapabilities: JSON.stringify(["skill-1@1.0.0"])
      })

      const result = await uninstallPack("test-pack", "1.0.0", "ws-1", "admin", testDeps)

      expect(result).toBeDefined()
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "uninstalling"
          })
        })
      )
      expect(mockDeprecateCapability).toHaveBeenCalledWith(
        "skill-1",
        "1.0.0",
        "Pack test-pack@1.0.0 uninstalled",
        "admin",
        expect.any(Object)
      )
      expect(mockUpdate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "uninstalled",
            uninstalledBy: "admin"
          })
        })
      )
    })

    it("uninstallPack Pack 未安装时抛出 PackInstallationNotFoundError", async () => {
      mockFindFirst.mockResolvedValueOnce(null)

      await expect(uninstallPack("test-pack", "1.0.0", "ws-1", "admin", testDeps)).rejects.toThrow(
        PackInstallationNotFoundError
      )
    })
  })

  describe("activatePack", () => {
    it("activatePack 成功启用，状态从 paused 恢复为 installed，能力被 reactivate", async () => {
      mockFindFirst.mockResolvedValueOnce({
        id: "inst-1",
        packId: "test-pack",
        packVersion: "1.0.0",
        status: "paused",
        installedCapabilities: JSON.stringify(["skill-1@1.0.0"])
      })

      const result = await activatePack("test-pack", "ws-1", "admin", testDeps)

      expect(result).toBeDefined()
      expect(mockReactivateCapability).toHaveBeenCalledWith(
        "skill-1",
        "1.0.0",
        "admin",
        expect.any(Object)
      )
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "installed"
          })
        })
      )
    })

    it("activatePack 找不到处于 paused 状态的安装记录时抛出 PackInstallationNotFoundError", async () => {
      mockFindFirst.mockResolvedValueOnce(null)

      await expect(activatePack("test-pack", "ws-1", "admin", testDeps)).rejects.toThrow(
        PackInstallationNotFoundError
      )
    })
  })

  describe("satisfiesSemver helper utility", () => {
    it("应该正确判断范围满足情况", () => {
      expect(satisfiesSemver("1.0.0", ">=1.0.0 <2.0.0")).toBe(true)
      expect(satisfiesSemver("2.0.0", ">=1.0.0 <2.0.0")).toBe(false)
      expect(satisfiesSemver("1.5.0", ">=1.0.0")).toBe(true)
      expect(satisfiesSemver("0.9.0", ">=1.0.0")).toBe(false)
      expect(satisfiesSemver("1.0.0", "1.0.0")).toBe(true)
      expect(satisfiesSemver("1.0.1", "1.0.0")).toBe(false)
    })
  })

  describe("P0-3: 行业包安装补齐 SkillBinding 创建", () => {
    // P0-3 修复（2026-07-07）：验证行业包安装 Agent 时同步创建 SkillBinding 记录，
    // 修复前仅写 Agent.bindSkills JSON 字段，SkillBinding 表为空，
    // 导致 SkillDetailPanel「已绑定智能体」永远显示「暂未绑定至任何智能体」。
    // 设计依据：AGENTS.md §4.1 SkillBinding 是 Harness Runtime 治理对象；
    //           §3.2.1 行业包安装本身已是治理门禁流程，安装时创建 SkillBinding 不违反治理意图。
    const manifestWithAgentAndBindSkills = {
      ...validManifest,
      agents: [
        {
          id: "agent-1",
          name: "Test Agent",
          role: "assistant",
          description: "Test Agent for P0-3",
          bindSkills: ["skill-1"], // 引用 validManifest.capabilities[0].id
          automationLevel: "L2"
        }
      ]
    }

    it("installPack 安装 Agent 时同步创建 SkillBinding 记录（双写 bindSkills JSON + SkillBinding 表）", async () => {
      mockFindFirst.mockResolvedValueOnce(null) // 无已安装记录
      mockCreate.mockResolvedValueOnce({ id: "inst-1" }) // 创建安装记录
      mockFindMany.mockResolvedValue([]) // 无同名冲突 Agent
      mockFindUnique.mockResolvedValue(null) // Skill/Agent 不存在，创建
      mockRegisterCapability.mockResolvedValue({})

      await installPack(manifestWithAgentAndBindSkills as any, "ws-1", "admin", testDeps)

      // P0-4 修复：升级时先 deleteMany 再 create，不再使用 upsert
      expect(mockSkillBindingDeleteMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { agentId: "ws-1:agent-1" } })
      )
      expect(mockSkillBindingCreate).toHaveBeenCalled()
      const createCall = mockSkillBindingCreate.mock.calls[0][0]
      // skillId 应被 scoped 化：ws-1:skill-1（因为 skill-1 在 packSkillIds 中）
      expect(createCall.data.agentId).toBe("ws-1:agent-1")
      expect(createCall.data.skillId).toBe("ws-1:skill-1")
      expect(createCall.data.workspaceId).toBe("ws-1")
    })

    it("installPack 无 agents 字段时不创建任何 SkillBinding（避免空触发）", async () => {
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindMany.mockResolvedValue([])
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})

      await installPack(validManifest as any, "ws-1", "admin", testDeps)

      // 无 agents → 无 SkillBinding 创建/删除
      expect(mockSkillBindingDeleteMany).not.toHaveBeenCalled()
      expect(mockSkillBindingCreate).not.toHaveBeenCalled()
    })

    it("installPack Agent 无 bindSkills 时不创建任何 SkillBinding", async () => {
      const manifestWithAgentNoBindSkills = {
        ...validManifest,
        agents: [
          {
            id: "agent-1",
            name: "Test Agent No Skills",
            role: "assistant",
            description: "Test Agent without bindSkills",
            // 无 bindSkills 字段
            automationLevel: "L2"
          }
        ]
      }
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindMany.mockResolvedValue([])
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})

      await installPack(manifestWithAgentNoBindSkills as any, "ws-1", "admin", testDeps)

      // Agent 无 bindSkills → 无 SkillBinding 创建
      expect(mockSkillBindingDeleteMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { agentId: "ws-1:agent-1" } })
      )
      expect(mockSkillBindingCreate).not.toHaveBeenCalled()
    })

    it("installPack 升级时 Agent 已存在：先删除旧 SkillBinding 再创建新绑定", async () => {
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindMany.mockResolvedValue([])
      // Agent 已存在 → 走 update 分支
      mockFindUnique.mockImplementation((args: any) => {
        if (args.where?.id === "ws-1:agent-1") return Promise.resolve({ id: "ws-1:agent-1" })
        return Promise.resolve(null)
      })
      mockRegisterCapability.mockResolvedValue({})

      await installPack(manifestWithAgentAndBindSkills as any, "ws-1", "admin", testDeps)

      // P0-4 修复：升级/重装时必须先清理旧绑定再创建
      expect(mockSkillBindingDeleteMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { agentId: "ws-1:agent-1" } })
      )
      expect(mockSkillBindingCreate).toHaveBeenCalled()
    })

    it("installPack 升级时减少 bindSkills：旧的 SkillBinding 不应保留", async () => {
      const manifestWithTwoSkills = {
        ...validManifest,
        capabilities: [
          ...validManifest.capabilities,
          { ...validManifest.capabilities[0], id: "skill-2" }
        ],
        agents: [
          {
            id: "agent-1",
            name: "Test Agent",
            role: "assistant",
            description: "Test Agent",
            bindSkills: ["skill-1", "skill-2"],
            automationLevel: "L2"
          }
        ]
      }
      const manifestWithOneSkill = {
        ...validManifest,
        packVersion: "1.1.0",
        agents: [
          {
            id: "agent-1",
            name: "Test Agent",
            role: "assistant",
            description: "Test Agent",
            bindSkills: ["skill-1"],
            automationLevel: "L2"
          }
        ]
      }

      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindMany.mockResolvedValue([])
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})

      // 第一次安装：两个 skill
      await installPack(manifestWithTwoSkills as any, "ws-1", "admin", testDeps)
      expect(mockSkillBindingCreate).toHaveBeenCalledTimes(2)

      mockFindFirst.mockReset()
      mockCreate.mockReset()
      mockSkillBindingDeleteMany.mockClear()
      mockSkillBindingCreate.mockClear()

      // 第二次升级安装：同一个 workspace，不同 packVersion
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindMany.mockResolvedValue([])
      mockFindUnique.mockResolvedValue({ id: "ws-1:agent-1" })
      mockRegisterCapability.mockResolvedValue({})

      await installPack(manifestWithOneSkill as any, "ws-1", "admin", testDeps)
      expect(mockSkillBindingDeleteMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { agentId: "ws-1:agent-1" } })
      )
      expect(mockSkillBindingCreate).toHaveBeenCalledTimes(1)
      expect(mockSkillBindingCreate.mock.calls[0][0].data.skillId).toBe("ws-1:skill-1")
    })

    it("installPack Agent 引用本包未声明的 skill 时不触发外键错误", async () => {
      const manifestWithMissingSkill = {
        ...validManifest,
        agents: [
          {
            id: "agent-1",
            name: "Test Agent",
            role: "assistant",
            description: "Test Agent",
            bindSkills: ["skill-1", "skill-not-in-pack"],
            automationLevel: "L2"
          }
        ]
      }
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindMany.mockResolvedValue([])
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})

      await installPack(manifestWithMissingSkill as any, "ws-1", "admin", testDeps)

      // 只创建本包声明的 skill 绑定，未声明 skill 被过滤
      expect(mockSkillBindingCreate).toHaveBeenCalledTimes(1)
      expect(mockSkillBindingCreate.mock.calls[0][0].data.skillId).toBe("ws-1:skill-1")
    })
  })

  describe("P6-3: listInstalledPacks 附加 manifest 最新版本（版本 bug 回归）", () => {
    // P6-3 修复（2026-08-24）：pack-upgrade-modal 曾硬编码 LATEST_VERSIONS=1.1.0，
    // 与 manifest 实际版本（1.2.0）脱节，导致已安装 1.1.0 的用户永远收不到升级提示。
    // 修复后 listInstalledPacks 附加 latestVersion（manifest 编译结果），UI 数据驱动。
    const installedRecord = (overrides: any = {}) => ({
      id: "inst-1",
      packId: "foreign-trade",
      packVersion: "1.1.0",
      status: "installed",
      ...overrides,
    })

    beforeEach(() => {
      vi.mocked(compilePackManifest).mockReset()
      mockCount.mockResolvedValue(1)
    })

    it("已安装 1.1.0 + manifest 1.2.0 → latestVersion=1.2.0（升级可被检测）", async () => {
      mockFindMany.mockResolvedValueOnce([installedRecord()])
      vi.mocked(compilePackManifest).mockReturnValue({ packVersion: "1.2.0" } as any)

      const result = await listInstalledPacks("ws-1")

      expect(result.packs).toHaveLength(1)
      expect(result.packs[0].packVersion).toBe("1.1.0")
      expect(result.packs[0].latestVersion).toBe("1.2.0")
      expect(vi.mocked(compilePackManifest)).toHaveBeenCalledWith("foreign-trade")
    })

    it("manifest 编译失败（包文件缺失/非法）→ latestVersion 降级为已安装版本，不阻断列表", async () => {
      mockFindMany.mockResolvedValueOnce([installedRecord()])
      vi.mocked(compilePackManifest).mockImplementation(() => {
        throw new Error("manifest not found")
      })

      const result = await listInstalledPacks("ws-1")

      expect(result.packs).toHaveLength(1)
      expect(result.packs[0].latestVersion).toBe("1.1.0")
    })

    it("多包列表逐一附加各自 manifest 版本", async () => {
      mockFindMany.mockResolvedValueOnce([
        installedRecord({ id: "inst-1", packId: "foreign-trade" }),
        installedRecord({ id: "inst-2", packId: "other-pack", packVersion: "0.9.0" }),
      ])
      vi.mocked(compilePackManifest).mockImplementation((packId: string) =>
        ({ packVersion: packId === "foreign-trade" ? "1.2.0" : "1.0.0" }) as any
      )

      const result = await listInstalledPacks("ws-1")

      expect(result.packs[0].latestVersion).toBe("1.2.0")
      expect(result.packs[1].latestVersion).toBe("1.0.0")
    })
  })

  describe("P6-4: installPack 安装期校验 src/ 运行时模块契约", () => {
    // P6-4：能力缝动态 import 的模块必须在安装期存在（fail-fast），
    // 将"运行期 503 降级"提前为"安装期拒绝"。mock 默认返回 []（放行），
    // 本组用例单独 mock 失败场景验证 PackManifestInvalidError 与不写 DB。
    // 注意：用 mockImplementation 而非 mockReturnValueOnce，避免 once 队列
    // 在 beforeEach(clearAllMocks) 后跨用例残留导致返回 undefined。
    afterEach(() => {
      vi.mocked(validateRuntimeModules).mockReset()
      vi.mocked(validateRuntimeModules).mockReturnValue([])
    })

    it("runtimeModules 校验失败 → 抛出 PackManifestInvalidError，不写 DB", async () => {
      vi.mocked(validateRuntimeModules).mockImplementation(() => [
        "runtimeModule 'handlers/not-exist-handler' 声明的文件缺失：src/handlers/not-exist-handler.ts",
      ])

      const error = await installPack(validManifest as any, "ws-1", "admin", testDeps).catch(
        (e: unknown) => e
      )

      expect(error).toBeInstanceOf(PackManifestInvalidError)
      expect((error as Error).message).toMatch(/runtimeModules 契约校验失败/)
      expect((error as Error).message).toContain("handlers/not-exist-handler")
      expect((error as Error).message).toContain("test-pack")
      expect(mockCreate).not.toHaveBeenCalled()
      expect(mockRegisterCapability).not.toHaveBeenCalled()
    })

    it("多个校验错误合并为一条错误消息（; 分隔）", async () => {
      vi.mocked(validateRuntimeModules).mockImplementation(() => [
        "runtimeModule 'a' 声明的文件缺失：src/a.ts",
        "runtimeModule 'b' 路径非法",
      ])

      await expect(installPack(validManifest as any, "ws-1", "admin", testDeps)).rejects.toThrow(
        /src\/a\.ts; runtimeModule 'b' 路径非法/
      )
    })

    it("校验以 manifest.packId 与整个 manifest 为参数（契约调用形态）", async () => {
      vi.mocked(validateRuntimeModules).mockClear()
      vi.mocked(validateRuntimeModules).mockReturnValue([])

      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})

      await installPack(validManifest as any, "ws-1", "admin", testDeps)

      expect(vi.mocked(validateRuntimeModules)).toHaveBeenCalledWith(
        "test-pack",
        validManifest
      )
    })
  })

  describe("Phase 2: 双轨执行（DB 轨 + Runtime 轨集成，docs/pack-runtime-context-design.md §5）", () => {
    // Runtime 轨 mock 经 PackLoaderDeps 注入（loader 已预留注入缝），
    // 验证 installPack/uninstallPack 与 mounter 的编排契约，而非 mounter 内部逻辑
    //（mounter 内部路径防御/回滚由 SDK 层 pack-runtime-mounter.test.ts 覆盖）。
    const runtimeManifest = {
      ...validManifest,
      runtimeEffects: [
        {
          type: "register-skill-executor",
          skillId: "inquiry-skill",
          executor: "./src/handlers/inquiry-executor.ts",
        },
        {
          type: "register-prompt-section",
          sectionName: "trade-context",
          order: 10,
          contentFile: "prompts/trade-context.md",
        },
      ],
    }
    const fakeDisposers = [
      { effectIndex: 0, disposerId: "disp-0", mountedAt: "2026-08-24T00:00:00.000Z" },
      { effectIndex: 1, disposerId: "disp-1", mountedAt: "2026-08-24T00:00:00.000Z" },
    ]
    const fakeCtx = { skills: {}, prompts: {} } as any
    let mockMountPackEffects: any
    let mockUnmountPackEffects: any
    let mockGetPackRuntimeContext: any

    beforeEach(() => {
      // mock 模拟真实 mounter 行为：挂载成功时经 deps.writeAuditLog 回调留痕，
      // 使 bridgeRuntimeAudit 的 traceId 注入可被断言（RT-404）
      mockMountPackEffects = vi.fn().mockImplementation(
        async (packId: string, _effects: unknown, _ctx: unknown, deps: any) => {
          await deps.writeAuditLog?.({
            action: "pack.runtime.mounted",
            packId,
            effectType: "register-skill-executor",
            effectIndex: 0,
            at: "2026-08-24T00:00:00.000Z",
          })
          return { disposers: fakeDisposers }
        },
      )
      mockUnmountPackEffects = vi.fn().mockImplementation(
        async (packId: string, _metas: unknown, deps: any) => {
          await deps.writeAuditLog?.({
            action: "pack.runtime.unmounted",
            packId,
            effectIndex: 0,
            at: "2026-08-24T00:00:00.000Z",
          })
        },
      )
      mockGetPackRuntimeContext = vi.fn().mockReturnValue(fakeCtx)
    })

    const runtimeDeps = () => ({
      ...testDeps,
      mountPackEffects: mockMountPackEffects,
      unmountPackEffects: mockUnmountPackEffects,
      getPackRuntimeContext: mockGetPackRuntimeContext,
    })

    it("RT-201：installPack 挂载 Runtime 轨（workspace scoped effects + 挂载元数据写 DB）", async () => {
      mockFindFirst.mockResolvedValueOnce(null) // 重复安装检查
      // 7d-pre 升级检查的 findFirst 未 mock → undefined → 跳过旧版本卸载
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})

      await installPack(runtimeManifest as any, "ws-1", "admin", runtimeDeps())

      expect(mockMountPackEffects).toHaveBeenCalledTimes(1)
      const [packId, effects, ctx, mountDeps] = mockMountPackEffects.mock.calls[0]
      expect(packId).toBe("test-pack")
      // effects 已做 workspace scoped 化（不同 workspace 安装同一包互不覆盖）
      expect(effects).toEqual([
        {
          type: "register-skill-executor",
          skillId: "ws-1:inquiry-skill",
          executor: "./src/handlers/inquiry-executor.ts",
        },
        {
          type: "register-prompt-section",
          sectionName: "ws-1:trade-context",
          order: 10,
          contentFile: "prompts/trade-context.md",
        },
      ])
      expect(ctx).toBe(fakeCtx)
      expect(mountDeps.loadModule).toBeDefined()
      expect(mountDeps.readFile).toBeDefined()
      expect(mountDeps.writeAuditLog).toBeDefined()
      // DB 轨写入 Runtime 轨挂载元数据（重启后按元数据重建，RT-205 前置）
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "installed",
            runtimeDisposers: fakeDisposers,
            runtimeMountedAt: expect.any(Date),
          }),
        })
      )
    })

    it("RT-201：mount 失败 → mounter 内部已回滚，异常落入 catch 执行 DB 轨回滚", async () => {
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})
      mockMountPackEffects.mockRejectedValue(new Error("effect mount failed"))

      await expect(
        installPack(runtimeManifest as any, "ws-1", "admin", runtimeDeps())
      ).rejects.toThrow("effect mount failed")

      // DB 轨回滚：安装记录标记 failed + 错误消息
      expect(mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "failed",
            errorMessage: "effect mount failed",
          }),
        })
      )
      // 已注册能力被回滚废弃
      expect(mockDeprecateCapability).toHaveBeenCalled()
      // 审计失败留痕
      expect(mockUpdateAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({ auditId: "audit-1", status: "failed" })
      )
    })

    it("RT-202：uninstallPack Runtime 轨先行（disposers 传入 + 元数据清空）", async () => {
      mockFindFirst.mockResolvedValueOnce({
        id: "inst-1",
        packId: "test-pack",
        packVersion: "1.0.0",
        status: "installed",
        installedCapabilities: JSON.stringify(["skill-1@1.0.0"]),
        manifest: runtimeManifest,
        runtimeDisposers: fakeDisposers,
      })

      await uninstallPack("test-pack", "1.0.0", "ws-1", "admin", runtimeDeps())

      expect(mockUnmountPackEffects).toHaveBeenCalledTimes(1)
      const [packId, metas, unmountDeps] = mockUnmountPackEffects.mock.calls[0]
      expect(packId).toBe("test-pack")
      expect(metas).toEqual(fakeDisposers)
      expect(unmountDeps.writeAuditLog).toBeDefined()
      // DB 轨清空挂载元数据 + 记录卸载时间
      expect(mockUpdate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: "uninstalled",
            runtimeUnmountedAt: expect.any(Date),
          }),
        })
      )
    })

    it("历史包兼容：无 runtimeEffects / 无 runtimeDisposers → Runtime 轨跳过", async () => {
      // 安装：manifest 无 runtimeEffects → 不挂载
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})
      await installPack(validManifest as any, "ws-1", "admin", runtimeDeps())
      expect(mockMountPackEffects).not.toHaveBeenCalled()

      // 卸载：安装记录无 runtimeDisposers → 不卸载
      mockFindFirst.mockResolvedValueOnce({
        id: "inst-2",
        packId: "test-pack",
        packVersion: "1.0.0",
        status: "installed",
        installedCapabilities: JSON.stringify(["skill-1@1.0.0"]),
      })
      await uninstallPack("test-pack", "1.0.0", "ws-1", "admin", runtimeDeps())
      expect(mockUnmountPackEffects).not.toHaveBeenCalled()
    })

    it("RT-404：installPack 的主审计与 Runtime 轨审计共享同一 traceId（全链路贯穿）", async () => {
      mockFindFirst.mockResolvedValueOnce(null)
      mockCreate.mockResolvedValueOnce({ id: "inst-1" })
      mockFindUnique.mockResolvedValue(null)
      mockRegisterCapability.mockResolvedValue({})

      await installPack(runtimeManifest as any, "ws-1", "admin", runtimeDeps())

      // 主审计（pack.install.started）携带 traceId
      expect(mockCreateAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "pack.install.started",
          traceId: expect.stringMatching(/^trace-/),
        })
      )
      const mainTraceId = mockCreateAuditEntry.mock.calls.find(
        (c: any[]) => c[0]?.action === "pack.install.started"
      )?.[0]?.traceId

      // Runtime 轨审计（pack.runtime.mounted）携带相同 traceId
      const runtimeAuditCalls = mockWriteAuditLog.mock.calls.filter(
        (c: any[]) => typeof c[0]?.action === "string" && c[0].action.startsWith("pack.runtime.")
      )
      expect(runtimeAuditCalls.length).toBeGreaterThan(0)
      for (const call of runtimeAuditCalls) {
        expect(call[0].traceId).toBe(mainTraceId)
      }
    })

    it("RT-404：uninstallPack 的主审计与 Runtime 轨审计共享同一 traceId", async () => {
      mockFindFirst.mockResolvedValueOnce({
        id: "inst-1",
        packId: "test-pack",
        packVersion: "1.0.0",
        status: "installed",
        installedCapabilities: JSON.stringify(["skill-1@1.0.0"]),
        manifest: runtimeManifest,
        runtimeDisposers: fakeDisposers,
      })

      await uninstallPack("test-pack", "1.0.0", "ws-1", "admin", runtimeDeps())

      expect(mockCreateAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "pack.uninstall.started",
          traceId: expect.stringMatching(/^trace-/),
        })
      )
      const mainTraceId = mockCreateAuditEntry.mock.calls.find(
        (c: any[]) => c[0]?.action === "pack.uninstall.started"
      )?.[0]?.traceId

      const runtimeAuditCalls = mockWriteAuditLog.mock.calls.filter(
        (c: any[]) => typeof c[0]?.action === "string" && c[0].action.startsWith("pack.runtime.")
      )
      expect(runtimeAuditCalls.length).toBeGreaterThan(0)
      for (const call of runtimeAuditCalls) {
        expect(call[0].traceId).toBe(mainTraceId)
      }
    })

    it("RT-204：withInstallGate 同 key 串行化，后请求在前者完成后才执行", async () => {
      const order: string[] = []
      const p1 = withInstallGate("ws-1:test-pack", async () => {
        order.push("s1")
        await new Promise((r) => setTimeout(r, 20))
        order.push("e1")
        return 1
      })
      const p2 = withInstallGate("ws-1:test-pack", async () => {
        order.push("s2")
        return 2
      })
      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1).toBe(1)
      expect(r2).toBe(2)
      // p2 必须等 p1 完全结束（e1）后才启动（s2）
      expect(order).toEqual(["s1", "e1", "s2"])
    })

    it("RT-204：不同 packId 的安装互不阻塞（锁键隔离）", async () => {
      const order: string[] = []
      const slow = withInstallGate("ws-1:pack-a", async () => {
        await new Promise((r) => setTimeout(r, 15))
        order.push("a")
        return 1
      })
      const fast = withInstallGate("ws-1:pack-b", async () => {
        order.push("b")
        return 2
      })
      const results = await Promise.all([slow, fast])
      expect(results).toEqual([1, 2])
      // b 不被 a 阻塞，先完成
      expect(order).toEqual(["b", "a"])
    })

    it("RT-204：release 后锁删除，再次安装可重新进入", async () => {
      await withInstallGate("ws-1:test-pack", async () => "first")
      const second = await withInstallGate("ws-1:test-pack", async () => "second")
      expect(second).toBe("second")
    })

    it("RT-205：rehydrateWorkspaceRuntime 从 runtimeDisposers 元数据重建挂载", async () => {
      // 只重建 status='installed' 且携 runtimeDisposers + manifest.runtimeEffects 的记录
      mockFindMany.mockResolvedValueOnce([
        {
          id: "rec-1",
          packId: "test-pack",
          packVersion: "1.0.0",
          status: "installed",
          manifest: runtimeManifest,
          runtimeDisposers: fakeDisposers,
        },
        {
          // 有 runtimeDisposers 但 manifest 无 runtimeEffects → 跳过
          id: "rec-2",
          packId: "legacy-pack",
          packVersion: "1.0.0",
          status: "installed",
          manifest: validManifest,
          runtimeDisposers: fakeDisposers,
        },
        {
          // 有 runtimeEffects 但无 runtimeDisposers（未挂载成功/历史记录）→ 跳过
          id: "rec-3",
          packId: "test-pack",
          packVersion: "2.0.0",
          status: "installed",
          manifest: runtimeManifest,
        },
      ])

      const result = await rehydrateWorkspaceRuntime("ws-1", runtimeDeps())

      expect(result.rehydrated).toBe(1)
      // 只对 rec-1 执行了 mount，且 workspace scoped 化效果已传入
      const mountCalls = mockMountPackEffects.mock.calls
      expect(mountCalls.length).toBe(1)
      const [packId, effects, ctx, mountDeps] = mountCalls[0]
      expect(packId).toBe("test-pack")
      expect(effects[0].skillId).toBe("ws-1:inquiry-skill")
      expect(mountDeps).toMatchObject({ writeAuditLog: undefined })
    })

    it("RT-205：单条重建失败仅记录并继续，不阻断整体", async () => {
      mockFindMany.mockResolvedValueOnce([
        {
          id: "rec-1",
          packId: "bad-pack",
          packVersion: "1.0.0",
          status: "installed",
          manifest: runtimeManifest,
          runtimeDisposers: fakeDisposers,
        },
        {
          id: "rec-2",
          packId: "good-pack",
          packVersion: "1.0.0",
          status: "installed",
          manifest: runtimeManifest,
          runtimeDisposers: fakeDisposers,
        },
      ])
      const mount = vi
        .fn()
        .mockRejectedValueOnce(new Error("mount failed"))
        .mockResolvedValueOnce({ disposers: fakeDisposers })
      const deps = {
        ...runtimeDeps(),
        mountPackEffects: mount,
      }
      const result = await rehydrateWorkspaceRuntime("ws-1", deps)
      expect(result.rehydrated).toBe(1)
      expect(mount).toHaveBeenCalledTimes(2)
    })
  })
})

describe("P6-3: industry-pack-defaults 运行时配置", () => {
  // P6-3：6 处调用点的 DEFAULT_PACK_ID 硬编码收敛为运行时配置源
  afterEach(() => {
    delete process.env.DEFAULT_INDUSTRY_PACK_ID
  })

  it("未配置环境变量时默认 fallback 为 foreign-trade", async () => {
    vi.resetModules()
    delete process.env.DEFAULT_INDUSTRY_PACK_ID
    const mod = await import("../industry-pack-defaults")
    expect(mod.DEFAULT_PACK_ID).toBe("foreign-trade")
  })

  it("环境变量 DEFAULT_INDUSTRY_PACK_ID 覆盖默认值（切换运营行业零代码改动）", async () => {
    vi.resetModules()
    process.env.DEFAULT_INDUSTRY_PACK_ID = "manufacturing"
    const mod = await import("../industry-pack-defaults")
    expect(mod.DEFAULT_PACK_ID).toBe("manufacturing")
  })
})
