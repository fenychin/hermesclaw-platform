/**
 * P9-1 真实供应商验证脚本（GenerationProvider 真实化：图像 / 语音）
 *
 * 验证矩阵（3 成功 + 1 失败重试记录 + 免费 fail-fast / 路由冒烟）：
 * - 路由冒烟（无网络）：env 开关命中真实供应商 / 未知 id fail-fast / jobType 不支持 fail-fast / 缺省回滚 mock
 * - 凭据缺失 fail-fast（无网络）：PROVIDER_CREDENTIALS_MISSING 503
 * - 成功 1：Zhipu CogView-4 image（默认 1024x1024）→ PNG 落盘
 * - 成功 2：Zhipu CogView-4 cover（inputSnapshot.size=1344x768 透传）→ 图像落盘
 * - 失败重试：MiniMax T2A 错 key → PROVIDER_UPSTREAM_FAILED 502 → 恢复 key 重试 → MP3 落盘
 *
 * 凭据：apps/web/.env.local（ZHIPU_API_KEY / MINIMAX_API_KEY 与 llm-provider 单源复用）
 * 产物：artifacts/verification/p9-real-providers/（.gitignore，可直接 curl / file 复核）
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import dotenv from "dotenv"

import { AppException } from "@/lib/server/exceptions"
import {
  DETERMINISTIC_MOCK_PROVIDER_ID,
  resolveProviderForJobType,
  type GenerationProviderInput,
} from "@/lib/server/content-factory/generation-provider"
import {
  countT2aBillableCharacters,
  MINIMAX_T2A_PROVIDER_ID,
  minimaxT2aProvider,
} from "@/lib/server/content-factory/providers/minimax-t2a-provider"
import {
  zhipuCogViewProvider,
  ZHIPU_COGVIEW_PROVIDER_ID,
} from "@/lib/server/content-factory/providers/zhipu-cogview-provider"

// 不依赖 process.cwd()：从脚本文件位置反推路径（对齐 verify-search-p2-01 惯例）。
const __dirname = dirname(fileURLToPath(import.meta.url))
const ARTIFACTS_DIR = resolve(
  __dirname,
  "..",
  "..",
  "..",
  "artifacts",
  "verification",
  "p9-real-providers",
)

dotenv.config({ path: resolve(__dirname, "../.env.local") })
dotenv.config({ path: resolve(__dirname, "../.env") })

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
    jobId: "verify-p91-real",
    workspaceId: "verify-p91-real",
    idempotencyKey: `verify-p91-real:${partial.jobType}`,
    negativePrompt: "",
    ...partial,
  }
}

async function main(): Promise<void> {
  mkdirSync(ARTIFACTS_DIR, { recursive: true })

  // ── 0. 凭据预检 ──────────────────────────────────────────────────────
  assert(!!process.env.ZHIPU_API_KEY?.trim(), "ZHIPU_API_KEY 已配置（apps/web/.env.local）")
  assert(!!process.env.MINIMAX_API_KEY?.trim(), "MINIMAX_API_KEY 已配置（apps/web/.env.local）")

  // ── 1. 路由冒烟（无网络，零成本）────────────────────────────────────
  process.env.GENERATION_PROVIDER_IMAGE = ZHIPU_COGVIEW_PROVIDER_ID
  assert(
    resolveProviderForJobType("image").name === ZHIPU_COGVIEW_PROVIDER_ID,
    "env 开关 GENERATION_PROVIDER_IMAGE 命中 zhipu-cogview-4",
  )
  process.env.GENERATION_PROVIDER_VOICE = MINIMAX_T2A_PROVIDER_ID
  assert(
    resolveProviderForJobType("voice").name === MINIMAX_T2A_PROVIDER_ID,
    "env 开关 GENERATION_PROVIDER_VOICE 命中 minimax-t2a",
  )

  process.env.GENERATION_PROVIDER_IMAGE = "no-such-provider"
  try {
    resolveProviderForJobType("image")
    assert(false, "env 配置未知 provider id 应 fail-fast")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_NOT_FOUND" &&
        error.httpStatus === 400,
      "env 配置未知 provider id fail-fast：PROVIDER_NOT_FOUND 400（不静默回退 mock）",
    )
  }

  delete process.env.GENERATION_PROVIDER_IMAGE
  assert(
    resolveProviderForJobType("image").name === DETERMINISTIC_MOCK_PROVIDER_ID,
    "未配置 env 时回滚 deterministic-mock（M3-B 回滚态）",
  )

  process.env.GENERATION_PROVIDER_VIDEO = ZHIPU_COGVIEW_PROVIDER_ID
  try {
    resolveProviderForJobType("video")
    assert(false, "供应商不支持该 jobType 应 fail-fast")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_UNSUPPORTED_JOB_TYPE" &&
        error.httpStatus === 400,
      "jobType 不支持 fail-fast：PROVIDER_UNSUPPORTED_JOB_TYPE 400",
    )
  }
  delete process.env.GENERATION_PROVIDER_VIDEO
  delete process.env.GENERATION_PROVIDER_VOICE

  // ── 2. 凭据缺失 fail-fast（无网络，零成本）──────────────────────────
  const zhipuKey = process.env.ZHIPU_API_KEY
  process.env.ZHIPU_API_KEY = ""
  try {
    await zhipuCogViewProvider.generate(
      buildInput({ jobType: "image", prompt: "凭据缺失探针", inputSnapshot: {} }),
    )
    assert(false, "凭据缺失应 fail-fast（不发网络请求）")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_CREDENTIALS_MISSING" &&
        error.httpStatus === 503,
      "凭据缺失 fail-fast：PROVIDER_CREDENTIALS_MISSING 503",
    )
  }
  process.env.ZHIPU_API_KEY = zhipuKey

  // ── 3. 成功 1：CogView-4 image（默认 1024x1024）─────────────────────
  const imageInput = buildInput({
    jobType: "image",
    prompt: "一只戴贝雷帽的橘猫坐在木桌前看财报，扁平插画风格，暖米色背景，简洁构图，柔和光影",
    inputSnapshot: {},
  })
  assert(zhipuCogViewProvider.estimateCost(imageInput) === 0.06, "CogView estimateCost = 0.06 元/张")
  const imageOutput = await zhipuCogViewProvider.generate(imageInput)
  assert(
    imageOutput.buffer.length > 1000,
    `CogView image 字节数 ${imageOutput.buffer.length} > 1000`,
  )
  assert(
    ["png", "jpg", "webp"].includes(imageOutput.fileExtension),
    `fileExtension = ${imageOutput.fileExtension}`,
  )
  if (imageOutput.contentType === "image/png") {
    assert(
      imageOutput.buffer[0] === 0x89 && imageOutput.buffer[1] === 0x50,
      "PNG 魔数校验（0x89 0x50）",
    )
  }
  writeFileSync(
    resolve(ARTIFACTS_DIR, `cogview-image.${imageOutput.fileExtension}`),
    imageOutput.buffer,
  )
  console.log(
    `[ART]  cogview-image.${imageOutput.fileExtension}（${imageOutput.contentType}，${imageOutput.buffer.length} 字节）`,
  )

  // ── 4. 成功 2：CogView-4 cover（inputSnapshot.size 透传）────────────
  const coverOutput = await zhipuCogViewProvider.generate(
    buildInput({
      jobType: "cover",
      prompt: "同一只戴贝雷帽的橘猫特写封面构图，扁平插画风格，暖米色背景，画面留白适合叠加标题",
      inputSnapshot: { size: "1344x768" },
    }),
  )
  assert(
    coverOutput.buffer.length > 1000,
    `CogView cover 字节数 ${coverOutput.buffer.length} > 1000`,
  )
  writeFileSync(
    resolve(ARTIFACTS_DIR, `cogview-cover.${coverOutput.fileExtension}`),
    coverOutput.buffer,
  )
  console.log(
    `[ART]  cogview-cover.${coverOutput.fileExtension}（${coverOutput.contentType}，${coverOutput.buffer.length} 字节，size=1344x768）`,
  )

  // ── 5. 失败重试：MiniMax T2A 错 key → 502 → 恢复 key 重试成功 ───────
  const voiceInput = buildInput({
    jobType: "voice",
    prompt: "你好，欢迎来到 HermesClaw 内容工厂。这是一段真实供应商链路验证语音，祝工作顺利。",
    inputSnapshot: {},
  })
  const billableChars = countT2aBillableCharacters(voiceInput.prompt)
  assert(
    Math.abs(minimaxT2aProvider.estimateCost(voiceInput) - (billableChars / 10000) * 3.5) < 1e-9,
    `T2A estimateCost = 计费字符 ${billableChars} × 3.5 元/万字符`,
  )

  const minimaxKey = process.env.MINIMAX_API_KEY
  process.env.MINIMAX_API_KEY = "sk-invalid-p91-verify"
  try {
    await minimaxT2aProvider.generate(voiceInput)
    assert(false, "错 key 应失败")
  } catch (error) {
    assert(
      error instanceof AppException &&
        error.errorCode === "PROVIDER_UPSTREAM_FAILED" &&
        error.httpStatus === 502,
      "错 key 失败记录：PROVIDER_UPSTREAM_FAILED 502",
    )
    if (error instanceof AppException) {
      console.log(`[REC]  上游失败消息：${error.message}`)
    }
  }
  process.env.MINIMAX_API_KEY = minimaxKey

  const voiceOutput = await minimaxT2aProvider.generate(voiceInput)
  assert(
    voiceOutput.buffer.length > 1000,
    `T2A 重试成功：mp3 字节数 ${voiceOutput.buffer.length} > 1000`,
  )
  assert(
    voiceOutput.contentType === "audio/mpeg" && voiceOutput.fileExtension === "mp3",
    "contentType audio/mpeg + fileExtension mp3",
  )
  writeFileSync(resolve(ARTIFACTS_DIR, "minimax-voice.mp3"), voiceOutput.buffer)
  console.log(`[ART]  minimax-voice.mp3（${voiceOutput.buffer.length} 字节）`)

  // ── 6. 成本记账汇总 ─────────────────────────────────────────────────
  const voiceCost = minimaxT2aProvider.estimateCost(voiceInput)
  console.log("")
  console.log("── 成本记账汇总（本次验证实际消耗）──")
  console.log("image  cogview-4      0.0600 元")
  console.log("cover  cogview-4      0.0600 元")
  console.log(
    `voice  speech-2.8-hd  ${voiceCost.toFixed(4)} 元（计费字符 ${billableChars}，3.5 元/万字符）`,
  )
  console.log(`合计                  ${(0.12 + voiceCost).toFixed(4)} 元`)
  console.log(`产物目录：${ARTIFACTS_DIR}`)
  console.log("P9-1 真实供应商验证全部通过")
}

main().catch((error: unknown) => {
  console.error(
    `[FAIL] 未预期异常：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  )
  process.exit(1)
})
