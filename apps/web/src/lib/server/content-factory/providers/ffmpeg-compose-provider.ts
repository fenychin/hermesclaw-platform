import { spawn } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { AppException } from "@/lib/server/exceptions"

import type {
  GenerationProvider,
  GenerationProviderInput,
  GenerationProviderOutput,
} from "../generation-provider"

/**
 * ffmpeg 本地合成供应商（P9-2：compose 真实化）
 *
 * 链路：components 校验（零副作用）→ spawn ffmpeg -version 探测（缺失/不可执行 →
 * PROVIDER_DEPENDENCY_MISSING 503）→ 组件拉取（http(s) fetch 下载 / 相对路径读
 * public/<fileUrl>，统一切片到临时目录）→ concat list → spawn ffmpeg
 * -f concat -safe 0 -c:v libx264 -c:a aac -movflags +faststart → close 后读产物。
 * - 二进制路径：GENERATION_FFMPEG_PATH 覆盖（缺省 PATH 上的 ffmpeg）
 * - 计价：本地进程合成，无上游计费，estimateCost 恒 0
 * - 错误语义：components 缺失/空数组/项缺 fileUrl/kind 非 video →
 *   PROVIDER_INPUT_INVALID 400（零 spawn 零 fetch）；ffmpeg 不可用 →
 *   PROVIDER_DEPENDENCY_MISSING 503；组件拉取失败 / ffmpeg exit 非 0 / 产物读取失败 →
 *   PROVIDER_UPSTREAM_FAILED 502（消息含 stderr 摘要）；不支持 jobType → 400
 */

export const FFMPEG_COMPOSE_PROVIDER_ID = "ffmpeg-compose"
export const FFMPEG_COMPOSE_DEFAULT_MODEL = "ffmpeg-concat-v1"
export const FFMPEG_COMPOSE_FFMPEG_PATH_ENV = "GENERATION_FFMPEG_PATH"

const FFMPEG_DEFAULT_BINARY = "ffmpeg"
const COMPONENT_DOWNLOAD_TIMEOUT_MS = 120_000
const RESPONSE_EXCERPT_MAX = 500

interface ComposeComponent {
  fileUrl?: unknown
  kind?: unknown
}

interface FfmpegRunResult {
  code: number
  stdout: string
  stderr: string
}

function upstreamFailure(message: string): AppException {
  return new AppException("PROVIDER_UPSTREAM_FAILED", message, 502)
}

/** components 前置校验：非空数组 + 每项非空 fileUrl 字符串 + kind 存在时必须为 video */
function readComponents(snapshot: Record<string, unknown>): ComposeComponent[] {
  const raw = snapshot.components
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AppException(
      "PROVIDER_INPUT_INVALID",
      "compose 任务缺少有效 components（需为非空数组，每项含 fileUrl）",
      400,
    )
  }
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      throw new AppException(
        "PROVIDER_INPUT_INVALID",
        "compose components 项格式非法（需为对象且含 fileUrl）",
        400,
      )
    }
    const component = item as ComposeComponent
    if (typeof component.fileUrl !== "string" || component.fileUrl.trim().length === 0) {
      throw new AppException(
        "PROVIDER_INPUT_INVALID",
        "compose components 项缺少 fileUrl",
        400,
      )
    }
    if (component.kind !== undefined && component.kind !== null && component.kind !== "video") {
      throw new AppException(
        "PROVIDER_INPUT_INVALID",
        `compose 暂仅支持 kind="video" 组件，收到 kind=${String(component.kind)}`,
        400,
      )
    }
  }
  return raw as ComposeComponent[]
}

/**
 * spawn promise 封装：stdout/stderr 累积，error 事件 reject，close 事件 resolve。
 * 监听在 spawn 返回后同步挂载（兼容 process.nextTick 内 emit 的桩实现）。
 */
function runFfmpeg(file: string, args: string[]): Promise<FfmpegRunResult> {
  return new Promise((resolve, reject) => {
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
      reject(error)
    })
    child.on("close", (code: number | null) => {
      resolve({ code: code ?? -1, stdout, stderr })
    })
  })
}

