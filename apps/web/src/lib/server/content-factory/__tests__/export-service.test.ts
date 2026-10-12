// @vitest-environment node
/**
 * export-service 单测（M4 / Prompt 6 · 发布包真产物）
 *
 * 覆盖：
 * - resolveStorageKey / sanitizeZipName / buildSrtFromCaptions（导出辅助，经模块内部间接覆盖 + 主流程覆盖）
 * - getExportPackage / listExportPackages（查询 + 404）
 * - createExportPackage：
 *   - 审批 fail-closed（未 approved → 400 PUBLISH_NOT_APPROVED，零落盘零落库）
 *   - 素材齐备门禁（无素材 → 400 EXPORT_NO_ASSETS）
 *   - 素材缺失 fileUrl → 400 EXPORT_SOURCE_MISSING；storage.get 失败 → 400 EXPORT_SOURCE_UNREADABLE
 *   - 主流程：zip 真实打包（archiver ZipArchive 真实实例化）+ manifest 快照断言 + 落库 + PublishTask 冗余列同步 + 审计
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AppException } from "@/lib/server/exceptions"

const mockGetAsset = vi.fn()
vi.mock("../asset-service", () => ({
  getAsset: (...args: unknown[]) => mockGetAsset(...args),
}))

const mockGetPublishTask = vi.fn()
const mockAssertPublishApprovalApproved = vi.fn()
vi.mock("../publish-service", () => ({
  getPublishTask: (...args: unknown[]) => mockGetPublishTask(...args),
  assertPublishApprovalApproved: (...args: unknown[]) => mockAssertPublishApprovalApproved(...args),
}))

const mockRecordAudit = vi.fn()
vi.mock("../audit", () => ({
  recordContentFactoryAudit: (...args: unknown[]) => mockRecordAudit(...args),
}))

vi.mock("@/generated/prisma-v3/client", () => ({
  Prisma: { JsonNull: { __prismaJsonNull: "JsonNull" } },
}))

const prismaMock = vi.hoisted(() => ({
  exportPackage: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
  },
  publishTask: {
    update: vi.fn(),
  },
  videoScript: {
    findFirst: vi.fn(),
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }))

const mockStorageGet = vi.fn()
const mockStoragePut = vi.fn()
vi.mock("@/lib/server/growth/media-storage", () => ({
  getMediaStorage: () => ({
    provider: "local",
    put: (...args: unknown[]) => mockStoragePut(...args),
    get: (...args: unknown[]) => mockStorageGet(...args),
  }),
}))

import {
  createExportPackage,
  getExportPackage,
  listExportPackages,
  type ExportManifest,
} from "../export-service"

const WORKSPACE = "ws-1"
const ACTOR = "user-admin"
const TASK_ID = "pt-1"

function buildTask(overrides: Record<string, unknown> = {}) {
  return {
    id: TASK_ID,
    workspaceId: WORKSPACE,
    channel: "mock",
    locale: "zh-CN",
    title: "测试发布任务",
    caption: "这是发布说明 #示例",
    hashtags: ["#健身", "#增肌"],
    contentAssetIds: ["asset-video", "asset-poster"],
    coverAssetId: "asset-cover",
    scriptId: "script-1",
    approvalCheckpointId: "acp-publish-pt-1-r0",
    status: "READY",
    ...overrides,
  }
}

function buildAsset(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workspaceId: WORKSPACE,
    fileName: `${id}-封面图.png`,
    fileUrl: `/uploads/assets/${id}.png`,
    ...overrides,
  }
}

function mockAssetBuffers() {
  mockGetAsset.mockImplementation((_ws: string, id: string) => {
    if (!buildAsset(id).fileUrl) {
      return Promise.resolve(buildAsset(id))
    }
    return Promise.resolve(buildAsset(id))
  })
  mockStorageGet.mockImplementation((key: string) => Promise.resolve(Buffer.from(`raw:${key}`)))
}

beforeEach(() => {
  vi.clearAllMocks()
  mockGetPublishTask.mockResolvedValue(buildTask())
  mockAssertPublishApprovalApproved.mockResolvedValue(undefined)
  mockAssetBuffers()
  mockStoragePut.mockResolvedValue({
    url: `/uploads/export-packages/pkg-1.zip`,
    provider: "local",
  })
  prismaMock.exportPackage.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve({ id: data.id, ...data }),
  )
  prismaMock.publishTask.update.mockResolvedValue({})
})

describe("getExportPackage", () => {
  it("命中返回行", async () => {
    const row = { id: "pkg-1" }
    prismaMock.exportPackage.findFirst.mockResolvedValue(row)
    await expect(getExportPackage(WORKSPACE, "pkg-1")).resolves.toBe(row)
    expect(prismaMock.exportPackage.findFirst).toHaveBeenCalledWith({
      where: { id: "pkg-1", workspaceId: WORKSPACE },
    })
  })

  it("不存在抛 404", async () => {
    prismaMock.exportPackage.findFirst.mockResolvedValue(null)
    await expect(getExportPackage(WORKSPACE, "nope")).rejects.toMatchObject({
      errorCode: "EXPORT_PACKAGE_NOT_FOUND",
      httpStatus: 404,
    })
  })
})

describe("listExportPackages", () => {
  it("带 publishTaskId 过滤", async () => {
    prismaMock.exportPackage.findMany.mockResolvedValue([])
    await listExportPackages(WORKSPACE, { publishTaskId: TASK_ID })
    expect(prismaMock.exportPackage.findMany).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE, publishTaskId: TASK_ID },
      orderBy: { createdAt: "desc" },
    })
  })

  it("无过滤仅按 workspace", async () => {
    prismaMock.exportPackage.findMany.mockResolvedValue([])
    await listExportPackages(WORKSPACE)
    expect(prismaMock.exportPackage.findMany).toHaveBeenCalledWith({
      where: { workspaceId: WORKSPACE },
      orderBy: { createdAt: "desc" },
    })
  })
})

describe("createExportPackage · fail-closed 门禁", () => {
  it("未获批准 → 400 PUBLISH_NOT_APPROVED，零落盘零落库", async () => {
    mockAssertPublishApprovalApproved.mockRejectedValue(
      new AppException("PUBLISH_NOT_APPROVED", "禁止导出", 400),
    )
    await expect(createExportPackage(WORKSPACE, TASK_ID, ACTOR)).rejects.toMatchObject({
      errorCode: "PUBLISH_NOT_APPROVED",
      httpStatus: 400,
    })
    expect(mockStorageGet).not.toHaveBeenCalled()
    expect(mockStoragePut).not.toHaveBeenCalled()
    expect(prismaMock.exportPackage.create).not.toHaveBeenCalled()
  })

  it("未引用任何素材 → 400 EXPORT_NO_ASSETS", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ contentAssetIds: [], coverAssetId: null }))
    await expect(createExportPackage(WORKSPACE, TASK_ID, ACTOR)).rejects.toMatchObject({
      errorCode: "EXPORT_NO_ASSETS",
      httpStatus: 400,
    })
    expect(mockStoragePut).not.toHaveBeenCalled()
  })

  it("内容素材缺失 fileUrl → 400 EXPORT_SOURCE_MISSING", async () => {
    mockGetAsset.mockImplementation((_ws: string, id: string) =>
      Promise.resolve(buildAsset(id, { fileUrl: null })),
    )
    await expect(createExportPackage(WORKSPACE, TASK_ID, ACTOR)).rejects.toMatchObject({
      errorCode: "EXPORT_SOURCE_MISSING",
      httpStatus: 400,
    })
    expect(prismaMock.exportPackage.create).not.toHaveBeenCalled()
  })

  it("storage 读取失败 → 400 EXPORT_SOURCE_UNREADABLE", async () => {
    mockStorageGet.mockRejectedValue(new Error("disk io error"))
    await expect(createExportPackage(WORKSPACE, TASK_ID, ACTOR)).rejects.toMatchObject({
      errorCode: "EXPORT_SOURCE_UNREADABLE",
      httpStatus: 400,
      message: expect.stringContaining("disk io error"),
    })
    expect(prismaMock.exportPackage.create).not.toHaveBeenCalled()
  })
})

describe("createExportPackage · 主流程", () => {
  it("打包真产物 zip：manifest 快照 + 落库 + PublishTask 冗余列同步 + 审计", async () => {
    prismaMock.videoScript.findFirst.mockResolvedValue({
      captions: ["第一句台词", "第二句台词", "第三句台词"],
    })

    const pkg = await createExportPackage(WORKSPACE, TASK_ID, ACTOR)

    // 三个内容/封面素材均读取
    expect(mockGetAsset).toHaveBeenCalledTimes(3)
    expect(mockStorageGet).toHaveBeenCalledTimes(3)

    // 落库：bundleKey / bundleUrl / manifest / sizeBytes / status READY
    expect(prismaMock.exportPackage.create).toHaveBeenCalledTimes(1)
    const createArg = prismaMock.exportPackage.create.mock.calls[0][0] as {
      data: {
        workspaceId: string
        publishTaskId: string
        bundleKey: string
        bundleUrl: string
        manifest: ExportManifest
        sizeBytes: number
        status: string
        createdBy: string
      }
    }
    expect(createArg.data.workspaceId).toBe(WORKSPACE)
    expect(createArg.data.publishTaskId).toBe(TASK_ID)
    expect(createArg.data.bundleKey).toMatch(/^export-packages\/[\w-]+\.zip$/)
    // bundleUrl 为权限化下载端点，与 bundleKey 的 packageId 一致（不取 storage.put().url）
    const packageId = createArg.data.bundleKey.match(/^export-packages\/([\w-]+)\.zip$/)?.[1]
    expect(packageId).toBeTruthy()
    expect(createArg.data.bundleUrl).toBe(`/api/growth/export-packages/${packageId}/download`)
    expect(createArg.data.status).toBe("READY")
    expect(createArg.data.createdBy).toBe(ACTOR)
    expect(createArg.data.sizeBytes).toBeGreaterThan(0)

    // manifest 不可变快照：字段齐全 + files 数组覆盖四类目录
    const manifest = createArg.data.manifest
    expect(manifest.publishTaskId).toBe(TASK_ID)
    expect(manifest.channel).toBe("mock")
    expect(manifest.locale).toBe("zh-CN")
    expect(manifest.scriptId).toBe("script-1")
    expect(typeof manifest.generatedAt).toBe("string")
    const paths = manifest.files.map((f) => f.path)
    expect(paths).toContain("assets/01-asset-video-封面图.png")
    expect(paths).toContain("assets/02-asset-poster-封面图.png")
    expect(paths).toContain("cover/asset-cover-封面图.png")
    expect(paths).toContain("subtitles/captions.srt")
    expect(paths).toContain("metadata/title.txt")
    expect(paths).toContain("metadata/hashtags.txt")
    expect(paths).toContain("metadata/caption.md")
    expect(paths).toContain("manifest.json")
    // 素材文件带 sourceAssetId，元数据文件不带
    const videoFile = manifest.files.find((f) => f.path === "assets/01-asset-video-封面图.png")
    expect(videoFile?.sourceAssetId).toBe("asset-video")
    const titleFile = manifest.files.find((f) => f.path === "metadata/title.txt")
    expect(titleFile?.sourceAssetId).toBeUndefined()
    // 每个 manifest.files 的 size 与实际 buffer 一致（storage.get 返回 raw:<key>）
    expect(videoFile?.size).toBe(Buffer.byteLength(`raw:assets/asset-video.png`))

    // PublishTask 冗余展示列同步
    expect(prismaMock.publishTask.update).toHaveBeenCalledWith({
      where: { id: TASK_ID },
      data: { exportPackageUrl: createArg.data.bundleUrl, updatedBy: ACTOR },
    })

    // 审计 GROWTH_EXPORT_PACKAGE_CREATE
    expect(mockRecordAudit).toHaveBeenCalledTimes(1)
    expect(mockRecordAudit.mock.calls[0][0]).toMatchObject({
      workspaceId: WORKSPACE,
      actorId: ACTOR,
      entityType: "export",
      entityId: pkg.id,
      riskLevel: "medium",
      keyInput: expect.objectContaining({ publishTaskId: TASK_ID, fileCount: paths.length }),
    })

    // 落盘 buffer 以 zip 魔数开头（PK）
    const putArg = mockStoragePut.mock.calls[0] as [string, Buffer, string]
    expect(putArg[0]).toBe(createArg.data.bundleKey)
    expect(putArg[1].subarray(0, 2).toString()).toBe("PK")
    expect(putArg[2]).toBe("application/zip")
  })

  it("无脚本或空字幕 → 不产字幕文件但流程照常", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ scriptId: null }))
    const pkg = await createExportPackage(WORKSPACE, TASK_ID, ACTOR)
    expect(pkg.id).toBeDefined()
    const manifest = (prismaMock.exportPackage.create.mock.calls[0][0] as { data: { manifest: ExportManifest } }).data.manifest
    expect(manifest.scriptId).toBeNull()
    expect(manifest.files.map((f) => f.path)).not.toContain("subtitles/captions.srt")
  })

  it("无标签 → 不产 hashtags.txt（标题与发布说明恒有）", async () => {
    mockGetPublishTask.mockResolvedValue(buildTask({ hashtags: [], scriptId: null, coverAssetId: null, contentAssetIds: ["asset-video"] }))
    await createExportPackage(WORKSPACE, TASK_ID, ACTOR)
    const paths = (prismaMock.exportPackage.create.mock.calls[0][0] as { data: { manifest: ExportManifest } }).data.manifest.files.map((f) => f.path)
    expect(paths).toContain("metadata/title.txt")
    expect(paths).toContain("metadata/caption.md")
    expect(paths).not.toContain("metadata/hashtags.txt")
  })
})
