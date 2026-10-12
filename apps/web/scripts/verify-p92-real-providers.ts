/**
 * P9-2 真实供应商验证脚本（GenerationProvider 真实化：视频 / 字幕 / 合成）
 *
 * 验证矩阵（2 成功 + 1 合成全链路 + 免费 fail-fast / 路由冒烟）：
 * - 路由冒烟（无网络）：VIDEO/SUBTITLE/COMPOSE env 开关命中三供应商 / 未知 id fail-fast / jobType 不支持 fail-fast / 缺省回滚 mock
 * - 凭据缺失 fail-fast（无网络）：cogvideox / smart-caption → PROVIDER_CREDENTIALS_MISSING 503（零网络请求）
 * - compose 输入校验（零 spawn 零 fetch）：空组件 / kind 非法 → PROVIDER_INPUT_INVALID 400
 * - 成功 1：GLM-4-Flash 智能断句（durationSec=12 透传）→ VTT 落盘 + 脚本内独立 VTT 解析（时间轴单调 + 末条 end=12s 精确收口）
 * - 成功 2：cogvideox-3 真实出片（缺省 5 秒 speed 档，1 元/次，长轮询最长 480 秒）→ mp4 落盘 + ffprobe 时长复核
 * - 成功 3：ffmpeg concat 双段合成（组件=成功 2 产物双份，本地 public 组件链路）→ mp4 落盘 + ffprobe 时长 ≈10s 复核
 *
 * 凭据：apps/web/.env.local（ZHIPU_API_KEY 与 llm-provider 单源复用）
 * ffmpeg：不在 PATH 时设 GENERATION_FFMPEG_PATH 指向可执行文件（winget 安装示例见根 .env.example）
 * 产物：artifacts/verification/p92-real-providers/（.gitignore，可直接复核）
 */
import { spawn } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import dotenv from "dotenv"

import {
  DETERMINISTIC_MOCK_PROVIDER_ID,
  resolveProviderForJobType,
  type GenerationProviderInput,
} from "@/lib/server/content-factory/generation-provider"
import {
  FFMPEG_COMPOSE_PROVIDER_ID,
  ffmpegComposeProvider,
} from "@/lib/server/content-factory/providers/ffmpeg-compose-provider"
import {
  zhipuCogVideoXProvider,
  ZHIPU_COGVIDEOX_PROVIDER_ID,
} from "@/lib/server/content-factory/providers/zhipu-cogvideox-provider"
import {
  zhipuSmartCaptionProvider,
  ZHIPU_SMART_CAPTION_PROVIDER_ID,
} from "@/lib/server/content-factory/providers/zhipu-smart-caption-provider"
import { AppException } from "@/lib/server/exceptions"

// 不依赖 process.cwd()：从脚本文件位置反推路径（对齐 verify-p91 惯例）。
const __dirname = dirname(fileURLToPath(import.meta.url))
const ARTIFACTS_DIR = resolve(
  __dirname,
  "..",
  "..",
  "..",
  "artifacts",
  "verification",
  "p92-real-providers",
)

dotenv.config({ path: resolve(__dirname, "../.env.local") })
dotenv.config({ path: resolve(__dirname, "../.env") })

const FFMPEG_PATH = process.env.GENERATION_FFMPEG_PATH?.trim() || "ffmpeg"

interface RunResult {
  code: number
  stdout: string
  stderr: string
}

function runCommand(file: string, args: string[]): Promise<RunResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(file, args)
    let stdout = ""
    let stderr = ""
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on("error", (error: Error) => {
      rejectPromise(error)
    })
    child.on("close", (code: number | null) => {
      resolvePromise({ code: code ?? -1, stdout, stderr })
    })
  })
}

/** ffprobe 独立复核产物时长（绕开 provider 代码，与 P9-1 文件头复核同一证据层级） */
async function probeDurationSeconds(filePath: string): Promise<number> {
  const ffprobePath = FFMPEG_PATH.toLowerCase().endsWith(".exe")
    ? join(dirname(FFMPEG_PATH), "ffprobe.exe")
    : "ffprobe"
  const result = await runCommand(ffprobePath, [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    filePath,
  ])
  if (result.code !== 0) {
    throw new Error(`ffprobe 失败：${result.stderr.slice(0, 300)}`)
  }
  const duration = Number.parseFloat(result.stdout.trim())
  if (!Number.isFinite(duration)) {
    throw new Error(`ffprobe 输出无法解析：${result.stdout.slice(0, 100)}`)
  }
  return duration
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`[FAIL] ${msg}`)
    process.exit(1)
  } else {
    console.log(`[OK]   ${msg}`)
  }
}