/** 从 URL/路径尾段提取扩展名（无扩展名或可疑时兜底 .mp4） */
function resolveComponentExtension(fileUrl: string): string {
  const cleaned = fileUrl.split(/[?#]/)[0] ?? fileUrl
  const match = /\.([a-zA-Z0-9]{1,8})$/.exec(cleaned)
  return match ? `.${match[1]}` : ".mp4"
}

export const ffmpegComposeProvider: GenerationProvider = {
  name: FFMPEG_COMPOSE_PROVIDER_ID,
  providerVersion: "1",
  supportedJobTypes: ["compose"],
  defaultModels: { compose: FFMPEG_COMPOSE_DEFAULT_MODEL },

  estimateCost(_input: GenerationProviderInput): number {
    return 0
  },

  async generate(input: GenerationProviderInput): Promise<GenerationProviderOutput> {
    if (!ffmpegComposeProvider.supportedJobTypes.includes(input.jobType)) {
      throw new AppException(
        "PROVIDER_UNSUPPORTED_JOB_TYPE",
        `供应商 ${FFMPEG_COMPOSE_PROVIDER_ID} 不支持 jobType=${input.jobType}`,
        400,
      )
    }
    const components = readComponents(input.inputSnapshot)
    const ffmpegPath =
      process.env[FFMPEG_COMPOSE_FFMPEG_PATH_ENV]?.trim() || FFMPEG_DEFAULT_BINARY

    let probe: FfmpegRunResult
    try {
      probe = await runFfmpeg(ffmpegPath, ["-version"])
    } catch (error) {
      throw new AppException(
        "PROVIDER_DEPENDENCY_MISSING",
        `ffmpeg 不可用（${FFMPEG_COMPOSE_FFMPEG_PATH_ENV}=${ffmpegPath}）：${error instanceof Error ? error.message : String(error)}`,
        503,
      )
    }
    if (probe.code !== 0) {
      throw new AppException(
        "PROVIDER_DEPENDENCY_MISSING",
        `ffmpeg 探测失败（exit ${probe.code}）：${probe.stderr.slice(0, RESPONSE_EXCERPT_MAX)}`,
        503,
      )
    }

    const tempDir = await mkdtemp(join(tmpdir(), "hermesclaw-compose-"))
    try {
      const componentPaths: string[] = []
      for (let index = 0; index < components.length; index++) {
        const fileUrl = (components[index]?.fileUrl as string).trim()
        const componentPath = join(tempDir, `component-${index}${resolveComponentExtension(fileUrl)}`)
        if (/^https?:\/\//i.test(fileUrl)) {
          const response = await fetch(fileUrl, {
            signal: AbortSignal.timeout(COMPONENT_DOWNLOAD_TIMEOUT_MS),
          }).catch((error: unknown) => {
            throw upstreamFailure(
              `组件下载失败：${fileUrl}（${error instanceof Error ? error.message : String(error)}）`,
            )
          })
          if (!response.ok) {
            throw upstreamFailure(`组件下载失败：HTTP ${response.status}，${fileUrl}`)
          }
          const bytes = Buffer.from(await response.arrayBuffer())
          await writeFile(componentPath, bytes)
        } else {
          const localPath = join(process.cwd(), "public", fileUrl)
          let bytes: Buffer
          try {
            bytes = await readFile(localPath)
          } catch {
            throw upstreamFailure(`本地组件读取失败：${fileUrl}（期望位于 public 目录下）`)
          }
          await writeFile(componentPath, bytes)
        }
        componentPaths.push(componentPath)
      }

      const listPath = join(tempDir, "concat-list.txt")
      const listContent = componentPaths
        .map((path) => `file '${path.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
        .join("\n")
      await writeFile(listPath, listContent, "utf8")

      const outPath = join(tempDir, "composed.mp4")
      const compose = await runFfmpeg(ffmpegPath, [
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listPath,
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        outPath,
      ])
      if (compose.code !== 0) {
        throw upstreamFailure(
          `ffmpeg 合成失败（exit ${compose.code}）：${compose.stderr.slice(0, RESPONSE_EXCERPT_MAX)}`,
        )
      }
      const buffer = await readFile(outPath).catch(() => {
        throw upstreamFailure("ffmpeg 合成完成但产物读取失败")
      })
      return { buffer, contentType: "video/mp4", fileExtension: "mp4" }
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  },
}
