// @vitest-environment node
/**
 * M5 / Prompt 7 · attribution-resolver 单测（注入 3：版本快照链完整性断言先行）
 *
 * 覆盖：
 * - resolveAttributionForPublishTask：404 / 全链快照字段与 detail 精确断言 /
 *   brief.templateVersion 优先 + template.version 兜底 / 逐环缺失降级（不抛错）/
 *   readStringArray 容错 / workspace 隔离参数
 * - isAttributionChainComplete：四环全 resolved 才完整，缺任一环 → false
 * - readAttributionDimension：六维取值（template/assetVersion 的 `@v` 拼接与 `?` 兜底）
 * - readFrozenAttributionDimension / isFrozenAttributionChainComplete：非对象与缺字段容错
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { prisma } from "@/lib/prisma"
import {
  ATTRIBUTION_DIMENSIONS,
  isAttributionChainComplete,
  isFrozenAttributionChainComplete,
  readAttributionDimension,
  readFrozenAttributionDimension,
  resolveAttributionForPublishTask,
  type AttributionLink,
  type PublishAttributionSnapshot,
} from "@/lib/server/content-factory/attribution-resolver"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publishTask: { findFirst: vi.fn() },
    videoScript: { findFirst: vi.fn() },
    creativeBrief: { findFirst: vi.fn() },
    creativeTemplate: { findFirst: vi.fn() },
    asset: { findMany: vi.fn() },
  },
}))

const publishTask = vi.mocked(prisma.publishTask, true)
const videoScript = vi.mocked(prisma.videoScript, true)
const creativeBrief = vi.mocked(prisma.creativeBrief, true)
const creativeTemplate = vi.mocked(prisma.creativeTemplate, true)
const asset = vi.mocked(prisma.asset, true)

const WS = "ws-1"

const TASK_FULL = {
  id: "t-1",
  workspaceId: WS,
  campaignId: "c-1",
  scriptId: "s-1",
  channel: "tiktok",
  locale: "zh-CN",
  coverAssetId: "a-cover",
  contentAssetIds: ["a-1", "a-2"],
}
const SCRIPT = { id: "s-1", workspaceId: WS, briefId: "b-1", status: "APPROVED" }
const BRIEF = {
  id: "b-1",
  workspaceId: WS,
  templateId: "tpl-1",
  templateVersion: 3,
  creativeAngle: "痛点开场",
  hook: "问句",
}
const TEMPLATE = { id: "tpl-1", workspaceId: WS, version: 7 }
const ASSET_ROWS = [
  { id: "a-cover", workspaceId: WS, version: 1 },
  { id: "a-1", workspaceId: WS, version: 2 },
  { id: "a-2", workspaceId: WS, version: 5 },
]

function mockFullChain(overrides?: {
  task?: Record<string, unknown>
  script?: Record<string, unknown> | null
  brief?: Record<string, unknown> | null
  template?: Record<string, unknown> | null
  assets?: Array<Record<string, unknown>> | null
}) {
  publishTask.findFirst.mockResolvedValue((overrides?.task ?? TASK_FULL) as never)
  if (overrides?.script === null) {
    videoScript.findFirst.mockResolvedValue(null as never)
  } else if (overrides?.script) {
    videoScript.findFirst.mockResolvedValue(overrides.script as never)
  } else {
    videoScript.findFirst.mockResolvedValue(SCRIPT as never)
  }
  if (overrides?.brief === null) {
    creativeBrief.findFirst.mockResolvedValue(null as never)
  } else if (overrides?.brief) {
    creativeBrief.findFirst.mockResolvedValue(overrides.brief as never)
  } else {
    creativeBrief.findFirst.mockResolvedValue(BRIEF as never)
  }
  if (overrides?.template === null) {
    creativeTemplate.findFirst.mockResolvedValue(null as never)
  } else if (overrides?.template) {
    creativeTemplate.findFirst.mockResolvedValue(overrides.template as never)
  } else {
    creativeTemplate.findFirst.mockResolvedValue(TEMPLATE as never)
  }
  if (overrides?.assets === null) {
    asset.findMany.mockResolvedValue([] as never)
  } else if (overrides?.assets) {
    asset.findMany.mockResolvedValue(overrides.assets as never)
  } else {
    asset.findMany.mockResolvedValue(ASSET_ROWS as never)
  }
}

function linkRow(partial: Partial<AttributionLink>): AttributionLink {
  return { link: "publish-task→script", from: "t-1", to: "s-1", resolved: true, detail: "ok", ...partial }
}

function linkOf(snapshot: PublishAttributionSnapshot, link: AttributionLink["link"]): AttributionLink {
  const found = snapshot.links.find((row) => row.link === link)
  expect(found, `缺少环 ${link}`).toBeDefined()
  return found as AttributionLink
}

function fullSnapshot(overrides?: Partial<PublishAttributionSnapshot>): PublishAttributionSnapshot {
  return {
    publishTaskId: "t-1",
    campaignId: "c-1",
    scriptId: "s-1",
    briefId: "b-1",
    templateId: "tpl-1",
    templateVersion: 3,
    creativeAngle: "痛点开场",
    hook: "问句",
    channel: "tiktok",
    locale: "zh-CN",
    assets: [
      { assetId: "a-1", role: "content", version: 2 },
      { assetId: "a-2", role: "content", version: 5 },
    ],
    links: [
      linkRow({}),
      linkRow({ link: "script→brief", from: "s-1", to: "b-1" }),
      linkRow({ link: "brief→template", from: "b-1", to: "tpl-1" }),
      linkRow({ link: "task→assets", from: "t-1", to: "a-1,a-2" }),
    ],
    resolvedAt: "2026-09-15T00:00:00.000Z",
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("resolveAttributionForPublishTask · 链解析（注入 3）", () => {
  it("PublishTask 不存在 → 404 PUBLISH_TASK_NOT_FOUND，链上查询不发生", async () => {
    publishTask.findFirst.mockResolvedValue(null as never)

    await expect(resolveAttributionForPublishTask(WS, "t-missing")).rejects.toMatchObject({
      errorCode: "PUBLISH_TASK_NOT_FOUND",
      httpStatus: 404,
    })
    expect(publishTask.findFirst).toHaveBeenCalledWith({ where: { id: "t-missing", workspaceId: WS } })
    expect(videoScript.findFirst).not.toHaveBeenCalled()
    expect(creativeBrief.findFirst).not.toHaveBeenCalled()
    expect(creativeTemplate.findFirst).not.toHaveBeenCalled()
    expect(asset.findMany).not.toHaveBeenCalled()
  })

  it("全链完整 → snapshot 字段精确（brief.templateVersion 优先）+ 四环 resolved + 链完整", async () => {
    mockFullChain()

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    expect(snapshot.publishTaskId).toBe("t-1")
    expect(snapshot.campaignId).toBe("c-1")
    expect(snapshot.scriptId).toBe("s-1")
    expect(snapshot.briefId).toBe("b-1")
    expect(snapshot.templateId).toBe("tpl-1")
    expect(snapshot.templateVersion).toBe(3)
    expect(snapshot.creativeAngle).toBe("痛点开场")
    expect(snapshot.hook).toBe("问句")
    expect(snapshot.channel).toBe("tiktok")
    expect(snapshot.locale).toBe("zh-CN")
    expect(snapshot.assets).toEqual([
      { assetId: "a-cover", role: "cover", version: 1 },
      { assetId: "a-1", role: "content", version: 2 },
      { assetId: "a-2", role: "content", version: 5 },
    ])
    expect(snapshot.links.map((row) => row.link)).toEqual([
      "publish-task→script",
      "script→brief",
      "brief→template",
      "task→assets",
    ])
    expect(snapshot.links.every((row) => row.resolved)).toBe(true)
    expect(linkOf(snapshot, "publish-task→script").detail).toBe("VideoScript 已解析（status=APPROVED）")
    expect(linkOf(snapshot, "script→brief").detail).toBe("CreativeBrief 已解析（angle=痛点开场）")
    expect(linkOf(snapshot, "brief→template").detail).toBe("CreativeTemplate 已解析（v3）")
    expect(linkOf(snapshot, "task→assets").detail).toBe("全部 3 个素材已解析（含版本）")
    expect(isAttributionChainComplete(snapshot)).toBe(true)
    expect(Number.isNaN(new Date(snapshot.resolvedAt).getTime())).toBe(false)
    expect(videoScript.findFirst).toHaveBeenCalledWith({ where: { id: "s-1", workspaceId: WS } })
    expect(creativeBrief.findFirst).toHaveBeenCalledWith({ where: { id: "b-1", workspaceId: WS } })
    expect(creativeTemplate.findFirst).toHaveBeenCalledWith({ where: { id: "tpl-1", workspaceId: WS } })
    expect(asset.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["a-cover", "a-1", "a-2"] }, workspaceId: WS },
    })
  })

  it("brief.templateVersion 缺失 → 权威源 template.version 兜底（v7）", async () => {
    mockFullChain({ brief: { ...BRIEF, templateVersion: null } })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    expect(snapshot.templateVersion).toBe(7)
    expect(linkOf(snapshot, "brief→template").detail).toBe("CreativeTemplate 已解析（v7）")
  })

  it("完全无关联的最小任务 → 四环全断、维度全 null、零额外查询", async () => {
    mockFullChain({
      task: {
        id: "t-2",
        workspaceId: WS,
        campaignId: null,
        scriptId: null,
        channel: "xiaohongshu",
        locale: "en-US",
        coverAssetId: null,
        contentAssetIds: [],
      },
    })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-2")

    expect(snapshot.campaignId).toBeNull()
    expect(snapshot.scriptId).toBeNull()
    expect(snapshot.briefId).toBeNull()
    expect(snapshot.templateId).toBeNull()
    expect(snapshot.templateVersion).toBeNull()
    expect(snapshot.creativeAngle).toBeNull()
    expect(snapshot.hook).toBeNull()
    expect(snapshot.channel).toBe("xiaohongshu")
    expect(snapshot.locale).toBe("en-US")
    expect(snapshot.assets).toEqual([])
    const scriptLink = linkOf(snapshot, "publish-task→script")
    expect(scriptLink).toMatchObject({ from: "t-2", to: null, resolved: false, detail: "PublishTask 未关联脚本" })
    expect(linkOf(snapshot, "script→brief")).toMatchObject({
      from: "",
      to: null,
      resolved: false,
      detail: "脚本缺失导致 brief 环未解析",
    })
    expect(linkOf(snapshot, "brief→template")).toMatchObject({
      from: "",
      to: null,
      resolved: false,
      detail: "brief 缺失导致 template 环未解析",
    })
    expect(linkOf(snapshot, "task→assets")).toMatchObject({
      from: "t-2",
      to: null,
      resolved: false,
      detail: "PublishTask 未关联素材",
    })
    expect(isAttributionChainComplete(snapshot)).toBe(false)
    expect(videoScript.findFirst).not.toHaveBeenCalled()
    expect(creativeBrief.findFirst).not.toHaveBeenCalled()
    expect(creativeTemplate.findFirst).not.toHaveBeenCalled()
    expect(asset.findMany).not.toHaveBeenCalled()
  })

  it("scriptId 指向不存在的脚本 → 环 1 断 + brief 环文案降级", async () => {
    mockFullChain({ script: null })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    const scriptLink = linkOf(snapshot, "publish-task→script")
    expect(scriptLink).toMatchObject({
      from: "t-1",
      to: "s-1",
      resolved: false,
      detail: "scriptId 指向的 VideoScript 不存在",
    })
    expect(linkOf(snapshot, "script→brief").detail).toBe("脚本缺失导致 brief 环未解析")
    expect(snapshot.briefId).toBeNull()
    expect(videoScript.findFirst).toHaveBeenCalledTimes(1)
    expect(creativeBrief.findFirst).not.toHaveBeenCalled()
    expect(isAttributionChainComplete(snapshot)).toBe(false)
  })

  it("script 存在但未关联 brief → 环 2 文案『VideoScript 未关联 CreativeBrief』", async () => {
    mockFullChain({ script: { id: "s-1", workspaceId: WS, briefId: null, status: "DRAFT" } })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    expect(linkOf(snapshot, "script→brief")).toMatchObject({
      from: "s-1",
      to: null,
      resolved: false,
      detail: "VideoScript 未关联 CreativeBrief",
    })
    expect(creativeBrief.findFirst).not.toHaveBeenCalled()
    expect(linkOf(snapshot, "brief→template").detail).toBe("brief 缺失导致 template 环未解析")
  })

  it("briefId 指向不存在的 brief → 环 2 断 + 环 3 文案『brief 缺失导致 template 环未解析』", async () => {
    mockFullChain({ brief: null })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    expect(linkOf(snapshot, "script→brief")).toMatchObject({
      from: "s-1",
      to: "b-1",
      resolved: false,
      detail: "briefId 指向的 CreativeBrief 不存在",
    })
    expect(snapshot.creativeAngle).toBeNull()
    expect(snapshot.hook).toBeNull()
    expect(linkOf(snapshot, "brief→template").detail).toBe("brief 缺失导致 template 环未解析")
    expect(creativeTemplate.findFirst).not.toHaveBeenCalled()
  })

  it("brief 未关联模板 → 环 3 文案『CreativeBrief 未关联模板』，creativeTemplate 不查询", async () => {
    mockFullChain({ brief: { ...BRIEF, templateId: null, templateVersion: null } })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    expect(linkOf(snapshot, "brief→template")).toMatchObject({
      from: "b-1",
      to: null,
      resolved: false,
      detail: "CreativeBrief 未关联模板",
    })
    expect(snapshot.templateId).toBeNull()
    expect(snapshot.templateVersion).toBeNull()
    expect(snapshot.creativeAngle).toBe("痛点开场")
    expect(creativeTemplate.findFirst).not.toHaveBeenCalled()
  })

  it("templateId 指向不存在的模板 → 环 3 断，brief.templateVersion 仍保留", async () => {
    mockFullChain({ template: null })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    expect(linkOf(snapshot, "brief→template")).toMatchObject({
      from: "b-1",
      to: "tpl-1",
      resolved: false,
      detail: "templateId 指向的 CreativeTemplate 不存在",
    })
    expect(snapshot.templateVersion).toBe(3)
    expect(isAttributionChainComplete(snapshot)).toBe(false)
  })

  it("素材部分缺失 → 环 4 断 + detail『素材缺失：a-gone』，缺失素材 version=null", async () => {
    mockFullChain({
      assets: [ASSET_ROWS[0], ASSET_ROWS[1]],
    })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    expect(snapshot.assets).toEqual([
      { assetId: "a-cover", role: "cover", version: 1 },
      { assetId: "a-1", role: "content", version: 2 },
      { assetId: "a-2", role: "content", version: null },
    ])
    expect(linkOf(snapshot, "task→assets")).toMatchObject({
      from: "t-1",
      to: "a-cover,a-1,a-2",
      resolved: false,
      detail: "素材缺失：a-2",
    })
    expect(isAttributionChainComplete(snapshot)).toBe(false)
  })

  it("contentAssetIds 非法元素剔除（readStringArray 容错）→ 仅合法 id 进查询", async () => {
    mockFullChain({
      task: { ...TASK_FULL, coverAssetId: null, contentAssetIds: [42, "a-1", "", null] },
      assets: [{ id: "a-1", workspaceId: WS, version: 2 }],
    })

    const snapshot = await resolveAttributionForPublishTask(WS, "t-1")

    expect(asset.findMany).toHaveBeenCalledWith({ where: { id: { in: ["a-1"] }, workspaceId: WS } })
    expect(snapshot.assets).toEqual([{ assetId: "a-1", role: "content", version: 2 }])
    expect(linkOf(snapshot, "task→assets")).toMatchObject({
      to: "a-1",
      resolved: true,
      detail: "全部 1 个素材已解析（含版本）",
    })
  })
})

describe("isAttributionChainComplete · 四环完整性断言", () => {
  it("四环全 resolved → true", () => {
    expect(isAttributionChainComplete(fullSnapshot())).toBe(true)
  })

  it.each(["publish-task→script", "script→brief", "brief→template", "task→assets"] as const)(
    "缺 %s 环 → false",
    (missing) => {
      const snapshot = fullSnapshot({
        links: fullSnapshot().links.map((row) => (row.link === missing ? { ...row, resolved: false } : row)),
      })
      expect(isAttributionChainComplete(snapshot)).toBe(false)
    },
  )
})

describe("readAttributionDimension · 六维取值", () => {
  it("ATTRIBUTION_DIMENSIONS 顺序锚点（experiment 维度轮转依赖此顺序）", () => {
    expect(ATTRIBUTION_DIMENSIONS).toEqual([
      "template",
      "creativeAngle",
      "hook",
      "channel",
      "locale",
      "assetVersion",
    ])
  })

  it("template → `${templateId}@v${version}`；version 缺失 → `@v?`；templateId 缺失 → null", () => {
    expect(readAttributionDimension(fullSnapshot(), "template")).toBe("tpl-1@v3")
    expect(readAttributionDimension(fullSnapshot({ templateVersion: null }), "template")).toBe("tpl-1@v?")
    expect(readAttributionDimension(fullSnapshot({ templateId: null }), "template")).toBeNull()
  })

  it("creativeAngle / hook / channel / locale 直读", () => {
    const snapshot = fullSnapshot()
    expect(readAttributionDimension(snapshot, "creativeAngle")).toBe("痛点开场")
    expect(readAttributionDimension(snapshot, "hook")).toBe("问句")
    expect(readAttributionDimension(snapshot, "channel")).toBe("tiktok")
    expect(readAttributionDimension(snapshot, "locale")).toBe("zh-CN")
  })

  it("assetVersion → 首个 content 素材 `${assetId}@v${version}`；version 缺失 → `@v?`；无 content → null", () => {
    expect(readAttributionDimension(fullSnapshot(), "assetVersion")).toBe("a-1@v2")
    expect(readAttributionDimension(fullSnapshot({ assets: [{ assetId: "a-9", role: "content", version: null }] }), "assetVersion")).toBe(
      "a-9@v?",
    )
    expect(readAttributionDimension(fullSnapshot({ assets: [{ assetId: "a-cover", role: "cover", version: 1 }] }), "assetVersion")).toBeNull()
    expect(readAttributionDimension(fullSnapshot({ assets: [] }), "assetVersion")).toBeNull()
  })
})

describe("readFrozenAttributionDimension / isFrozenAttributionChainComplete · 冻结 Json 容错", () => {
  it("完整快照对象 → 维度正常读取（experiment 圈选与 analytics 共用单一事实源）", () => {
    const frozen = fullSnapshot()
    expect(readFrozenAttributionDimension(frozen, "template")).toBe("tpl-1@v3")
    expect(readFrozenAttributionDimension(frozen, "channel")).toBe("tiktok")
    expect(readFrozenAttributionDimension(frozen, "assetVersion")).toBe("a-1@v2")
  })

  it.each([null, undefined, "snapshot", 42])("非对象输入 %s → null", (input) => {
    expect(readFrozenAttributionDimension(input, "template")).toBeNull()
    expect(readFrozenAttributionDimension(input, "channel")).toBeNull()
    expect(isFrozenAttributionChainComplete(input)).toBe(false)
  })

  it("空对象缺字段 → template null（缺字段容错不抛错）", () => {
    expect(readFrozenAttributionDimension({}, "template")).toBeNull()
    expect(isFrozenAttributionChainComplete({})).toBe(false)
  })

  it("chainComplete 严格 === true 才完整（字符串/缺字段一律 false）", () => {
    expect(isFrozenAttributionChainComplete({ chainComplete: true })).toBe(true)
    expect(isFrozenAttributionChainComplete({ chainComplete: false })).toBe(false)
    expect(isFrozenAttributionChainComplete({ chainComplete: "true" })).toBe(false)
    expect(isFrozenAttributionChainComplete({ chainComplete: 1 })).toBe(false)
  })
})