function buildInput(
  partial: Pick<GenerationProviderInput, "jobType" | "prompt" | "inputSnapshot">,
): GenerationProviderInput {
  return {
    jobId: "verify-p92-real",
    workspaceId: "verify-p92-real",
    idempotencyKey: `verify-p92-real:${partial.jobType}`,
    negativePrompt: "",
    ...partial,
  }
}

interface VttCue {
  startMs: number
  endMs: number
}

function parseVttTimestamp(text: string): number | null {
  const match = /^(\d{2}):(\d{2}):(\d{2})\.(\d{3})$/.exec(text)
  if (!match) return null
  return (
    Number(match[1]) * 3_600_000 + Number(match[2]) * 60_000 + Number(match[3]) * 1_000 + Number(match[4])
  )
}

/** 独立 VTT 解析（不复用 provider 内部函数）：时间轴行 → cue 序列 */
function parseVttCues(vtt: string): VttCue[] {
  const blocks = vtt
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.length > 0 && !block.startsWith("WEBVTT"))
  return blocks.flatMap((block) => {
    const timingLine = block.split("\n").find((line) => line.includes("-->"))
    if (!timingLine) return []
    const [rawStart, rawEnd] = timingLine.split("-->").map((part) => part.trim())
    const startMs = parseVttTimestamp(rawStart)
    const endMs = parseVttTimestamp(rawEnd)
    if (startMs === null || endMs === null) return []
    return [{ startMs, endMs }]
  })
}

