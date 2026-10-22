// @vitest-environment node
/**
 * 真实 install 链路端到端验证（Phase 4 / P4-6 后续，design-doc §5 双轨执行）
 * ——与 unit 级 loader 测试（模拟 prisma/mount）的区别：
 *   本套件走【真实 PostgreSQL】（DATABASE_URL_TEST）上的完整 install 链路：
 *      installPack → DB 轨写多个实体表 + Runtime 轨挂载 → runtimeDisposers/runtimeMountedAt 落库
 *      rehydrateWorkspaceRuntime → 从 runtimeDisposers 元数据重建挂载
 *      uninstallPack → Runtime 轨先行逆序卸载 → runtimeDisposers 清空 + runtimeUnmountedAt
 *   manifest 使用真实 foreign-trade 兼容范围（0.12.0-4.0.0 覆盖当前 sysVer 3.00.00），
 *   并注入一个 register-prompt-section 运行时效果，走 readPackAsset 读取真实提示词文件。
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  installPack,
  uninstallPack,
  rehydrateWorkspaceRuntime,
  getPackRuntimeContext,
} from "@/lib/server/industry-pack-loader"
import type { IndustryPackManifest } from "@orrix/agent-os/event-contracts"

const PACK_ID = "foreign-trade"
const PACK_VERSION = "1.9.9-e2e"

function buildManifest(): IndustryPackManifest {
  return {
    manifestVersion: "1.0",
    packId: PACK_ID,
    packName: "外贸行业包",
    packVersion: PACK_VERSION,
    description: "真实 install 链路验证用 manifest（packId 复用真实行业包以通过 getCachedManifest 兼容检查）",
    author: "HermesClaw Team",
    license: "internal",
    tags: ["foreign-trade", "e2e"],
    targetIndustry: "foreign-trade",
    compatibleHermesApi: { min: "0.12.0", max: "4.0.0" },
    compatibleRuntimeApi: { min: "0.12.0", max: "4.0.0" },
    minHarnessCoreVersion: "0.0.0",
    changelog: "e2e real-chain verification",
    dependencies: [],
    capabilities: [
      {
        id: "inquiry-handling",
        type: "skill",
        displayName: "询盘处理",
        description: "处理客户询盘",
        version: "1.0.0",
        inputSchema: { type: "object", properties: {} },
        outputSchema: { type: "object", properties: {} },
        tags: ["inquiry"],
        changelog: "",
      },
    ],
    runtimeEffects: [
      {
        type: "register-prompt-section",
        sectionName: "inquiry-analysis",
        order: 5,
        contentFile: "prompts/inquiry-analysis.md",
      },
    ],
  }
}

describe("真实 install 链路（真实 PG，Phase 4 双轨执行）", () => {
  let workspaceId: string

  beforeAll(async () => {
    if (!process.env.DATABASE_URL_TEST) {
      console.warn("DATABASE_URL_TEST not set, skipping real-chain E2E suite")
      return
    }
    const ws = await prisma.workspace.create({
      data: {
        name: "E2E Real Chain WS",
        plan: "free",
        automationLevel: "L2",
        status: "active",
      },
    })
    workspaceId = ws.id
  })

  afterAll(async () => {
    if (!workspaceId) return
    try {
      await prisma.capabilityVersion.deleteMany({ where: { workspaceId } })
    } catch {}
    try {
      await prisma.skill.deleteMany({ where: { id: { startsWith: workspaceId } } })
    } catch {}
    try {
      await prisma.industryPackInstallation.deleteMany({ where: { workspaceId } })
    } catch {}
    try {
      await prisma.auditLog.deleteMany({ where: { workspaceId } })
    } catch {}
    try {
      await prisma.workspace.delete({ where: { id: workspaceId } })
    } catch {}
  })

  it("RL-1: installPack 真实写库——Runtime 轨挂载 + runtimeDisposers/runtimeMountedAt 落库", async () => {
    const manifest = buildManifest()
    await installPack(manifest, workspaceId, "e2e-tester")

    const row = await prisma.industryPackInstallation.findFirst({
      where: { workspaceId, packId: PACK_ID, packVersion: PACK_VERSION },
    })
    expect(row).not.toBeNull()
    expect(row!.status).toBe("installed")
    // P2 字段：Runtime 轨挂载元数据必须真实落库
    const disposers = row!.runtimeDisposers as unknown
    expect(Array.isArray(disposers)).toBe(true)
    expect((disposers as unknown[]).length).toBe(1)
    expect(row!.runtimeMountedAt).not.toBeNull()

    // 配套实体表真实写入：技能 + 能力注册 + 审计（pack.install.started → success）
    const scopedSkill = await prisma.skill.findUnique({ where: { id: `${workspaceId}:inquiry-handling` } })
    expect(scopedSkill).not.toBeNull()
    const cap = await prisma.capabilityVersion.findFirst({
      where: { workspaceId, capabilityId: `${workspaceId}:inquiry-handling` },
    })
    expect(cap).not.toBeNull()
    const audit = await prisma.auditLog.findFirst({ where: { workspaceId, action: "pack.install.started" } })
    expect(audit).not.toBeNull()
  })

  it("RL-2: Runtime 轨真实挂载进 PackRuntimeContext（workspace scoped prompt section）", () => {
    const ctx = getPackRuntimeContext()
    const sections = ctx.prompts.listSections().map((s) => s.name)
    expect(sections).toContain(`${workspaceId}:inquiry-analysis`)
  })

  it("RL-3: rehydrateWorkspaceRuntime 从 runtimeDisposers 元数据重建挂载", async () => {
    const { rehydrated } = await rehydrateWorkspaceRuntime(workspaceId, { prisma })
    expect(rehydrated).toBeGreaterThanOrEqual(1)

    const ctx = getPackRuntimeContext()
    const sections = ctx.prompts.listSections().map((s) => s.name)
    expect(sections).toContain(`${workspaceId}:inquiry-analysis`)
  })

  it("RL-4: uninstallPack Runtime 轨先行卸载——runtimeDisposers 清空 + runtimeUnmountedAt", async () => {
    await uninstallPack(PACK_ID, PACK_VERSION, workspaceId, "e2e-tester")

    const after = await prisma.industryPackInstallation.findFirst({
      where: { workspaceId, packId: PACK_ID, packVersion: PACK_VERSION },
    })
    expect(after).not.toBeNull()
    expect(after!.status).toBe("uninstalled")
    expect(after!.runtimeDisposers).toBeNull()
    expect(after!.runtimeUnmountedAt).not.toBeNull()

    // Runtime 轨卸载后从上下文退场（workspace scoped key 移除）
    const ctx = getPackRuntimeContext()
    const sections = ctx.prompts.listSections().map((s) => s.name)
    expect(sections).not.toContain(`${workspaceId}:inquiry-analysis`)
  })
})