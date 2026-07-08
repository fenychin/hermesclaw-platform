/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  installPack,
  uninstallPack,
  activatePack,
  satisfiesSemver,
  PackManifestInvalidError,
  PackAlreadyInstalledError,
  PackDependencyNotMetError,
  PackInstallationNotFoundError,
  PackCoreVersionIncompatibleError
} from "../industry-pack-loader"
import { validateManifest } from "@hermesclaw/event-contracts"
import { CapabilityAlreadyRegisteredError } from "../capability-registry"
import { prisma } from "@/lib/prisma"

vi.mock("@hermesclaw/industry-pack-sdk", () => ({
  validateIndustryPackCompatibility: vi.fn().mockReturnValue({ passed: true }),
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
})
