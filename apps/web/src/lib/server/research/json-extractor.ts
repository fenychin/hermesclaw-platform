/**
 * 强健 LLM JSON 输出提取工具（v3.45 Deep Research 实战经验 · 2026-08-29）
 *
 * 背景：DeepSeek / GPT-4 等 LLM 偶尔会输出非纯 JSON 文本：
 * 1. 外层包裹 ```json ... ```（即使 prompt 严格禁止）
 * 2. 前缀文字 "好的，让我..." / 后缀 "希望对你有帮助"
 * 3. 嵌套 ```json {block} ``` 内嵌在解释文字中
 * 4. Markdown 标题 ## 开头 + ```json {block} ```
 * 5. JSON 内含 markdown 换行（多行字符串字段）
 *
 * 修复策略（CLAUDE.md §16 治理门禁）：
 * 1. 直接 JSON.parse 一次（多数情况直接成功）
 * 2. 失败 → 剥离首尾 ```json ... ``` 包裹
 * 3. 仍失败 → regex 提取第一个完整 JSON object（贪婪匹配 `{...}`）
 * 4. 仍失败 → regex 提取第一个 ```json {block} ```
 * 5. 抛错时记录原始文本便于审计（截断到 500 字符）
 *
 * 用法：
 *   const raw = await callLLMJson({...})  // string | unknown
 *   const obj = extractStrictJson(raw)    // unknown（已 safeParse）
 */

import { repairLooseJson } from "../harness-llm"

const JSON_OBJECT_RE = /\{[\s\S]*\}/u
const JSON_CODE_FENCE_RE = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/gi

export interface ExtractResult {
  json: unknown
  /** 提取策略：raw=直接解析 / fenced=剥离代码块 / first=贪婪取第一个 / fallback=失败 */
  strategy: "raw" | "fenced" | "first" | "fallback"
  /** 当 strategy=fallback 时，记录原始文本（截断） */
  rawPreview?: string
}

/**
 * 从 LLM 原始输出提取 JSON object。
 * 抛错时错误信息包含原始文本（截断到 500 字符）便于定位。
 */
export function extractStrictJson(raw: unknown): ExtractResult {
  // 非字符串（罕见）：直接返回（后续 safeParse 会失败）
  if (typeof raw !== "string") {
    return { json: raw, strategy: "raw" }
  }
  const text = raw.trim()
  if (!text) {
    throw new Error("LLM 输出为空字符串")
  }

  // 策略 1：直接 JSON.parse（多数场景，DeepSeek JSON 模式输出严格 JSON）
  try {
    return { json: JSON.parse(text), strategy: "raw" }
  } catch {
    // 继续后续策略
  }

  const repairedString = repairLooseJson(text)
  if (repairedString !== text) {
    try {
      return { json: JSON.parse(repairedString), strategy: "raw" }
    } catch {
      // 继续后续策略
    }
  }

  // 策略 2：剥离首尾 ```json ... ``` 包裹
  const fenceMatch = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenceMatch) {
    const fenceText = fenceMatch[1].trim()
    try {
      return { json: JSON.parse(fenceText), strategy: "fenced" }
    } catch {
      const repairedFence = repairLooseJson(fenceText)
      if (repairedFence !== fenceText) {
        try {
          return { json: JSON.parse(repairedFence), strategy: "fenced" }
        } catch {
          // 继续
        }
      }
    }
  }

  // 策略 3：贪婪取第一个完整 JSON object（处理带前缀/后缀文本的情况）
  const firstObjectMatch = text.match(JSON_OBJECT_RE)
  if (firstObjectMatch) {
    const objText = firstObjectMatch[0]
    try {
      return { json: JSON.parse(objText), strategy: "first" }
    } catch {
      const repairedObj = repairLooseJson(objText)
      if (repairedObj !== objText) {
        try {
          return { json: JSON.parse(repairedObj), strategy: "first" }
        } catch {
          // 继续
        }
      }
    }
  }

  // 策略 4：寻找内嵌 ```json {block} ```
  const codeBlockMatch = [...text.matchAll(JSON_CODE_FENCE_RE)]
  for (const m of codeBlockMatch) {
    const blockText = m[1]
    try {
      return { json: JSON.parse(blockText), strategy: "fenced" }
    } catch {
      const repairedBlock = repairLooseJson(blockText)
      if (repairedBlock !== blockText) {
        try {
          return { json: JSON.parse(repairedBlock), strategy: "fenced" }
        } catch {
          continue
        }
      }
    }
  }

  // 策略 5：整体修复（处理裸属性名等松散 JSON）
  const repairedWhole = repairLooseJson(text)
  if (repairedWhole !== text) {
    try {
      return { json: JSON.parse(repairedWhole), strategy: "raw" }
    } catch {
      // 继续
    }
  }

  // 全部失败：抛出带原始文本的错误
  const rawPreview = text.slice(0, 500)
  const err = new Error(
    `LLM 输出无法解析为 JSON（已尝试 raw / fenced / first 三种策略及松散 JSON 修复）。原始文本前 500 字符：${rawPreview}`,
  )
  throw err
}
