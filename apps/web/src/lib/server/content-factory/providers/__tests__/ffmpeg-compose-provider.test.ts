// @vitest-environment node
/**
 * ffmpeg 本地合成供应商单测（P9-2 单测先行）
 *
 * stub spawn（vi.mock node:child_process）驱动真实 generate 编排逻辑，覆盖：
 * - 契约：compose 专属 + 默认模型 ffmpeg-concat-v1
 * - estimateCost：0 元（本地进程合成，无上游计费）
 * - components 前置校验（缺失/空数组/项缺 fileUrl/kind 非 video → PROVIDER_INPUT_INVALID 400，
 *   且不触发任何 spawn/fetch——不发请求不起进程）
 * - ffmpeg 探测：spawn -version exit 0 → 通过；error/ENOENT →
 *   PROVIDER_DEPENDENCY_MISSING 503；GENERATION_FFMPEG_PATH 覆盖二进制路径
 * - 组件拉取：fileUrl 以 / 开头 → 读本地 public/<fileUrl>；http(s) → fetch 下载；
 *   拉取失败 → PROVIDER_UPSTREAM_FAILED 502
 * - 合成：临时目录 concat list → ffmpeg -f concat -safe 0 -c:v libx264 -c:a aac
 *   -movflags +faststart → 读产物 → video/mp4 Buffer
 * - ffmpeg exit 非 0 → PROVIDER_UPSTREAM_FAILED 502（含 stderr 摘要）
 * - 不支持 jobType → PROVIDER_UNSUPPORTED_JOB_TYPE 400
 *
 * 真 ffmpeg 行为（真实容器封装/H.264 编码）由 P9-2 真实验证矩阵端到端覆盖。
 */
import { mkdir, rm, writeFile } from "node:fs/promises"
import { EventEmitter } from "node:events"
import { existsSync } from "node:fs"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { AppException } from "@/lib/server/exceptions"

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))
vi.mock("node:child_process", () => ({ spawn: spawnMock }))

import {
  FFMPEG_COMPOSE_DEFAULT_MODEL,
  FFMPEG_COMPOSE_PROVIDER_ID,
  FFMPEG_COMPOSE_FFMPEG_PATH_ENV,
  ffmpegComposeProvider,
} from "../ffmpeg-compose-provider"
import type { GenerationProviderInput } from "../../generation-provider"

/** 最小合法 MP4 头：box size 24 + "ftyp" + "mp42" */
const MP4_BYTES = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d,
])

const TEST_DIR = "__p92-compose-test__"
const TEST_DIR_ABS = join(process.cwd(), "public", "uploads", TEST_DIR)

type FakeChild = EventEmitter & {
  stdout: EventEmitter
  stderr: EventEmitter
}

function makeFakeChild(): FakeChild {
  const cp = new EventEmitter() as FakeChild
  cp.stdout = new EventEmitter()
  cp.stderr = new EventEmitter()
  return cp
}

/** ffmpeg 完全不可用：spawn 触发 error（ENOENT 等价行为） */
function stubFfmpegMissing(): void {
  spawnMock.mockImplementation(() => {
    const cp = makeFakeChild()
    const err = new Error("spawn ffmpeg ENOENT") as NodeJS.ErrnoException
    err.code = "ENOENT"
    process.nextTick(() => cp.emit("error", err))
    return cp
  })
}

/** 合成场景：probe exit 0；concat 调用把假 MP4 写到 args 尾部产物路径 → exit 0 */
function stubComposeSuccess(exitCode = 0, stderrText = ""): void {
  spawnMock.mockImplementation((_file: unknown, args: string[]) => {
    const cp = makeFakeChild()
    const argv = (args ?? []) as string[]
    const isProbe = argv.includes("-version")
    process.nextTick(() => {
      if (isProbe) {
        cp.stdout.emit("data", Buffer.from("ffmpeg version 9.0.1-full_build-www.gyan.dev\n"))
        cp.emit("close", 0, null)
        return
      }
      const outPath = argv[argv.length - 1] ?? ""
      void writeFile(outPath, MP4_BYTES)
        .catch(() => undefined)
        .then(() => {
          if (stderrText) cp.stderr.emit("data", Buffer.from(stderrText))
          cp.emit("close", exitCode, null)
        })
    })
    return cp
  })
}