async function main(): Promise<void> {
  mkdirSync(ARTIFACTS_DIR, { recursive: true })

  // ── 0. 预检：凭据 + ffmpeg 可执行 ────────────────────────────────────
  assert(!!process.env.ZHIPU_API_KEY?.trim(), "ZHIPU_API_KEY 已配置（apps/web/.env.local）")
  const ffmpegProbe = await runCommand(FFMPEG_PATH, ["-version"])
  assert(
    ffmpegProbe.code === 0,
    `ffmpeg 可执行（GENERATION_FFMPEG_PATH=${FFMPEG_PATH || "PATH 缺省"}）`,
  )

  // ── 1. 路由冒烟（无网络，零成本）────────────────────────────────────
  process.env.GENERATION_PROVIDER_VIDEO = ZHIPU_COGVIDEOX_PROVIDER_ID
  assert(
    resolveProviderForJobType("video").name === ZHIPU_COGVIDEOX_PROVIDER_ID,
    "env 开关 GENERATION_PROVIDER_VIDEO 命中 zhipu-cogvideox",
  )
  process.env.GENERATION_PROVIDER_SUBTITLE = ZHIPU_SMART_CAPTION_PROVIDER_ID
  assert(
    resolveProviderForJobType("subtitle").name === ZHIPU_SMART_CAPTION_PROVIDER_ID,
    "env 开关 GENERATION_PROVIDER_SUBTITLE 命中 zhipu-smart-caption",
  )
  process.env.GENERATION_PROVIDER_COMPOSE = FFMPEG_COMPOSE_PROVIDER_ID
  assert(
    resolveProviderForJobType("compose").name === FFMPEG_COMPOSE_PROVIDER_ID,
    "env 开关 GENERATION_PROVIDER_COMPOSE 命中 ffmpeg-compose",
  )

  process.env.GENERATION_PROVIDER_VIDEO = "no-such-provider"
  try {
    resolveProviderForJobType("video")
    assert(false, "env 配置未知 provider id 应 fail-fast")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_NOT_FOUND" &&
        error.httpStatus === 400,
      "env 配置未知 provider id fail-fast：PROVIDER_NOT_FOUND 400（不静默回退 mock）",
    )
  }

  try {
    resolveProviderForJobType("image", ZHIPU_COGVIDEOX_PROVIDER_ID)
    assert(false, "供应商不支持该 jobType 应 fail-fast")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_UNSUPPORTED_JOB_TYPE" &&
        error.httpStatus === 400,
      "jobType 不支持 fail-fast：PROVIDER_UNSUPPORTED_JOB_TYPE 400（显式 providerId=cogvideox 打 image）",
    )
  }

  delete process.env.GENERATION_PROVIDER_VIDEO
  assert(
    resolveProviderForJobType("video").name === DETERMINISTIC_MOCK_PROVIDER_ID,
    "未配置 env 时回滚 deterministic-mock（M3-B 回滚态）",
  )
  delete process.env.GENERATION_PROVIDER_SUBTITLE
  delete process.env.GENERATION_PROVIDER_COMPOSE

  // ── 2. 凭据缺失 fail-fast（无网络，零成本，零请求）──────────────────
  const zhipuKey = process.env.ZHIPU_API_KEY
  process.env.ZHIPU_API_KEY = ""
  try {
    await zhipuSmartCaptionProvider.generate(
      buildInput({ jobType: "subtitle", prompt: "凭据缺失探针", inputSnapshot: {} }),
    )
    assert(false, "caption 凭据缺失应 fail-fast")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_CREDENTIALS_MISSING" &&
        error.httpStatus === 503,
      "caption 凭据缺失 fail-fast：PROVIDER_CREDENTIALS_MISSING 503",
    )
  }
  try {
    await zhipuCogVideoXProvider.generate(
      buildInput({ jobType: "video", prompt: "凭据缺失探针", inputSnapshot: {} }),
    )
    assert(false, "cogvideox 凭据缺失应 fail-fast")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_CREDENTIALS_MISSING" &&
        error.httpStatus === 503,
      "cogvideox 凭据缺失 fail-fast：PROVIDER_CREDENTIALS_MISSING 503",
    )
  }
  process.env.ZHIPU_API_KEY = zhipuKey

  // ── 3. compose 输入校验（零 spawn 零 fetch）─────────────────────────
  try {
    await ffmpegComposeProvider.generate(
      buildInput({ jobType: "compose", prompt: "空组件探针", inputSnapshot: { components: [] } }),
    )
    assert(false, "空 components 应 fail-fast")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_INPUT_INVALID" &&
        error.httpStatus === 400,
      "空 components fail-fast：PROVIDER_INPUT_INVALID 400（零 spawn 零 fetch）",
    )
  }
  try {
    await ffmpegComposeProvider.generate(
      buildInput({
        jobType: "compose",
        prompt: "kind 非法探针",
        inputSnapshot: { components: [{ fileUrl: "verification/any.mp3", kind: "audio" }] },
      }),
    )
    assert(false, "kind 非法应 fail-fast")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_INPUT_INVALID" &&
        error.httpStatus === 400,
      "components kind 非法 fail-fast：PROVIDER_INPUT_INVALID 400（仅接受 video 或缺省）",
    )
  }

  // ── 4. 成功 1：GLM-4-Flash 智能断句 → VTT + 独立解析复核（免费）──────
  const captionInput = buildInput({
    jobType: "subtitle",
    prompt:
      "智谱AI新一代视频生成模型CogVideoX正式发布。它支持文生视频与图生视频两种模式。生成一段五秒视频只需要几分钟。字幕断句必须自然，适合短视频的观看节奏。",
    inputSnapshot: { providerOptions: { durationSec: 12 } },
  })
  assert(
    zhipuSmartCaptionProvider.estimateCost(captionInput) === 0,
    "smart-caption estimateCost = 0（免费）",
  )
  const captionOutput = await zhipuSmartCaptionProvider.generate(captionInput)
  assert(
    captionOutput.contentType === "text/vtt" && captionOutput.fileExtension === "vtt",
    `caption 输出 text/vtt + vtt（${captionOutput.buffer.length} 字节）`,
  )
  const vttText = captionOutput.buffer.toString("utf8")
  assert(vttText.startsWith("WEBVTT"), "VTT 以 WEBVTT 头开始")
  const cues = parseVttCues(vttText)
  assert(cues.length >= 1, `独立 VTT 解析出 ${cues.length} 条 cue`)
  const monotonic = cues.every(
    (cue, index) =>
      (index === 0 || cue.startMs > cues[index - 1].startMs) && cue.endMs > cue.startMs,
  )
  assert(monotonic, "cue 时间轴严格单调递增（start 递增且 end > start）")
  assert(
    cues[cues.length - 1]?.endMs === 12_000,
    "末条 cue end = 12000ms（durationSec=12 精确收口）",
  )
  writeFileSync(resolve(ARTIFACTS_DIR, "zhipu-caption.vtt"), captionOutput.buffer)
  console.log(`[ART]  zhipu-caption.vtt（${cues.length} 条 cue，12s 时间轴）`)

  // ── 5. 成功 2：cogvideox-3 真实出片（1 元，5 秒 speed 档长轮询）──────
  const videoInput = buildInput({
    jobType: "video",
    prompt:
      "一只戴贝雷帽的橘猫坐在木桌前翻阅财报，镜头缓慢推进，扁平插画风格，暖米色背景，柔和光影，电影感",
    inputSnapshot: {},
  })
  assert(zhipuCogVideoXProvider.estimateCost(videoInput) === 1, "CogVideoX estimateCost = 1 元/次")
  console.log("[WAIT] CogVideoX 生成中（缺省 5 秒 speed 档，轮询最长 480 秒）……")
  const videoOutput = await zhipuCogVideoXProvider.generate(videoInput)
  assert(
    videoOutput.contentType === "video/mp4" && videoOutput.fileExtension === "mp4",
    `CogVideoX 输出 video/mp4 + mp4（${videoOutput.buffer.length} 字节）`,
  )
  assert(videoOutput.buffer.length > 100_000, `mp4 字节数 ${videoOutput.buffer.length} > 100000`)
  const videoPath = resolve(ARTIFACTS_DIR, "cogvideox.mp4")
  writeFileSync(videoPath, videoOutput.buffer)
  const videoDuration = await probeDurationSeconds(videoPath)
  assert(
    videoDuration >= 4 && videoDuration <= 7,
    `ffprobe 独立复核视频时长 ${videoDuration.toFixed(2)}s ∈ [4,7]（5 秒档）`,
  )
  console.log(`[ART]  cogvideox.mp4（${videoOutput.buffer.length} 字节，${videoDuration.toFixed(2)}s）`)

  // ── 6. 成功 3：ffmpeg concat 双段合成（本地 public 组件链路）────────
  const publicVerifyDir = resolve(__dirname, "..", "public", "verification")
  mkdirSync(publicVerifyDir, { recursive: true })
  const componentA = resolve(publicVerifyDir, "p92-compose-a.mp4")
  const componentB = resolve(publicVerifyDir, "p92-compose-b.mp4")
  writeFileSync(componentA, videoOutput.buffer)
  writeFileSync(componentB, videoOutput.buffer)
  try {
    const composeOutput = await ffmpegComposeProvider.generate(
      buildInput({
        jobType: "compose",
        prompt: "P9-2 合成链路验证：双段拼接",
        inputSnapshot: {
          components: [
            { fileUrl: "verification/p92-compose-a.mp4", kind: "video" },
            { fileUrl: "verification/p92-compose-b.mp4" },
          ],
        },
      }),
    )
    assert(
      composeOutput.contentType === "video/mp4" && composeOutput.fileExtension === "mp4",
      `ffmpeg-compose 输出 video/mp4 + mp4（${composeOutput.buffer.length} 字节）`,
    )
    const composePath = resolve(ARTIFACTS_DIR, "ffmpeg-compose.mp4")
    writeFileSync(composePath, composeOutput.buffer)
    const composeDuration = await probeDurationSeconds(composePath)
    assert(
      Math.abs(composeDuration - 10) < 2,
      `ffprobe 独立复核合成时长 ${composeDuration.toFixed(2)}s ≈ 双段 10s（concat 全链路实证）`,
    )
    console.log(
      `[ART]  ffmpeg-compose.mp4（${composeOutput.buffer.length} 字节，${composeDuration.toFixed(2)}s）`,
    )
  } finally {
    rmSync(componentA, { force: true })
    rmSync(componentB, { force: true })
    console.log("[CLEAN] public/verification 临时组件已清理")
  }

  // ── 7. 成本记账汇总 ─────────────────────────────────────────────────
  console.log("")
  console.log("── 成本记账汇总（本次验证实际消耗）──")
  console.log("subtitle  glm-4-flash-250414  0.0000 元")
  console.log("video     cogvideox-3         1.0000 元（5 秒 speed 档）")
  console.log("compose   ffmpeg-concat-v1    0.0000 元（本地 ffmpeg）")
  console.log("合计                          1.0000 元")
  console.log(`产物目录：${ARTIFACTS_DIR}`)
  console.log("P9-2 真实供应商验证全部通过")
}

main().catch((error: unknown) => {
  console.error(
    `[FAIL] 未预期异常：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  )
  process.exit(1)
})