function makeInput(overrides: Partial<GenerationProviderInput> = {}): GenerationProviderInput {
  return {
    jobId: "job-test-compose-1",
    workspaceId: "ws-test-1",
    jobType: "compose",
    prompt: "成片合成：15 秒产品主图",
    negativePrompt: "",
    inputSnapshot: {
      components: [{ fileUrl: `/uploads/${TEST_DIR}/seg-1.mp4`, kind: "video" }],
    },
    idempotencyKey: "idem-test-compose-1",
    ...overrides,
  }
}

async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
    return null
  } catch (error) {
    return error
  }
}

describe("ffmpeg-compose provider（P9-2）", () => {
  beforeEach(() => {
    spawnMock.mockReset()
    delete process.env.GENERATION_FFMPEG_PATH
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete process.env.GENERATION_FFMPEG_PATH
    if (existsSync(TEST_DIR_ABS)) {
      await rm(TEST_DIR_ABS, { recursive: true, force: true })
    }
  })

  it("契约：compose 专属 + 默认模型 ffmpeg-concat-v1 + ffmpeg 路径 env 名", () => {
    expect(ffmpegComposeProvider.name).toBe(FFMPEG_COMPOSE_PROVIDER_ID)
    expect(ffmpegComposeProvider.name).toBe("ffmpeg-compose")
    expect(ffmpegComposeProvider.providerVersion).toBe("1")
    expect(ffmpegComposeProvider.supportedJobTypes).toEqual(["compose"])
    expect(ffmpegComposeProvider.defaultModels).toEqual({
      compose: FFMPEG_COMPOSE_DEFAULT_MODEL,
    })
    expect(FFMPEG_COMPOSE_DEFAULT_MODEL).toBe("ffmpeg-concat-v1")
    expect(FFMPEG_COMPOSE_FFMPEG_PATH_ENV).toBe("GENERATION_FFMPEG_PATH")
  })

  it("estimateCost：0 元（本地进程合成，无上游计费）", () => {
    expect(ffmpegComposeProvider.estimateCost(makeInput())).toBe(0)
    expect(ffmpegComposeProvider.estimateCost(makeInput({ prompt: "x" }))).toBe(0)
  })

  it("components 前置校验：缺失/空数组/项缺 fileUrl/kind 非 video → PROVIDER_INPUT_INVALID 400 且零 spawn 零 fetch", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const cases: unknown[] = [
      undefined,
      [],
      [{ kind: "video" }],
      [{ fileUrl: "/uploads/x.mp4", kind: "image" }],
    ]
    for (const components of cases) {
      const error = (await errorOf(() =>
        ffmpegComposeProvider.generate(
          makeInput({
            inputSnapshot: { components } as GenerationProviderInput["inputSnapshot"],
          }),
        ),
      )) as AppException
      expect(error).toBeInstanceOf(AppException)
      expect(error.errorCode).toBe("PROVIDER_INPUT_INVALID")
      expect(error.httpStatus).toBe(400)
    }
    expect(spawnMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("ffmpeg 缺失（spawn error）→ PROVIDER_DEPENDENCY_MISSING 503", async () => {
    stubFfmpegMissing()
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = (await errorOf(() =>
      ffmpegComposeProvider.generate(makeInput()),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_DEPENDENCY_MISSING")
    expect(error.httpStatus).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("generate 成功：本地组件 → concat（libx264/aac/faststart）→ video/mp4 Buffer + ftyp", async () => {
    stubComposeSuccess()
    await mkdir(TEST_DIR_ABS, { recursive: true })
    await writeFile(join(TEST_DIR_ABS, "seg-1.mp4"), MP4_BYTES)
    await writeFile(join(TEST_DIR_ABS, "seg-2.mp4"), MP4_BYTES)

    const output = await ffmpegComposeProvider.generate(
      makeInput({
        inputSnapshot: {
          components: [
            { fileUrl: `/uploads/${TEST_DIR}/seg-1.mp4`, kind: "video" },
            { fileUrl: `/uploads/${TEST_DIR}/seg-2.mp4` },
          ],
        } as GenerationProviderInput["inputSnapshot"],
      }),
    )

    expect(spawnMock).toHaveBeenCalledTimes(2)
    const [probeFile, probeArgs] = spawnMock.mock.calls[0] as [string, string[]]
    expect(probeFile).toBe("ffmpeg")
    expect(probeArgs).toEqual(["-version"])

    const [composeFile, composeArgs] = spawnMock.mock.calls[1] as [string, string[]]
    expect(composeFile).toBe("ffmpeg")
    expect(composeArgs).toContain("-f")
    expect(composeArgs).toContain("concat")
    expect(composeArgs).toContain("-safe")
    expect(composeArgs).toContain("0")
    expect(composeArgs).toContain("-c:v")
    expect(composeArgs).toContain("libx264")
    expect(composeArgs).toContain("-c:a")
    expect(composeArgs).toContain("aac")
    expect(composeArgs).toContain("-movflags")
    expect(composeArgs).toContain("+faststart")
    const outPath = composeArgs[composeArgs.length - 1] ?? ""
    expect(outPath.endsWith(".mp4")).toBe(true)
    const listArgIndex = composeArgs.indexOf("-i")
    expect(typeof composeArgs[listArgIndex + 1]).toBe("string")

    expect(output.buffer.equals(MP4_BYTES)).toBe(true)
    expect(output.contentType).toBe("video/mp4")
    expect(output.fileExtension).toBe("mp4")
  })

  it("GENERATION_FFMPEG_PATH 覆盖二进制路径（probe 与合成同路径）", async () => {
    process.env.GENERATION_FFMPEG_PATH = "D:/ffmpeg/bin/ffmpeg.exe"
    stubComposeSuccess()
    await mkdir(TEST_DIR_ABS, { recursive: true })
    await writeFile(join(TEST_DIR_ABS, "seg-1.mp4"), MP4_BYTES)

    await ffmpegComposeProvider.generate(makeInput())

    expect(spawnMock.mock.calls[0]?.[0]).toBe("D:/ffmpeg/bin/ffmpeg.exe")
    expect(spawnMock.mock.calls[1]?.[0]).toBe("D:/ffmpeg/bin/ffmpeg.exe")
  })

  it("http(s) 组件 → fetch 下载字节后合成", async () => {
    stubComposeSuccess()
    const fetchMock = vi.fn(async () => new Response(MP4_BYTES, { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const output = await ffmpegComposeProvider.generate(
      makeInput({
        inputSnapshot: {
          components: [{ fileUrl: "https://cdn.example.com/remote-seg.mp4", kind: "video" }],
        } as GenerationProviderInput["inputSnapshot"],
      }),
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String((fetchMock.mock.calls[0]?.[0] as URL | RequestInfo | string) ?? "")).toBe(
      "https://cdn.example.com/remote-seg.mp4",
    )
    expect(output.buffer.equals(MP4_BYTES)).toBe(true)
  })

  it("组件拉取失败（本地文件不存在）→ PROVIDER_UPSTREAM_FAILED 502", async () => {
    stubComposeSuccess()

    const error = (await errorOf(() =>
      ffmpegComposeProvider.generate(
        makeInput({
          inputSnapshot: {
            components: [{ fileUrl: `/uploads/${TEST_DIR}/missing.mp4`, kind: "video" }],
          } as GenerationProviderInput["inputSnapshot"],
        }),
      ),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
  })

  it("ffmpeg 合成 exit 非 0 → PROVIDER_UPSTREAM_FAILED 502（含 stderr 摘要）", async () => {
    stubComposeSuccess(1, "Invalid data found when processing input")
    await mkdir(TEST_DIR_ABS, { recursive: true })
    await writeFile(join(TEST_DIR_ABS, "seg-1.mp4"), MP4_BYTES)

    const error = (await errorOf(() =>
      ffmpegComposeProvider.generate(makeInput()),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UPSTREAM_FAILED")
    expect(error.httpStatus).toBe(502)
    expect(error.message).toContain("Invalid data")
  })

  it("不支持 jobType=video → PROVIDER_UNSUPPORTED_JOB_TYPE 400（零 spawn 零 fetch）", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    const error = (await errorOf(() =>
      ffmpegComposeProvider.generate(makeInput({ jobType: "video" })),
    )) as AppException

    expect(error).toBeInstanceOf(AppException)
    expect(error.errorCode).toBe("PROVIDER_UNSUPPORTED_JOB_TYPE")
    expect(error.httpStatus).toBe(400)
    expect(spawnMock).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
